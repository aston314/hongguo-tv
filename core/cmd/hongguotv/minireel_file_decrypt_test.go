package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// A sparse file can mimic a large episode without allocating the payload.
// Track the largest individual I/O request to catch full-file reads.
type measuredMediaFile struct {
	*os.File
	maxRead, maxWrite int
	cancel            context.CancelFunc
}

func (f *measuredMediaFile) ReadAt(p []byte, off int64) (int, error) {
	if len(p) > f.maxRead {
		f.maxRead = len(p)
	}
	return f.File.ReadAt(p, off)
}
func (f *measuredMediaFile) WriteAt(p []byte, off int64) (int, error) {
	if len(p) > f.maxWrite {
		f.maxWrite = len(p)
	}
	n, err := f.File.WriteAt(p, off)
	if f.cancel != nil {
		f.cancel()
		f.cancel = nil
	}
	return n, err
}

func TestMiniReelFileDecryptBoundedAcrossWindows(t *testing.T) {
	key := []byte("0123456789012345")
	for _, iv := range [][]byte{[]byte("12345678"), []byte("1234567890123456")} {
		for _, tailMoov := range []bool{false, true} {
			plain := bytes.Repeat([]byte("synthetic-video"), (miniReelFileWindow*2/15)+9)
			encrypted := append([]byte(nil), plain...)
			block, _ := aes.NewCipher(key)
			var ctr [aes.BlockSize]byte
			copy(ctr[:], iv)
			cipher.NewCTR(block, ctr[:]).XORKeyStream(encrypted, encrypted)
			fixture := makeRangeMP4Fixture(t, encrypted, iv)
			boxes, err := parseMP4Boxes(fixture, 0, len(fixture))
			if err != nil {
				t.Fatal(err)
			}
			moov, ok := firstMP4Box(boxes, "moov")
			if !ok {
				t.Fatal("fixture moov")
			}
			mdat, ok := firstMP4Box(boxes, "mdat")
			if !ok {
				t.Fatal("fixture mdat")
			}
			sampleOffset := int64(mdat.Payload)
			// Place moov after a large sparse media box; update the absolute
			// chunk offset, preserving a valid original unfragmented layout.
			if tailMoov {
				head := append([]byte(nil), fixture[:moov.Start]...)
				meta := append([]byte(nil), fixture[moov.Start:moov.End]...)
				root, _ := parseMP4Boxes(meta, 0, len(meta))
				stbl, _ := findMP4Path(meta, root[0], "trak", "mdia", "minf", "stbl")
				stco, _ := findMP4Child(meta, stbl, "stco")
				sampleOffset = int64(len(head) + 8)
				binary.BigEndian.PutUint32(meta[stco.Payload+8:stco.Payload+12], uint32(sampleOffset))
				fixture = append(append(head, fixture[mdat.Start:mdat.End]...), meta...)
			}
			path := filepath.Join(t.TempDir(), "encrypted.mp4")
			f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = f.Write(fixture); err != nil {
				t.Fatal(err)
			}
			const sparse = 64 << 20
			var header [8]byte
			binary.BigEndian.PutUint32(header[:4], sparse)
			copy(header[4:], "free")
			if _, err = f.WriteAt(header[:], int64(len(fixture))); err != nil {
				t.Fatal(err)
			}
			length := int64(len(fixture) + sparse)
			if err = f.Truncate(length); err != nil {
				t.Fatal(err)
			}
			measured := &measuredMediaFile{File: f}
			err = decryptMiniReelFile(context.Background(), measured, length, key)
			if err != nil {
				t.Fatal(err)
			}
			if measured.maxRead > miniReelFileWindow || measured.maxWrite > miniReelFileWindow {
				t.Fatalf("unbounded I/O: read=%d written=%d", measured.maxRead, measured.maxWrite)
			}
			got := make([]byte, len(plain))
			if _, err = f.ReadAt(got, sampleOffset); err != nil || !bytes.Equal(got, plain) {
				t.Fatal("sample bytes changed", err)
			}
			stat, _ := f.Stat()
			if stat.Size() != length {
				t.Fatal("file length changed")
			}
			if _, err = f.ReadAt(header[:], int64(len(fixture))); err != nil || string(header[4:]) != "free" {
				t.Fatal("unrelated box changed")
			}
			actualMoov, _, err := miniReelFileBoxes(context.Background(), f, length)
			if err != nil {
				t.Fatal(err)
			}
			meta := make([]byte, actualMoov.end-actualMoov.start)
			if _, err = f.ReadAt(meta, actualMoov.start); err != nil || !bytes.Contains(meta, []byte("hvc1")) || bytes.Contains(meta, []byte("sinf")) {
				t.Fatal("codec metadata not preserved", err)
			}
			f.Close()
		}
	}
}

func TestMiniReelFileDecryptHonorsCancellation(t *testing.T) {
	key, iv := []byte("0123456789012345"), []byte("12345678")
	payload := make([]byte, miniReelFileWindow*3)
	fixture := makeRangeMP4Fixture(t, payload, iv)
	f, err := os.CreateTemp(t.TempDir(), "cancel")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err = f.Write(fixture); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	m := &measuredMediaFile{File: f, cancel: cancel}
	if err = decryptMiniReelFile(ctx, m, int64(len(fixture)), key); !errors.Is(err, context.Canceled) {
		t.Fatalf("decrypt ignored cancellation: %v", err)
	}
}
