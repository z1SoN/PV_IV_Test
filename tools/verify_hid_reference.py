"""校验原版 SHA-256；显式 --refresh 时更新迁移快照和官方对照补丁。"""
import argparse
import difflib
import hashlib
import json
from pathlib import Path
import shutil
import zipfile

ROOT = Path(__file__).resolve().parents[1]
OFFICIAL = ROOT / "references/st-customhid-official"
REVIEW = ROOT / "references/st-customhid-review"
LIB = "Middlewares/ST/STM32_USB_Device_Library/Class/CustomHID/"
APP = "Projects/STM324xG_EVAL/Applications/USB_Device/CustomHID_Standalone/"
SOURCES = ["Core/Inc/hid_protocol.h", "Core/Src/hid_protocol.c", "Core/Src/usb_telemetry.c",
           "Core/Src/measurement_control.c", "USB_DEVICE/App/usbd_customhid_if.c",
           "USB_DEVICE/App/usbd_customhid_if.h", "USB_DEVICE/App/usb_device.c",
           "USB_DEVICE/App/usbd_desc.c", "USB_DEVICE/Target/usbd_conf.h",
           "USB_DEVICE/Target/usbd_conf.c", LIB + "Src/usbd_customhid.c", LIB + "Inc/usbd_customhid.h",
           "web/dist/hid-protocol.js", "web/dist/hid-transport.js", "web/dist/debug-page.js", "web/dist/realtime-trend.js"]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--refresh", action="store_true")
    args = parser.parse_args()
    manifest = json.loads((OFFICIAL / "DOWNLOAD_MANIFEST.json").read_text(encoding="utf-8"))
    for item in manifest["files"]:
        assert sha(OFFICIAL / item["path"]) == item["sha256"], "Official source changed: " + item["path"]
    with zipfile.ZipFile(ROOT / "references/ST_CUSTOMHID_OFFICIAL_94cae6e8.zip") as archive:
        for item in manifest["files"]:
            assert hashlib.sha256(archive.read(item["path"])).hexdigest() == item["sha256"]
    old = ROOT / "references/cdc-before-hid"
    for item in json.loads((old / "SNAPSHOT_MANIFEST.json").read_text(encoding="utf-8")):
        assert sha(old / item["path"]) == item["sha256"], "CDC backup changed: " + item["path"]
    REVIEW.mkdir(exist_ok=True)
    if args.refresh:
        saved = []
        for name in SOURCES:
            dest = REVIEW / "migration-snapshot" / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, dest)
            saved.append({"path": name, "sha256": sha(dest)})
        (REVIEW / "MIGRATION_MANIFEST.json").write_text(json.dumps(saved, indent=2), encoding="utf-8")
        for output, pairs in {
            "st-class.patch": [(LIB + "Src/usbd_customhid.c", LIB + "Src/usbd_customhid.c")],
            "st-interface.patch": [(APP + "Src/usbd_customhid_if.c", "USB_DEVICE/App/usbd_customhid_if.c")],
        }.items():
            patch = []
            for original, adapted in pairs:
                patch.extend(difflib.unified_diff((OFFICIAL / original).read_text().splitlines(True),
                    (ROOT / adapted).read_text(encoding="utf-8").splitlines(True),
                    fromfile="ST-official/" + original, tofile="project/" + adapted))
            (REVIEW / output).write_text("".join(patch), encoding="utf-8")
        for name in ["hid-protocol.js", "hid-transport.js", "protocol.js"]:
            shutil.copy2(ROOT / "web/dist" / name, ROOT / "examples/hid-webhid" / name)
    for item in json.loads((REVIEW / "MIGRATION_MANIFEST.json").read_text(encoding="utf-8")):
        assert sha(REVIEW / "migration-snapshot" / item["path"]) == item["sha256"]
        assert sha(ROOT / item["path"]) == item["sha256"], "Refresh migration snapshot: " + item["path"]
    for name in ["hid-protocol.js", "hid-transport.js", "protocol.js"]:
        assert sha(ROOT / "web/dist" / name) == sha(ROOT / "examples/hid-webhid" / name)
    result = {"official_files_verified": len(manifest["files"]), "official_zip": "verified", "commit": manifest["commit"],
              "migration_files_verified": len(SOURCES), "cdc_backup": "verified", "minimal_example": "in_sync"}
    (REVIEW / "REFERENCE_CHECK.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
