package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"sort"
)

// Keep metadata bounded separately from the video payload. A fixed-size
// window handles interleaved tracks in file order without holding the entire
// downloaded episode or allocating a new buffer for every sample.
const (
	miniReelFileMoovLimit = 32 << 20
	miniReelFileWindow    = 512 << 10
)

type miniReelFileSpan struct{ start, end int64 }

func decryptMiniReelMP4(path string, key []byte) error {
	return decryptMiniReelMP4Context(context.Background(), path, key)
}

func decryptMiniReelMP4Context(ctx context.Context, path string, key []byte) error {
	f, err := os.OpenFile(path, os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if err := decryptMiniReelFile(ctx, f, info.Size(), key); err != nil {
		return err
	}
	// This private cache file becomes visible to readers only after successful
	// preparation. Close publishes the writes without adding a second full-file fsync.
	return f.Close()
}

type miniReelReadWriterAt interface {
	io.ReaderAt
	io.WriterAt
}

// Walk only box headers at the top level, including an mdat before moov.
// All offsets in stco/co64 remain absolute file offsets when parsing moov.
func miniReelFileBoxes(ctx context.Context, file io.ReaderAt, length int64) (miniReelFileSpan, []miniReelFileSpan, error) {
	var moov miniReelFileSpan
	var media []miniReelFileSpan
	var header [16]byte
	for offset, boxes := int64(0), 0; offset < length; boxes++ {
		if boxes > 4096 {
			return moov, nil, errors.New("too many top-level MP4 boxes")
		}
		if err := ctx.Err(); err != nil {
			return moov, nil, err
		}
		if length-offset < 8 {
			return moov, nil, errors.New("truncated MP4 box header")
		}
		if _, err := file.ReadAt(header[:8], offset); err != nil {
			return moov, nil, err
		}
		size := int64(binary.BigEndian.Uint32(header[:4]))
		headerSize := int64(8)
		if size == 1 {
			if length-offset < 16 {
				return moov, nil, errors.New("truncated MP4 extended box")
			}
			if _, err := file.ReadAt(header[8:16], offset+8); err != nil {
				return moov, nil, err
			}
			wide := binary.BigEndian.Uint64(header[8:16])
			if wide > uint64(length-offset) {
				return moov, nil, errors.New("invalid MP4 extended box size")
			}
			size, headerSize = int64(wide), 16
		} else if size == 0 {
			size = length - offset
		}
		if size < headerSize || size > length-offset {
			return moov, nil, errors.New("invalid top-level MP4 box")
		}
		end := offset + size
		switch string(header[4:8]) {
		case "moov":
			if moov.end != 0 || size > miniReelFileMoovLimit {
				return moov, nil, errors.New("invalid or oversized MP4 moov")
			}
			moov = miniReelFileSpan{offset, end}
		case "mdat":
			media = append(media, miniReelFileSpan{offset + headerSize, end})
		}
		offset = end
	}
	if moov.end == 0 || len(media) == 0 {
		return moov, nil, errors.New("MP4 missing moov or mdat")
	}
	return moov, media, nil
}

func decryptMiniReelFile(ctx context.Context, file miniReelReadWriterAt, length int64, key []byte) error {
	if len(key) != 16 {
		return errors.New("CENC key must be 16 bytes")
	}
	if length <= 0 || length > miniReelMaxBytes {
		return errors.New("invalid MP4 file length")
	}
	moov, media, err := miniReelFileBoxes(ctx, file, length)
	if err != nil {
		return err
	}
	metadata := make([]byte, int(moov.end-moov.start))
	if _, err = file.ReadAt(metadata, moov.start); err != nil {
		return err
	}
	root, err := parseMP4Boxes(metadata, 0, len(metadata))
	if err != nil {
		return err
	}
	if len(root) != 1 || root[0].Type != "moov" {
		return errors.New("MP4 has no moov box")
	}
	tracks, err := parseMP4Boxes(metadata, root[0].Payload, root[0].End)
	if err != nil {
		return err
	}

	// Parse and validate all indexes and sample-entry patches before modifying
	// any file bytes. The caller discards failed/cancelled preparation files.
	var samples []mp4Sample
	for _, track := range tracks {
		if err := ctx.Err(); err != nil {
			return err
		}
		if track.Type != "trak" {
			continue
		}
		stbl, ok := findMP4Path(metadata, track, "mdia", "minf", "stbl")
		if !ok {
			continue
		}
		senc, ok := findMP4Child(metadata, stbl, "senc")
		if !ok {
			continue
		}
		index, err := mp4TrackSamples(metadata, stbl, senc)
		if err != nil {
			return err
		}
		if len(index) == 0 {
			continue
		}
		if len(index) > miniReelRangeMaxSamples-len(samples) {
			return errors.New("MP4 total sample count exceeds limit")
		}
		if err = renameEncryptedSampleEntry(metadata, stbl); err != nil {
			return err
		}
		samples = append(samples, index...)
	}
	if len(samples) == 0 {
		return errors.New("MP4 has no supported senc samples")
	}
	sort.Slice(samples, func(i, j int) bool { return samples[i].Offset < samples[j].Offset })
	var previousEnd int64
	m := 0
	for _, sample := range samples {
		start, size := int64(sample.Offset), int64(sample.Size)
		if start < 0 || size < 0 || start > length || size > length-start {
			return errors.New("invalid or overlapping MP4 sample")
		}
		if len(sample.IV) != 8 && len(sample.IV) != 16 {
			return errors.New("unsupported CENC IV size")
		}
		if size == 0 {
			continue
		}
		if start < previousEnd {
			return errors.New("overlapping MP4 sample")
		}
		end := start + size
		for m < len(media) && media[m].end <= start {
			m++
		}
		if m >= len(media) || start < media[m].start || end > media[m].end {
			return errors.New("MP4 sample is outside media data")
		}
		previousEnd = end
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return err
	}
	buffer := make([]byte, miniReelFileWindow)
	windowStart := int64(-1)
	valid := 0
	dirty := false
	flush := func() error {
		if !dirty {
			return nil
		}
		n, err := file.WriteAt(buffer[:valid], windowStart)
		if err != nil {
			return err
		}
		if n != valid {
			return io.ErrShortWrite
		}
		dirty = false
		return nil
	}
	for _, sample := range samples {
		var iv [aes.BlockSize]byte
		copy(iv[:], sample.IV)
		stream := cipher.NewCTR(block, iv[:])
		position, remaining := int64(sample.Offset), int64(sample.Size)
		for remaining > 0 {
			if err := ctx.Err(); err != nil {
				return err
			}
			start := position / int64(len(buffer)) * int64(len(buffer))
			if start != windowStart {
				if err := flush(); err != nil {
					return err
				}
				windowStart = start
				valid = len(buffer)
				if length-start < int64(valid) {
					valid = int(length - start)
				}
				if _, err := file.ReadAt(buffer[:valid], start); err != nil {
					return err
				}
			}
			local := int(position - windowStart)
			count := valid - local
			if remaining < int64(count) {
				count = int(remaining)
			}
			stream.XORKeyStream(buffer[local:local+count], buffer[local:local+count])
			dirty = true
			position += int64(count)
			remaining -= int64(count)
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := flush(); err != nil {
		return err
	}
	// Metadata is written only after successful data processing; no offsets
	// or total file length change, preserving the original playback contract.
	n, err := file.WriteAt(metadata, moov.start)
	if err == nil && n != len(metadata) {
		err = io.ErrShortWrite
	}
	return err
}
