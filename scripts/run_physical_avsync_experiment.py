#!/usr/bin/env python3
"""Explicit, later-authorized LAN test; never installs an app or changes other app packages."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import statistics
import subprocess
import sys
import time
import uuid


def counter_growth(rows, name):
    values = [row[name] for row in rows if isinstance(row.get(name), (int, float))]
    if not values:
        return None, 0
    total = 0
    resets = 0
    for previous, current in zip(values, values[1:]):
        if current >= previous:
            total += current - previous
        else:
            # Seek/reinitialization resets a per-decoder counter. Preserve at
            # least all observed growth; unobserved intra-sample drops remain unknown.
            total += current
            resets += 1
    return total, resets


def summary(report):
    result = {k: report[k] for k in ("status", "engine", "mode", "seconds", "cycles", "controls", "codec_requested", "speed")}
    result["cycle_results"] = []
    for i in range(1, report["cycles"] + 1):
        rows = [r for r in report["samples"] if r.get("cycle") == i and "action" not in r and "debug_transition" not in r]
        if report["engine"] == "mpv":
            good = [r for r in rows if r.get("output_ready") and r.get("surface_attached") and r.get("surface_visible")
                    and r.get("vo-configured") and not r.get("pause") and not r.get("paused-for-cache")
                    and not r.get("core-idle") and not r.get("seeking") and not r.get("mute")
                    and r.get("current-ao") in ("audiotrack", "opensles") and r.get("current-vo") == "gpu"
                    and "time-pos" in r and "audio-pts" in r and "avsync" in r]
            record = {"cycle": i, "samples": len(good), "actual_hwdec": sorted({r.get("hwdec-current", "unavailable") for r in good}),
                      "video_codecs": sorted({r.get("video-codec", "unavailable") for r in good}),
                      "audio_output": sorted({r.get("current-ao", "unavailable") for r in good}),
                      "actual_audio_output_rate": sorted({r["audio-out-params/samplerate"] for r in good if "audio-out-params/samplerate" in r}),
                      "buffering_samples": sum(r.get("paused-for-cache") is True for r in rows)}
            if len(good) >= 3:
                start, end = good[0], good[-1]
                differences = [1000*r["avsync"] for r in good]
                record.update({"media_span_s": end["time-pos"] - start["time-pos"],
                               "first_three_median_avsync_ms": statistics.median(differences[:3]),
                               "last_three_median_avsync_ms": statistics.median(differences[-3:]),
                               "max_abs_avsync_ms": max(map(abs, differences)), "over_200ms": sum(abs(x)>200 for x in differences),
                               **dict(video_render_drops=counter_growth(rows, "frame-drop-count")[0],
                                      render_drop_counter_resets=counter_growth(rows, "frame-drop-count")[1],
                                      decoder_drops=counter_growth(rows, "decoder-frame-drop-count")[0],
                                      decoder_drop_counter_resets=counter_growth(rows, "decoder-frame-drop-count")[1])})
            expected = {"mpv_direct":"mediacodec", "mpv_copy":"mediacodec-copy", "mpv_software":"no"}.get(report["mode"])
            record["requested_path"] = expected or "auto-safe"
            record["requested_path_confirmed"] = bool(good) and (expected is None or all(r.get("hwdec-current") == expected for r in good))
            record["fallback_samples"] = sum(r.get("software_fallback") is True for r in rows)
            record["mistimed_frames"] = counter_growth(rows, "mistimed-frame-count")[0]
            record["vo_delayed_frames"] = counter_growth(rows, "vo-delayed-frame-count")[0]
            if len(good) >= 3 and record["requested_path_confirmed"]:
                start,end = good[0],good[-1]
                media_span = end["time-pos"]-start["time-pos"]
                wall_span = (end["elapsed_ms"]-start["elapsed_ms"])/1000
                fps = start.get("container-fps")
                if fps and media_span>0 and wall_span>0 and all(k in start and k in end and end[k]>=start[k] for k in ("frame-drop-count","decoder-frame-drop-count")):
                    drop = (end["frame-drop-count"]-start["frame-drop-count"])+(end["decoder-frame-drop-count"]-start["decoder-frame-drop-count"])
                    record["estimated_kept_frames_per_wall_second"] = max(0,media_span*fps-drop)/wall_span
                    record["estimated_kept_frames_note"] = "Estimate from media PTS and internal drop counters; not direct display presentation measurement."
            record["coverage"] = len(good) >= 3 and record.get("media_span_s", 0) >= .5*report["seconds"] and record["requested_path_confirmed"]
        else:
            good = [r for r in rows if r.get("first_frame") and r.get("playing") and "time-pos" in r and r.get("volume", 0)>0]
            record = {"cycle": i, "samples": len(good),
                      "video_decoder": sorted({r.get("video_decoder", "unavailable") for r in good}),
                      "audio_decoder": sorted({r.get("audio_decoder", "unavailable") for r in good}),
                      "source_audio_rate": sorted({r["source_audio_sample_rate"] for r in good if "source_audio_sample_rate" in r}),
                      "buffering_samples": sum(r.get("playback_state")==2 for r in rows)}
            if len(good) >= 3:
                first, last = good[0], good[-1]
                record.update({"media_span_s": last["time-pos"]-first["time-pos"],
                               **dict(rendered_frames=counter_growth(good, "rendered_frames")[0],
                                      render_counter_resets=counter_growth(good, "rendered_frames")[1],
                                      video_dropped_frames=counter_growth(good, "dropped_frames")[0],
                                      video_drop_counter_resets=counter_growth(good, "dropped_frames")[1])})
            record["coverage"] = len(good) >= 3 and record.get("media_span_s", 0)>=.5*report["seconds"]
        result["cycle_results"].append(record)
    result["correction"] = report.get("correction", "baseline")
    result["actions"] = [r for r in report["samples"] if "action" in r or "debug_transition" in r]
    result["controls_exercised"] = (not report["controls"] or
        ({"pause_3s","seek_forward_5s"}.issubset({r.get("action") for r in result["actions"]})
         and any(r.get("action")=="pause_readback" and r.get("actual_pause") is True for r in result["actions"])))
    result["actual_clock_capture"] = "internal player counters only; no physical HDMI/display-audio timestamp capture"
    result["coverage"] = report["status"] == "reached_end" and all(r["coverage"] for r in result["cycle_results"]) and result["controls_exercised"]
    return result


def main():
    pa = argparse.ArgumentParser()
    pa.add_argument("--serial", required=True, help="Explicit, authorized target serial (no default)")
    pa.add_argument("--confirm-target", required=True, help="Repeat serial after the owner approves device occupancy")
    pa.add_argument("--engine", choices=["mpv", "media3"], required=True)
    pa.add_argument("--mode", choices=["mpv_auto","mpv_copy","mpv_direct","mpv_software"], default="mpv_auto")
    pa.add_argument("--speed", choices=["1.0","1.5","2.0"], default="1.0")
    pa.add_argument("--correction", choices=["baseline","decoder_vo","adaptive_speed","speed_cycle"], default="baseline")
    pa.add_argument("--cycles", type=int, default=1)
    pa.add_argument("--controls", action="store_true")
    pa.add_argument("--fixture", type=Path, required=True)
    pa.add_argument("--fixture-metadata", type=Path, required=True)
    pa.add_argument("--out", type=Path, required=True)
    pa.add_argument("--on-device-origin", action="store_true", help="Old TCP ADB: standalone vendor lighttpd only on 127.0.0.1, own temp files")
    a = pa.parse_args()
    if a.serial != a.confirm_target or not a.serial:
        raise SystemExit("Explicit matching target confirmation is required")
    if not a.fixture.is_file() or a.cycles<1 or a.cycles>20 or (a.controls and a.cycles>1):
        raise SystemExit("Invalid fixture/test cycles")
    metadata = json.loads(a.fixture_metadata.read_text())
    markers = metadata["markers"]
    if not markers or any(m["flash"]<200 or m["dark"]>50 or m["tone_rms"]<500 or m["silent_rms"]>100 for m in markers):
        raise SystemExit("Fixture lacks verified synthetic sound/flash markers")
    track = next(s for s in metadata["streams"] if s["codec_type"]=="video")
    codec = "avc" if track["codec_name"]=="h264" else "hevc" if track["codec_name"]=="hevc" else None
    seconds = round(float(track["duration"]))
    if not codec or seconds<10 or seconds*a.cycles>1200:
        raise SystemExit("Unsupported fixture")
    a.out.mkdir(parents=True, exist_ok=False)
    command = ["adb", "-s", a.serial]
    def adb(*args, check=True, timeout=20):
        return subprocess.run(command+list(args), capture_output=True, check=check, timeout=timeout).stdout
    pkg = "rocks.aston.hongguotv" + (".mpv" if a.engine=="mpv" else "") + ".decoderlab.debug"
    activity = "MpvAvsyncExperimentActivity" if a.engine=="mpv" else "Media3AvsyncExperimentActivity"
    def verify_activity():
        current=adb("shell","dumpsys","activity","activities").decode(errors="replace")
        active=[line.strip() for line in current.splitlines() if "mResumedActivity" in line or "topResumedActivity" in line]
        return any(pkg+"/" in line for line in active)
    sdk=int(adb("shell","getprop","ro.build.version.sdk").strip())
    abis=adb("shell","getprop","ro.product.cpu.abilist").decode().strip().split(",")
    if sdk<23 or (a.engine=="mpv" and not set(abis)&{"arm64-v8a","armeabi-v7a","x86_64"}):
        raise SystemExit("Device SDK/ABI not supported by experiment package")
    p=adb("shell","pm","path",pkg,check=False).decode().strip()
    if not p.startswith("package:"):
        raise SystemExit("Install only the validated experimental APK separately; this script deliberately does not install")
    if re.search(r"\btcp:18763\b", adb("reverse","--list",check=False).decode()):
        raise SystemExit("ADB reverse port already occupied; do not override")
    with a.fixture.open("rb") as src:
        digest=hashlib.file_digest(src,"sha256").hexdigest() if hasattr(hashlib,"file_digest") else hashlib.sha256(src.read()).hexdigest()
    (a.out/"fixture-sha256.txt").write_text(digest+"\n")
    (a.out/"fixture.json").write_text(json.dumps(metadata,indent=2))
    (a.out/"device.json").write_text(json.dumps({"sdk":sdk,"abis":abis,"engine":a.engine},indent=2))
    log=(a.out/"http.log").open("w")
    origin=None
    remote=None
    remote_pid=None
    reversed_=False
    started=False
    try:
        if a.on_device_origin:
            # Legacy Realtek TCP ADB cannot reverse. Never alter its existing lighttpd
            # service: start a new isolated instance with a random test docroot,
            # restricted to 127.0.0.1 and dropping privileges to shell.
            listeners=adb("shell","netstat","-tnl").decode(errors="replace")
            if re.search(r":18763\s",listeners):
                raise RuntimeError("Device loopback port occupied, do not override")
            remote="/data/local/tmp/hg-avsync-"+uuid.uuid4().hex[:16]
            path=remote+"/www/minireel-proxy/media/000000000000000000000001.mp4"
            second=path.replace("000001.mp4","000002.mp4")
            adb("shell",f"test ! -e {remote} && mkdir -p {remote}/www/minireel-proxy/media")
            adb("push",str(a.fixture),path,timeout=60)
            adb("shell",f"ln {path} {second}")
            remote_hash=adb("shell",f"/sbin/busybox sha256sum {path}").decode().strip().split()[0]
            if remote_hash!=digest: raise RuntimeError("Device fixture SHA256 mismatch")
            cfg=a.out/"fixture.conf"
            cfg.write_text(
                f'server.document-root = "{remote}/www"\n'
                'server.bind = "127.0.0.1"\nserver.port = 18763\n'
                f'server.pid-file = "{remote}/fixture.pid"\nserver.errorlog = "{remote}/error.log"\n'
                'server.range-requests = "enable"\nmimetype.assign = ( ".mp4" => "video/mp4" )\n'
                'server.username = "shell"\nserver.groupname = "shell"\n')
            adb("push",str(cfg),remote+"/fixture.conf")
            check=adb("shell",f"chown -R 2000:2000 {remote}; chmod 750 {remote}; /system/bin/lighttpd -t -f {remote}/fixture.conf -m /system/lib/web-plugins").decode(errors="replace")
            if "Syntax OK" not in check: raise RuntimeError("Device loopback config rejected: "+check)
            adb("shell",f"/system/bin/lighttpd -f {remote}/fixture.conf -m /system/lib/web-plugins")
            time.sleep(.5)
            remote_pid=adb("shell","cat",remote+"/fixture.pid",check=False).decode().strip()
            if not remote_pid.isdigit(): raise RuntimeError("No isolated loopback service PID")
            cmdline=adb("exec-out","cat",f"/proc/{remote_pid}/cmdline",check=False)
            if (remote+"/fixture.conf").encode() not in cmdline: raise RuntimeError("Foreign PID; refuse")
            listeners=adb("shell","netstat","-tnl").decode(errors="replace")
            lines=[line for line in listeners.splitlines() if re.search(r":18763\s",line)]
            if not lines or any("127.0.0.1:18763" not in line for line in lines):
                raise RuntimeError("Fixture origin not loopback-only")
            request="GET /minireel-proxy/media/000000000000000000000001.mp4 HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=0-31\r\nConnection: close\r\n\r\n"
            escaped=request.replace("\r","\\r").replace("\n","\\n")
            response=adb("shell",f"printf '{escaped}' | /system/xbin/nc -w 3 127.0.0.1 18763",check=False)
            if b"206 Partial Content" not in response or b"Content-Length: 32" not in response:
                raise RuntimeError("Device Range probe failed")
            (a.out/"origin.txt").write_text(f"device loopback; pid={remote_pid}; exact media SHA verified; 206 partial content\n")
        else:
            origin=subprocess.Popen([sys.executable,str(Path(__file__).with_name("mpv_avsync_fixture.py")),
                                     "serve",str(a.fixture)],stdout=log,stderr=log)
            import urllib.request
            url="http://127.0.0.1:18763/minireel-proxy/media/000000000000000000000001.mp4"
            for _ in range(30):
                if origin.poll() is not None:
                    raise RuntimeError("Synthetic origin failed")
                try:
                    with urllib.request.urlopen(urllib.request.Request(url,headers={"Range":"bytes=0-31"}), timeout=1) as response:
                        if response.status==206 and len(response.read())==32: break
                except OSError: pass
                time.sleep(.25)
            else: raise RuntimeError("Synthetic origin not ready")
            adb("reverse","tcp:18763","tcp:18763"); reversed_=True
        adb("shell","am","force-stop",pkg)
        adb("shell","run-as",pkg,"rm","-f","files/mpv-avsync.json")
        args=["shell","am","start","-W","-n",pkg+"/rocks.aston.hongguotv."+activity,
              "--ei","seconds",str(seconds),"--ei","cycles",str(a.cycles),
              "--ei","width",str(track["width"]),"--ei","height",str(track["height"]),
              "--es","speed",a.speed,"--es","codec",codec,"--es","mode",a.mode,"--es","correction",a.correction,
              "--ez","controls",str(a.controls).lower()]
        launch=adb(*args).decode(errors="replace")
        started=True
        (a.out/"launch.txt").write_text(launch)
        time.sleep(12)
        if not verify_activity():
            raise RuntimeError("Test no longer foreground; stop without capturing other app")
        (a.out/"screen.png").write_bytes(adb("exec-out","screencap","-p"))
        # Keep only this test package's PID/active track lines, not unrelated apps.
        pid=[value for value in adb("shell","pidof",pkg,check=False).decode().strip().split() if value.isdigit()]
        if not pid:  # Android 6 toybox may not expose pidof
            rows=adb("shell",f"ps | grep -F '{pkg}'",check=False).decode().splitlines()
            pid=[x.split()[1] for x in rows if len(x.split())>2 and x.split()[-1]==pkg and x.split()[1].isdigit()]
        mixer=adb("shell","dumpsys","media.audio_flinger",check=False).decode(errors="replace")
        relevant=[line for line in mixer.splitlines() if pkg in line or any(re.search(r"\byes\s+"+re.escape(n)+r"\b",line) for n in pid)]
        (a.out/"audio-active-track.txt").write_text("\n".join(relevant)+"\n")
        deadline=time.monotonic()+seconds*a.cycles/max(1.0 if a.correction in ("adaptive_speed","speed_cycle") else float(a.speed), 0.5)+150
        report=None
        while time.monotonic()<deadline:
            if not verify_activity():
                raise RuntimeError("Test no longer foreground; stop test")
            raw=adb("exec-out","run-as",pkg,"cat","files/mpv-avsync.json",check=False)
            try:
                candidate=json.loads(raw)
                if isinstance(candidate,dict) and "status" in candidate and isinstance(candidate.get("samples"),list):
                    report=candidate; break
            except (json.JSONDecodeError,UnicodeDecodeError): pass
            time.sleep(8)
        if report is None: raise RuntimeError("No finalized experiment report")
        (a.out/"metrics.json").write_text(json.dumps(report,indent=2))
        out=summary(report)
        (a.out/"summary.json").write_text(json.dumps(out,indent=2))
        print(json.dumps(out,indent=2))
        if not out["coverage"]:
            raise SystemExit("insufficient experiment coverage; inspect result")
    finally:
        if started:
            adb("shell","am","force-stop",pkg,check=False)
        if reversed_:
            adb("reverse","--remove","tcp:18763",check=False)
        if origin is not None:
            origin.terminate()
            origin.wait(timeout=10)
        if remote is not None:
            try:
                # No PID-file visible during a startup failure: only clean our unique temp directory.
                if remote_pid is None:
                    remote_pid=adb("shell","cat",remote+"/fixture.pid",check=False).decode().strip()
                if remote_pid and remote_pid.isdigit():
                    cmdline=adb("exec-out","cat",f"/proc/{remote_pid}/cmdline",check=False)
                    if (remote+"/fixture.conf").encode() not in cmdline:
                        raise RuntimeError("Refuse to kill unknown process "+remote_pid)
                    adb("shell","kill",remote_pid,check=False)
                    for _ in range(20):
                        live=adb("exec-out","cat",f"/proc/{remote_pid}/cmdline",check=False)
                        if (remote+"/fixture.conf").encode() not in live: break
                        time.sleep(.1)
                    else: raise RuntimeError("Isolated lighttpd still running")
                adb("shell","rm","-rf",remote)
                (a.out/"origin-cleaned.txt").write_text("Removed only experiment origin and temporary files.\n")
            except Exception as error:
                print("ORIGIN CLEANUP ERROR",str(error),file=sys.stderr)
                raise
        log.close()


if __name__=="__main__":
    main()
