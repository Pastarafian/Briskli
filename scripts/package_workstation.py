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
WINDOWS_RUNTIME_DLLS = ("libcrypto-3-x64.dll", "libssl-3-x64.dll", "WebView2Loader.dll")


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


def find_windows_runtime_dlls(repo_root: str, briskli_bin: str | None) -> list[str]:
    if sys.platform != "win32":
        return []
    search_dirs: list[str] = []
    if briskli_bin:
        search_dirs.append(os.path.dirname(os.path.abspath(briskli_bin)))
    search_dirs.extend([
        os.path.join(repo_root, "bin"),
        os.path.join(repo_root, "target", "release"),
    ])
    found: list[str] = []
    for dll in WINDOWS_RUNTIME_DLLS:
        for d in search_dirs:
            cand = os.path.join(d, dll)
            if os.path.isfile(cand):
                found.append(os.path.abspath(cand))
                break
    return found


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


def ensure_standalone_sidecar_shim(out_plugin_dir: str) -> bool:
    viewer_dir = os.path.join(out_plugin_dir, "sidecars", "viewer")
    if not os.path.isdir(viewer_dir):
        return False
    shim_dir = os.path.join(viewer_dir, "node_modules", "sidecar_sdk")
    if os.path.isdir(shim_dir):
        return False
    os.makedirs(shim_dir, exist_ok=True)
    with open(os.path.join(shim_dir, "package.json"), "w", encoding="utf-8", newline="\n") as f:
        f.write('{"name":"sidecar_sdk","version":"0.0.0-standalone","type":"module","main":"index.js"}\n')
    with open(os.path.join(shim_dir, "index.js"), "w", encoding="utf-8", newline="\n") as f:
        f.write(
            "// Zero-dep standalone shim for --standalone-portal mode.\n"
            "export class Response {\n"
            "  constructor(body = null, init = {}) {\n"
            "    this.body = body;\n"
            "    this.status = init.status ?? 200;\n"
            "    this.headers = init.headers ?? {};\n"
            "  }\n"
            "}\n"
            "export class SidecarApp {\n"
            "  constructor() { this.config = {}; }\n"
            "  run() {}\n"
            "}\n"
        )
    return True


