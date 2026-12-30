#!/usr/bin/env python3
"""Verify debug-only physical A/V experiment APKs before private temporary draft delivery."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import zipfile

LIBMPV_SHA = {
    "arm64-v8a": "4a77ebff52bec1bd06feefd588ea4c26f2ef604ad70c780fdc2279d6c9802e31",
    "armeabi-v7a": "63fcca1acbdf46e231f226298537c8b6a0cec9f4f0c1101eba82cfb08bc21c4e",
    "x86_64": "5bfebe66352e9234c5415e1c178871793bdfb3d395674b81b76d87ea72985b6f",
}
JNI_SHA = {
    "arm64-v8a": "f88f1afd9421fdec19fa547796d3031c2df3eaa97f34449b1d788907587e2f4c",
    "armeabi-v7a": "30106dab4c6a9b0dc30d7efcee819fb180875c77c2090e793a9f1b18fb407e88",
    "x86_64": "0f5d9adcdbaa321faf1d3f7132b10024764143cfd050decee99f53d49933ded3",
}


def verify(path, flavor):
    tools = Path(os.environ["ANDROID_HOME"]) / "build-tools/35.0.0"
    def aapt(*args):
        return subprocess.check_output([str(tools / "aapt"), *args], text=True)
    badging = aapt("dump", "badging", path)
    manifest = aapt("dump", "xmltree", path, "AndroidManifest.xml")
    suffix = ".mpv" if flavor == "mpv" else ""
    package = f"rocks.aston.hongguotv{suffix}.decoderlab.debug"
    activity = "MpvAvsyncExperimentActivity" if flavor == "mpv" else "Media3AvsyncExperimentActivity"
    code = 163 if flavor == "mpv" else 212
    assert f"name='{package}'" in badging and f"versionCode='{code}'" in badging, badging
    assert "versionName='0.2.213-debug'" in badging and "sdkVersion:'23'" in badging
    assert "application-debuggable" in badging
    assert activity in manifest and "rocks.aston.hongguotv.MainActivity" not in manifest
    assert "android.intent.category.LAUNCHER" not in manifest and "android.intent.category.LEANBACK_LAUNCHER" not in manifest
    assert "rocks.aston.hongguotv.CoreService" not in manifest
    signature = subprocess.check_output([str(tools / "apksigner"), "verify", "--verbose", "--print-certs", path], text=True)
    assert "CN=Android Debug" in signature, signature
    signer = re.findall(r"Signer #\d+ certificate SHA-256 digest: ([0-9a-f]+)", signature)
    assert len(signer) == 1
    native = {}
    with zipfile.ZipFile(path) as apk:
        names = set(apk.namelist())
        assert not any(n.endswith("/libhongguotv.so") for n in names), "No business core in test package"
        for abi in LIBMPV_SHA:
            for name, original in (("libmpv.so", LIBMPV_SHA), ("libhongguompv.so", JNI_SHA)):
                entry = f"lib/{abi}/{name}"
                assert (entry in names) == (flavor == "mpv"), entry
                if flavor == "mpv":
                    actual = hashlib.sha256(apk.read(entry)).hexdigest()
                    assert actual == original[abi], (entry, actual, original[abi])
                    native[entry] = actual
    return dict(flavor=flavor, package=package, activity=activity, min_sdk=23,
                version="0.2.213-debug", application_code=code, debug_signer=signer[0],
                sha256=hashlib.sha256(Path(path).read_bytes()).hexdigest(), native= native)


def main():
    if len(sys.argv) != 4:
        raise SystemExit("standard.apk mpv.apk output.json required")
    results = [verify(sys.argv[1], "standard"), verify(sys.argv[2], "mpv")]
    assert results[0]["debug_signer"] == results[1]["debug_signer"]
    print(json.dumps(results, indent=2))
    Path(sys.argv[3]).write_text(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
