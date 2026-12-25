"""Prepare and verify a complete device build. Run in mobile/."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys

assets = json.loads(Path("ios-assets.json").read_text())
public = Path("ios/App/App/public")
base = "https://raw.githubusercontent.com/694608556-collab/COC-CHATGPT/efd2107315903bcfac43dab602c84cd88921edd3/src/renderer/src/assets/fonts/"

def check_assets(directory):
    actual = {str(p.relative_to(directory)): hashlib.sha256(p.read_bytes()).hexdigest()
              for p in directory.rglob("*") if p.is_file()}
    if actual != assets:
        raise SystemExit("Wrong assets: " + repr([x for x in set(actual) | set(assets)
                                                 if actual.get(x) != assets.get(x)]))
    assert 'data-platform="ios"' in (directory / "index.html").read_text()

if sys.argv[1] == "prepare":
    (public / "fonts").mkdir(exist_ok=True)
    for relpath in assets:
        if relpath.startswith("fonts/"):
            font = Path(relpath)
            name = font.name.rsplit("-", 1)[0] + font.suffix
            subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location",
                            "--proto", "=https", "--proto-redir", "=https", "--retry", "4",
                            base + name, "-o", str(public / font)], check=True)
    check_assets(public)
    print("Application resources verified", len(assets))
elif sys.argv[1] == "verify":
    app = Path(sys.argv[2])
    info = plistlib.loads((app / "Info.plist").read_bytes())
    assert info["CFBundleIdentifier"] == "coc.logbook"
    assert info["CFBundleShortVersionString"] == "1.5.0" and info["CFBundleVersion"] == "78"
    assert sorted(info["UIDeviceFamily"]) == [1, 2]
    assert info.get("NSPhotoLibraryAddUsageDescription") and not info.get("NSPhotoLibraryUsageDescription")
    assert b"saveImageToAlbum:" in (app / info["CFBundleExecutable"]).read_bytes()
    assert b"saveImageToAlbum" in (app / "public/app.js").read_bytes()
    assert info["MinimumOSVersion"] == "15.0"
    assert info["DTPlatformName"] == "iphoneos"
    assert str(info.get("CAPACITOR_DEBUG", "")).lower() not in {"true", "yes", "1"}
    assert not (app / "embedded.mobileprovision").exists() and not (app / "_CodeSignature").exists()
    assert not json.loads((app / "capacitor.config.json").read_text()).get("server", {}).get("url")
    check_assets(app / "public")
    arch = subprocess.check_output(["lipo", "-archs", app / info["CFBundleExecutable"]], text=True).split()
    assert arch == ["arm64"]
    for p in app.rglob("*"):
        assert p.suffix.lower() not in {".p12", ".pfx", ".password", ".jks", ".mobileprovision",
                                       ".map", ".db", ".sqlite", ".keystore", ".log", ".pem"}
    result = {k: info[k] for k in ("CFBundleIdentifier", "CFBundleVersion", "CFBundleShortVersionString",
                                   "MinimumOSVersion", "UIDeviceFamily", "DTPlatformName", "DTSDKName", "DTXcode")}
    result.update(commit=os.environ["GITHUB_SHA"], run=os.environ["GITHUB_RUN_ID"],
                  resources=len(assets), architectures=arch, signed=False)
    print(json.dumps(result))
    Path("../release/build.json").write_text(json.dumps(result, indent=2) + "\n")
else:
    raise SystemExit(2)
