"""下载并校验 ST 原版 CustomHID；原版与本工程修改版分开放。"""
import concurrent.futures
import hashlib
import json
import pathlib
import urllib.request
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
COMMIT = "94cae6e83f00e276a11957e7833c01ac3d0bd7af"
REPO = "STMicroelectronics/STM32CubeF4"
APP = "Projects/STM324xG_EVAL/Applications/USB_Device/CustomHID_Standalone/"
LIB = "Middlewares/ST/STM32_USB_Device_Library/"
DEST = ROOT / "references/st-customhid-official"


def get(url):
    request = urllib.request.Request(url, headers={"User-Agent": "ADS1115-learning-reference"})
    with urllib.request.urlopen(request, timeout=40) as response:
        return response.read()


def main():
    tree = json.loads(get(f"https://api.github.com/repos/{REPO}/git/trees/{COMMIT}?recursive=1"))
    assert not tree.get("truncated"), "GitHub tree incomplete"
    paths = [item["path"] for item in tree["tree"] if item["type"] == "blob" and (
        item["path"].startswith(APP) or item["path"].startswith(LIB + "Class/CustomHID/")
        or item["path"] in (LIB + "LICENSE.md", "LICENSE.md"))]
    assert len(paths) >= 12, "Missing official application files"

    def download(path):
        url = f"https://raw.githubusercontent.com/{REPO}/{COMMIT}/{path}"
        data = get(url)
        target = DEST / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)  # 原始字节保持不变，中文说明另存，不改原作者代码。
        return {"path": path, "url": url, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}

    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        files = sorted(pool.map(download, paths), key=lambda item: item["path"])
    manifest = {"repository": REPO, "tag": "v1.28.3", "commit": COMMIT, "files": files}
    (DEST / "DOWNLOAD_MANIFEST.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    archive = ROOT / "references/ST_CUSTOMHID_OFFICIAL_94cae6e8.zip"
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zipped:
        for item in files:
            zipped.write(DEST / item["path"], item["path"])
        zipped.write(DEST / "DOWNLOAD_MANIFEST.json", "DOWNLOAD_MANIFEST.json")
    print(f"Downloaded {len(files)} original files; SHA256 manifest and ZIP saved.")


if __name__ == "__main__":
    main()
