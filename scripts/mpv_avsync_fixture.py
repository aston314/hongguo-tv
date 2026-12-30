#!/usr/bin/env python3
"""Original synthetic A/V clock fixture and loopback-only HTTP byte-range origin."""
import argparse
from array import array
import http.server
import json
from pathlib import Path
import re
import subprocess

URI = "/minireel-proxy/media/000000000000000000000001.mp4"


def make(output: Path, seconds: int, width: int, height: int, rate: int, codec: str = "hevc"):
    output.parent.mkdir(parents=True, exist_ok=True)
    # Audio starts with 50ms, 1000Hz diagnostic tone on each integral second.
    # Video starts with a white patch on the same timestamps, plus burned PTS.
    # The moving test source is synthetic and contains no third party material.
    vfilter = (
        f"scale={width}:{height}:flags=bilinear,"
        "drawbox=x=0:y=0:w=iw/4:h=ih/7:color=black:t=fill,"
        "drawbox=x=0:y=0:w=iw/4:h=ih/7:color=white:t=fill:"
        r"enable='lt(mod(t,1),0.067)'"
    )
    # Machine-readable burned second counter (11 bits, MSB on the right).
    # testsrc includes its own visible clock; the binary patch gives exact seconds.
    for bit in range(11):
        vfilter += f",drawbox=x={width // 3 + bit * (width // 20)}:y=0:w={width // 23}:h=ih/20:color=black:t=fill"
        vfilter += f",drawbox=x={width // 3 + bit * (width // 20)}:y=0:w={width // 23}:h=ih/20:color=yellow:t=fill:enable='bitand(trunc(t),{1 << bit})'"
    audio = f"aevalsrc=if(lt(mod(t\\,1)\\,0.05)\\,0.20*sin(2*PI*1000*t)\\,0):s={rate}:d={seconds}"
    video_options = (
        ["-c:v", "libx265", "-pix_fmt", "yuv420p", "-tag:v", "hvc1",
         "-x265-params", "pools=2:frame-threads=2:log-level=error:keyint=60:min-keyint=60"]
        if codec == "hevc" else
        ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-tag:v", "avc1", "-threads", "2",
         "-g", "60", "-keyint_min", "60", "-sc_threshold", "0"]
    )
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
           "-f", "lavfi", "-i", "testsrc=size=360x640:rate=30",
           "-f", "lavfi", "-i", audio,
           "-t", str(seconds), "-vf", vfilter,
           *video_options, "-preset", "ultrafast",
           "-c:a", "aac", "-b:a", "96k", "-ar", str(rate), "-ac", "2",
           "-movflags", "+faststart", str(output)]
    subprocess.run(cmd, check=True)
    report = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_streams",
                                                 "-show_format", "-of", "json", str(output)]))
    v, a = report["streams"]
    assert v["codec_type"] == "video" and v["codec_name"] == ("hevc" if codec == "hevc" else "h264")
    assert v["width"] == width and v["height"] == height
    assert v["avg_frame_rate"] == "30/1"
    assert a["codec_type"] == "audio" and a["codec_name"] == "aac" and int(a["sample_rate"]) == rate
    assert abs(float(v["start_time"])) < .04 and abs(float(a["start_time"])) < .04
    assert abs(float(v["duration"]) - seconds) < .1 and abs(float(a["duration"]) - seconds) < .1
    # Verify both media markers after AAC/HEVC encoding, not just intended filters.
    def brightness(t):
        pixels = subprocess.check_output(["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(output),
            "-map", "0:v:0", "-vf", f"crop=2:2:{width // 8}:{height // 14},scale=1:1,format=gray",
            "-frames:v", "1", "-f", "rawvideo", "-"])
        assert len(pixels) == 1, (t, len(pixels))
        return pixels[0]
    def rms(t):
        pcm = subprocess.check_output(["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(output),
            "-map", "0:a:0", "-t", "0.025", "-ac", "1", "-ar", str(rate), "-f", "s16le", "-"])
        samples = array("h")
        samples.frombytes(pcm)
        assert samples
        return (sum(x * x for x in samples) / len(samples)) ** .5
    markers = []
    for t in sorted(set((0, seconds // 2, seconds - 1))):
        flash, off = brightness(t), brightness(t + .2)
        tone, silence = rms(t + .005), rms(t + .2)
        assert flash > 200 and off < 50, (t, flash, off)
        assert tone > 500 and silence < 100, (t, tone, silence)
        markers.append({"seconds": t, "flash": flash, "dark": off, "tone_rms": tone, "silent_rms": silence})
    report["markers"] = markers
    return report


def serve(path: Path, port: int):
    class ClipHandler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_GET(self):
            self.send_clip(True)

        def do_HEAD(self):
            self.send_clip(False)

        def send_clip(self, write):
            if self.path not in (URI, URI.replace("000001.mp4", "000002.mp4")):
                self.send_error(404)
                return
            size = path.stat().st_size
            start, end = 0, size - 1
            range_ = self.headers.get("Range")
            if range_:
                match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_)
                if not match or not any(match.groups()):
                    self.send_error(416)
                    return
                first, last = match.groups()
                if first:
                    start = int(first)
                    end = min(end, int(last)) if last else end
                else:
                    start = max(0, size - int(last))
                if not 0 <= start <= end < size:
                    self.send_error(416)
                    return
            self.send_response(206 if range_ else 200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(end - start + 1))
            self.send_header("Connection", "close")
            if range_:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            if not write:
                return
            try:
                with path.open("rb") as clip:
                    clip.seek(start)
                    remaining = end - start + 1
                    while remaining:
                        chunk = clip.read(min(remaining, 65536))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), ClipHandler)
    print(f"Fixture ready on {server.server_address}", flush=True)
    server.serve_forever()


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    gen = sub.add_parser("generate")
    gen.add_argument("output", type=Path)
    gen.add_argument("--seconds", type=int, default=120)
    gen.add_argument("--width", type=int, default=720)
    gen.add_argument("--height", type=int, default=1280)
    gen.add_argument("--rate", type=int, default=44100)
    gen.add_argument("--codec", choices=["hevc", "avc"], default="hevc")
    gen.add_argument("--metadata", type=Path)
    origin = sub.add_parser("serve")
    origin.add_argument("file", type=Path)
    origin.add_argument("--port", type=int, default=18763)
    args = parser.parse_args()
    if args.command == "generate":
        report = make(args.output, args.seconds, args.width, args.height, args.rate, args.codec)
        if args.metadata:
            args.metadata.write_text(json.dumps(report, indent=2))
        print(f"validated original {args.codec} {args.width}x{args.height} {args.rate}Hz {args.seconds}s fixture")
    else:
        serve(args.file, args.port)


if __name__ == "__main__":
    main()