def verify_bundle_manifest(bundle_dir: str) -> int:
    root = os.path.abspath(bundle_dir)
    manifest_path = os.path.join(root, "WORKSTATION_MANIFEST.sha384")
    if not os.path.isfile(manifest_path):
        print(f"[packager] ERROR: Missing manifest: {manifest_path}", file=sys.stderr)
        return 2
    checked = 0
    failures = 0
    with open(manifest_path, "r", encoding="utf-8") as f:
        for line_no, raw in enumerate(f, 1):
            line = raw.rstrip("\r\n")
            if not line.strip():
                continue
            parts = line.split("  ", 1)
            if len(parts) != 2:
                print(f"[packager] ERROR: Malformed manifest line {line_no}", file=sys.stderr)
                failures += 1
                continue
            expected_hash, rel = parts
            fp = os.path.join(root, rel.replace("/", os.sep))
            if not os.path.isfile(fp):
                print(f"[packager] ERROR: Missing file in bundle: {rel}", file=sys.stderr)
                failures += 1
                continue
            actual_hash = sha384_file(fp)
            if actual_hash != expected_hash:
                print(f"[packager] ERROR: SHA-384 mismatch on {rel}", file=sys.stderr)
                failures += 1
                continue
            checked += 1
    if failures > 0:
        print(f"[packager] VERIFY_FAIL=1 checked={checked} failures={failures}", file=sys.stderr)
        return 1
    print(f"[packager] VERIFY_OK=1 files={checked} bundle={root}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Package Briskli 2.0 Portable Workstation bundle.")
    parser.add_argument("--repo-root", default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    parser.add_argument("--output", default=os.path.join(".", "dist", "briskli-workstation"))
    parser.add_argument("--dry-run", action="store_true", help="Inspect detected components without writing output")
    parser.add_argument("--check-local", action="store_true", help="Verify local binaries/runtimes are discoverable")
    parser.add_argument("--allow-missing-bin", action="store_true", help="Allow packaging without a compiled briskli binary")
    parser.add_argument("--verify", default="", help="Verify an existing bundle directory against WORKSTATION_MANIFEST.sha384")
    parser.add_argument("--models-dir", default="", help="Optional local ONNX/YOLO weights directory to bundle")
    args = parser.parse_args()

    if args.verify:
        return verify_bundle_manifest(args.verify)

    repo_root = os.path.abspath(args.repo_root)
    plugin_src = os.path.join(repo_root, "plugin")
    briskli_bin = find_briskli_binary(repo_root)
    runtime_dlls = find_windows_runtime_dlls(repo_root, briskli_bin)
    magick_dir = find_imagemagick_dir()
    node_bin = shutil.which("node")
    py_bin = sys.executable

    print(f"[packager] repo_root     : {repo_root}")
    print(f"[packager] plugin_src    : {plugin_src} (exists={os.path.isdir(plugin_src)})")
    print(f"[packager] briskli_bin   : {briskli_bin or 'MISSING'}")
    if sys.platform == "win32":
        print(f"[packager] runtime_dlls  : {len(runtime_dlls)}/{len(WINDOWS_RUNTIME_DLLS)} ({', '.join(os.path.basename(p) for p in runtime_dlls) or 'NONE'})")
    print(f"[packager] imagemagick   : {magick_dir or 'OPTIONAL_MISSING'}")
    print(f"[packager] python_host   : {py_bin}")
    print(f"[packager] node_host     : {node_bin or 'OPTIONAL_MISSING'}")

    if args.check_local and not os.path.isdir(plugin_src):
        print("[packager] ERROR: plugin/ tree missing under repo_root", file=sys.stderr)
        return 2

    if not briskli_bin and not args.allow_missing_bin:
        print("[packager] ERROR: briskli binary missing (pass --allow-missing-bin to override)", file=sys.stderr)
        return 2

    if sys.platform == "win32" and briskli_bin and len(runtime_dlls) < len(WINDOWS_RUNTIME_DLLS) and not args.allow_missing_bin:
        missing_dlls = [d for d in WINDOWS_RUNTIME_DLLS if not any(os.path.basename(p).lower() == d.lower() for p in runtime_dlls)]
        print(f"[packager] ERROR: missing Windows runtime DLLs: {', '.join(missing_dlls)}", file=sys.stderr)
        return 2

    if args.dry_run:
        print("[packager] DRY_RUN_OK=1")
        return 0

    out_dir = os.path.abspath(args.output)
    out_bin_dir = os.path.join(out_dir, "bin")
    os.makedirs(out_bin_dir, exist_ok=True)
    if briskli_bin:
        dst_bin = os.path.join(out_bin_dir, os.path.basename(briskli_bin))
        shutil.copy2(briskli_bin, dst_bin)
        if sys.platform != "win32":
            os.chmod(dst_bin, 0o755)
    for dll_path in runtime_dlls:
        shutil.copy2(dll_path, os.path.join(out_bin_dir, os.path.basename(dll_path)))

    if os.path.isdir(plugin_src):
        out_plugin = os.path.join(out_dir, "plugin")
        copied = copy_clean_tree(plugin_src, out_plugin)
        if ensure_standalone_sidecar_shim(out_plugin):
            print("[packager] emitted standalone sidecar_sdk shim")
        print(f"[packager] copied {copied} plugin file(s)")

    if magick_dir and os.path.isdir(magick_dir):
        rt_mag = os.path.join(out_dir, "runtime", "imagemagick")
        copy_clean_tree(magick_dir, rt_mag)
        posix_magick = os.path.join(rt_mag, "magick")
        if sys.platform != "win32" and os.path.isfile(posix_magick):
            os.chmod(posix_magick, 0o755)

    if args.models_dir and os.path.isdir(args.models_dir):
        copy_clean_tree(args.models_dir, os.path.join(out_dir, "runtime", "models"))

    with open(os.path.join(out_dir, "launch-briskli.bat"), "w", encoding="utf-8", newline="\r\n") as f:
        f.write("@echo off\nsetlocal\n")
        f.write("set BRISKLI_BIN=%~dp0bin\\briskli.exe\n")
        f.write("if exist \"%~dp0runtime\\imagemagick\\magick.exe\" set BRISKLI_MAGICK=%~dp0runtime\\imagemagick\\magick.exe\n")
        f.write("node \"%~dp0plugin\\sidecars\\viewer\\main.mjs\" --standalone-portal %*\n")

    sh_path = os.path.join(out_dir, "launch-briskli.sh")
    with open(sh_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("#!/usr/bin/env sh\nset -eu\n")
        f.write("DIR=\"$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)\"\n")
        f.write("export BRISKLI_BIN=\"$DIR/bin/briskli\"\n")
        f.write("if [ -x \"$DIR/runtime/imagemagick/magick\" ]; then export BRISKLI_MAGICK=\"$DIR/runtime/imagemagick/magick\"; fi\n")
        f.write("exec node \"$DIR/plugin/sidecars/viewer/main.mjs\" --standalone-portal \"$@\"\n")
    if sys.platform != "win32":
        os.chmod(sh_path, 0o755)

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
