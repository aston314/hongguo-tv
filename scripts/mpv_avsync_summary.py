#!/usr/bin/env python3
"""Assess internal clock evidence, never claim physical A/V sync from emulator stats."""
import argparse
import json
import math
from pathlib import Path
import statistics


def summarize(data):
    samples = data["samples"]
    fresh = [r for r in samples if r.get("output_ready") is True and r.get("vo-configured") is True
             and r.get("surface_attached") is True and r.get("surface_visible") is True
             and r.get("current-vo") not in (None, "", "null")
             and r.get("current-ao") in ("audiotrack", "opensles")
             and r.get("mute") is False
             and r.get("pause") is False and r.get("paused-for-cache") is False
             and r.get("core-idle") is False and not r.get("seeking")
             and all(isinstance(r.get(k), (float, int)) and math.isfinite(r[k])
                     for k in ("elapsed_ms", "time-pos", "audio-pts", "avsync", "frame-drop-count",
                               "decoder-frame-drop-count", "audio-out-params/samplerate"))]
    # Use chronological valid steady-state samples; retain every raw row separately.
    clocks = [r["avsync"] * 1000 for r in fresh]
    result = {
        "status": data["status"],
        "scope": "virtual Android renderer and audio output; not physical lip-sync validation",
        "seconds": data["seconds"], "speed": data["speed"], "mode": data["mode"],
        "sample_count": len(samples), "steady_samples": len(fresh),
        "ao": sorted({r.get("current-ao") for r in fresh}),
        "vo": sorted({r.get("current-vo") for r in fresh}),
        "active_hwdec": sorted({r.get("hwdec-current", "unknown") for r in fresh}),
        "output_rate": sorted({r["audio-out-params/samplerate"] for r in fresh}),
    }
    if len(fresh) >= 6:
        first, last = fresh[0], fresh[-1]
        median_start = statistics.median(clocks[:3])
        median_end = statistics.median(clocks[-3:])
        span = last["time-pos"] - first["time-pos"]
        result.update({
            "media_span_s": span,
            "wall_span_s": (last["elapsed_ms"]-first["elapsed_ms"])/1000,
            "max_abs_avsync_ms": max(map(abs, clocks)),
            "start_median_avsync_ms": median_start,
            "end_median_avsync_ms": median_end,
            "median_drift_ms": median_end-median_start,
            "audio_pts_minus_time_pos_start_ms": (first["audio-pts"]-first["time-pos"])*1000,
            "audio_pts_minus_time_pos_end_ms": (last["audio-pts"]-last["time-pos"])*1000,
            "late_video_frame_drops_delta": last["frame-drop-count"]-first["frame-drop-count"],
            "decoder_drops_delta": last["decoder-frame-drop-count"]-first["decoder-frame-drop-count"],
            "max_sample_read_ms": max(r["sample_read_ms"] for r in fresh),
            "abs_avsync_over_200ms_count": sum(abs(c)>200 for c in clocks),
            "cache_pause_samples": sum(r.get("paused-for-cache") is True for r in samples),
            "internal_clock_drift_observed": abs(median_end-median_start)>100 or sum(abs(c)>200 for c in clocks)>=3,
        })
    result["test_coverage"] = (data["status"] == "reached_end" and len(fresh) >= 6
                               and result.get("media_span_s", 0) >= data["seconds"]*.7)
    return result


def main():
    p = argparse.ArgumentParser()
    p.add_argument("input", type=Path)
    p.add_argument("output", type=Path)
    a = p.parse_args()
    result = summarize(json.loads(a.input.read_text()))
    a.output.write_text(json.dumps(result, indent=2))
    print(json.dumps(result, indent=2), flush=True)
    # Divergence is meaningful experimental data, not a harness failure.
    # Reject only inadequate coverage rather than fabricating a negative result.
    if not result["test_coverage"]:
        raise SystemExit("insufficient actual audio/video coverage")


if __name__ == "__main__":
    main()
