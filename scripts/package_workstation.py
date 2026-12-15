#!/usr/bin/env python3
"""
Briskli 2.0 Portable Workstation Release Packager (MIT Clean Source Helper).
Bundles compiled `briskli.exe` / `briskli`, the clean `plugin/` tree, optional
local portable ImageMagick/ONNX runtime assets (never committed to Git), cross-platform
launch scripts, and a SHA-384 WORKSTATION_MANIFEST.sha384 for GitHub Releases.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import sys


IGNORE_DIR_NAMES = {".git", "__pycache__", "node_modules", "target", ".briskli", "dist", "workstation-release"}
IGNORE_FILE_SUFFIXES = (".sqlite", ".sqlite-wal", ".sqlite-shm", ".tmp", ".log")


def sha384_file(path: str) -> str:
    h = hashlib.sha384()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def find_briskli_binary(repo_root: str) -> str | None:
    bin_name = "briskli.exe" if sys.platform == "win32" else "briskli"
    for cand in (
        os.path.join(repo_root, "bin", bin_name),
        os.path.join(repo_root, "target", "release", bin_name),
        shutil.which(bin_name) or "",
    ):
        if cand and os.path.isfile(cand):
            return os.path.abspath(cand)
    return None


def find_imagemagick_dir() -> str | None:
    env_mag = os.environ.get("BRISKLI_MAGICK")
    if env_mag and os.path.isfile(env_mag):
        return os.path.dirname(os.path.abspath(env_mag))
    home_mag = os.path.join(os.path.expanduser("~"), "ImageMagick")
    if os.path.isfile(os.path.join(home_mag, "magick.exe")) or os.path.isfile(os.path.join(home_mag, "magick")):
        return home_mag
    hit = shutil.which("magick")
    if hit:
        return os.path.dirname(os.path.abspath(hit))
    return None


def copy_clean_tree(src: str, dst: str) -> int:
    count = 0
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in IGNORE_DIR_NAMES]
        rel_dir = os.path.relpath(root, src)
        target_dir = dst if rel_dir == "." else os.path.join(dst, rel_dir)
        os.makedirs(target_dir, exist_ok=True)
        for fn in files:
            if ".prev." in fn or fn.endswith(IGNORE_FILE_SUFFIXES):
                continue
            shutil.copy2(os.path.join(root, fn), os.path.join(target_dir, fn))
            count += 1
    return count


def main() -> int:
    parser = argparse.ArgumentParser(description="Package Briskli 2.0 Portable Workstation bundle.")
    parser.add_argument("--repo-root", default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    parser.add_argument("--output", default=os.path.join(".", "dist", "briskli-workstation"))
    parser.add_argument("--dry-run", action="store_true", help="Inspect detected components without writing output")
    parser.add_argument("--check-local", action="store_true", help="Verify local binaries/runtimes are discoverable")
    parser.add_argument("--models-dir", default="", help="Optional local ONNX/YOLO weights directory to bundle")
    args = parser.parse_args()

    repo_root = os.path.abspath(args.repo_root)
    plugin_src = os.path.join(repo_root, "plugin")
    briskli_bin = find_briskli_binary(repo_root)
    magick_dir = find_imagemagick_dir()
    node_bin = shutil.which("node")
    py_bin = sys.executable

    print(f"[packager] repo_root     : {repo_root}")
    print(f"[packager] plugin_src    : {plugin_src} (exists={os.path.isdir(plugin_src)})")
    print(f"[packager] briskli_bin   : {briskli_bin or 'MISSING'}")
    print(f"[packager] imagemagick   : {magick_dir or 'OPTIONAL_MISSING'}")
    print(f"[packager] python_host   : {py_bin}")
    print(f"[packager] node_host     : {node_bin or 'OPTIONAL_MISSING'}")

    if args.check_local and not os.path.isdir(plugin_src):
        print("[packager] ERROR: plugin/ tree missing under repo_root", file=sys.stderr)
        return 2

    if args.dry_run:
        print("[packager] DRY_RUN_OK=1")
        return 0

    out_dir = os.path.abspath(args.output)
    os.makedirs(os.path.join(out_dir, "bin"), exist_ok=True)
    if briskli_bin:
        shutil.copy2(briskli_bin, os.path.join(out_dir, "bin", os.path.basename(briskli_bin)))
    if os.path.isdir(plugin_src):
        copied = copy_clean_tree(plugin_src, os.path.join(out_dir, "plugin"))
        print(f"[packager] copied {copied} plugin file(s)")

    if magick_dir and os.path.isdir(magick_dir):
        rt_mag = os.path.join(out_dir, "runtime", "imagemagick")
        copy_clean_tree(magick_dir, rt_mag)

    if args.models_dir and os.path.isdir(args.models_dir):
        copy_clean_tree(args.models_dir, os.path.join(out_dir, "runtime", "models"))

    with open(os.path.join(out_dir, "launch-briskli.bat"), "w", encoding="utf-8", newline="\r\n") as f:
        f.write("@echo off\nsetlocal\n")
        f.write("set BRISKLI_BIN=%~dp0bin\\briskli.exe\n")
        f.write("if exist \"%~dp0runtime\\imagemagick\\magick.exe\" set BRISKLI_MAGICK=%~dp0runtime\\imagemagick\\magick.exe\n")
        f.write("node \"%~dp0plugin\\sidecars\\viewer\\main.mjs\" --standalone-portal %*\n")

    with open(os.path.join(out_dir, "launch-briskli.sh"), "w", encoding="utf-8", newline="\n") as f:
        f.write("#!/usr/bin/env sh\nset -eu\n")
        f.write("DIR=\"$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)\"\n")
        f.write("export BRISKLI_BIN=\"$DIR/bin/briskli\"\n")
        f.write("exec node \"$DIR/plugin/sidecars/viewer/main.mjs\" --standalone-portal \"$@\"\n")

    manifest_entries = []
    for root, _, files in os.walk(out_dir):
        for fn in sorted(files):
            if fn == "WORKSTATION_MANIFEST.sha384":
                continue
            fp = os.path.join(root, fn)
            rel = os.path.relpath(fp, out_dir).replace("\\", "/")
            manifest_entries.append(f"{sha384_file(fp)}  {rel}")

    manifest_entries.sort()
    with open(os.path.join(out_dir, "WORKSTATION_MANIFEST.sha384"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(manifest_entries) + "\n")

    print(f"[packager] BUNDLE_OK=1 files={len(manifest_entries)} out={out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
