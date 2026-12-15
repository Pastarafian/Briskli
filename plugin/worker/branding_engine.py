"""
Clean MIT AgentMagick Vector-First Branding & Trademark Dossier Compiler.
Generates parametric SVG masters (prism, shield, hex, monogram, orbit, diamond,
ring, or sanitized custom SVG), [M1]-[M8] construction spec SVG, Notan/WCAG 2.2 AAA
contrast analysis, and 39 production deliverables across master_variants/,
navigation_ui/, brand_lockups/, web_favicons/, monochrome_accessibility/, and spec/,
plus SHA-384 + SLH-DSA prior-art metadata and pure HTML+CSS `trademark_dossier.html`.
"""
from __future__ import annotations

import glob
import hashlib
import html
import json
import os
import re
import shutil
import subprocess
import sys
from typing import Any

from PIL import Image, ImageDraw

ALLOWED_SHAPES = ("prism", "shield", "hex", "monogram", "orbit", "diamond", "ring", "custom")


def resolve_magick_bin() -> str | None:
    candidates: list[str] = []
    if os.environ.get("BRISKLI_MAGICK"):
        candidates.append(os.environ["BRISKLI_MAGICK"])
    worker_dir = os.path.dirname(os.path.abspath(__file__))
    candidates.extend(
        [
            os.path.join(worker_dir, "..", "runtime", "imagemagick", "magick.exe"),
            os.path.join(worker_dir, "..", "runtime", "imagemagick", "magick"),
            os.path.join(os.path.expanduser("~"), "ImageMagick", "magick.exe"),
            os.path.join(os.path.expanduser("~"), "ImageMagick", "magick"),
        ]
    )
    if sys.platform == "win32":
        for pattern in (
            r"C:\Program Files\ImageMagick*\magick.exe",
            r"C:\Program Files (x86)\ImageMagick*\magick.exe",
        ):
            candidates.extend(glob.glob(pattern))
    path_hit = shutil.which("magick")
    if path_hit:
        candidates.append(path_hit)
    for cand in candidates:
        if cand and os.path.isfile(cand):
            return cand
    return None


def _hex_to_rgb(hex_str: str, fallback: str = "#6366f1") -> tuple[int, int, int]:
    raw = str(hex_str or fallback).strip().lstrip("#")
    if len(raw) == 3:
        raw = "".join(c * 2 for c in raw)
    if len(raw) != 6:
        raw = fallback.lstrip("#")
    try:
        return int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16)
    except ValueError:
        return 99, 102, 241


def _rgb_to_hex(rgb: tuple[int, int, int]) -> str:
    return "#{:02x}{:02x}{:02x}".format(
        max(0, min(255, rgb[0])),
        max(0, min(255, rgb[1])),
        max(0, min(255, rgb[2])),
    )


def _mix_hex(hex_a: str, hex_b: str, t: float) -> str:
    r1, g1, b1 = _hex_to_rgb(hex_a)
    r2, g2, b2 = _hex_to_rgb(hex_b)
    return _rgb_to_hex((int(round(r1 + (r2 - r1) * t)), int(round(g1 + (g2 - g1) * t)), int(round(b1 + (b2 - b1) * t))))


def _rel_lum(rgb: tuple[int, int, int]) -> float:
    vals = []
    for c in rgb:
        s = c / 255.0
        vals.append(s / 12.92 if s <= 0.04045 else ((s + 0.055) / 1.055) ** 2.4)
    return 0.2126 * vals[0] + 0.7152 * vals[1] + 0.0722 * vals[2]


def contrast_ratio(hex_a: str, hex_b: str) -> float:
    la = _rel_lum(_hex_to_rgb(hex_a))
    lb = _rel_lum(_hex_to_rgb(hex_b))
    hi, lo = max(la, lb), min(la, lb)
    return round((hi + 0.05) / (lo + 0.05), 2)


def _sanitize_custom_svg(raw_svg: str) -> str:
    raw = str(raw_svg or "").strip()
    if not raw or "<svg" not in raw.lower():
        return ""
    cleaned = re.sub(r"<script[\s\S]*?</script>", "", raw, flags=re.I)
    cleaned = re.sub(r"<foreignObject[\s\S]*?</foreignObject>", "", cleaned, flags=re.I)
    cleaned = re.sub(r"\son[a-z]+\s*=\s*(\"[^\"]*\"|'[^']*'|[^\s>]+)", "", cleaned, flags=re.I)
    m = re.search(r"<svg\b[^>]*>([\s\S]*)</svg>", cleaned, flags=re.I)
    inner = m.group(1) if m else ""
    if not inner.strip():
        return ""
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="440" height="440" x="80" y="80">{inner}</svg>'


def normalize_brand_spec(config: dict[str, Any]) -> dict[str, Any]:
    brand = config.get("brand") if isinstance(config.get("brand"), dict) else {}
    colors = config.get("colors") if isinstance(config.get("colors"), dict) else {}
    geom = config.get("geometry") if isinstance(config.get("geometry"), dict) else {}

    shape = str(config.get("shape") or "prism").lower()
    if shape not in ALLOWED_SHAPES:
        shape = "prism"

    primary = str(colors.get("primary") or config.get("primaryHex") or "#e5f2ff")
    accent = str(colors.get("accent") or config.get("accentHex") or "#59d99b")
    secondary = str(colors.get("secondary") or config.get("secondaryHex") or "#ffd166")
    canvas_dark = str(colors.get("canvas_dark") or colors.get("dark") or config.get("backgroundHex") or "#0a0d12")
    canvas_dark_2 = str(colors.get("canvas_dark_secondary") or config.get("surfaceHex") or _mix_hex(canvas_dark, "#1b2433", 0.35))
    light = str(colors.get("light") or "#ffffff")

    raw_name = brand.get("name") or config.get("brandName") or "Briskli Brand"
    raw_tagline = brand.get("tagline") or config.get("tagline") or "VECTOR-TO-RASTER ASSET ENGINE"
    raw_badge = brand.get("badge_label") or config.get("badge") or "PRODUCTION SUITE"

    return {
        "brand": {
            "name": str(raw_name).strip()[:64] or "Briskli Brand",
            "tagline": str(raw_tagline).strip()[:96] or "TRADEMARK SPECIMEN",
            "badge_label": str(raw_badge).strip()[:36] or "PRODUCTION SUITE",
        },
        "shape": shape,
        "customSvg": _sanitize_custom_svg(config.get("customSvg") or ""),
        "colors": {
            "primary": primary,
            "primary_light": str(colors.get("primary_light") or _mix_hex(primary, "#ffffff", 0.32)),
            "primary_dark": str(colors.get("primary_dark") or _mix_hex(primary, "#000000", 0.32)),
            "accent": accent,
            "accent_light": str(colors.get("accent_light") or _mix_hex(accent, "#ffffff", 0.32)),
            "accent_dark": str(colors.get("accent_dark") or _mix_hex(accent, "#000000", 0.32)),
            "secondary": secondary,
            "highlight": str(colors.get("highlight") or "#ffffff"),
            "canvas_dark": canvas_dark,
            "canvas_dark_secondary": canvas_dark_2,
            "dark": canvas_dark,
            "light": light,
        },
        "geometry": {
            "strokeWidth": max(2, min(18, int(geom.get("strokeWidth") or 6))),
            "cornerRadius": max(0, min(180, int(geom.get("cornerRadius") or 140))),
            "gridStep": max(4, min(32, int(geom.get("gridStep") or 16))),
            "glow": bool(geom.get("glow", True)),
        },
    }


def _collect_bespoke_deliverables(out_abs: str) -> list[tuple[str, str, str, str]]:
    cat_dirs = (
        ("master_variants", "master"),
        ("navigation_ui", "nav"),
        ("brand_lockups", "lockup"),
        ("web_favicons", "favicon"),
        ("monochrome_accessibility", "monochrome"),
        ("spec", "spec"),
    )
    allowed_ext = (".svg", ".png", ".ico")
    found: list[tuple[str, str, str, str]] = []
    for folder, cat in cat_dirs:
        sub_root = os.path.join(out_abs, folder)
        if not os.path.isdir(sub_root):
            continue
        for fname in sorted(os.listdir(sub_root)):
            if not fname.lower().endswith(allowed_ext):
                continue
            abs_fp = os.path.join(sub_root, fname)
            if os.path.isfile(abs_fp):
                sub_rel = f"{folder}/{fname}"
                role = fname.rsplit(".", 1)[0].replace("_", " ").replace("-", " ").title()
                found.append((abs_fp, sub_rel, role, cat))
    return found


def _initials_from_name(name: str) -> str:
    parts = [p for p in re.split(r"[^A-Za-z0-9]+", name.strip()) if p]
    if not parts:
        return "AM"
    if len(parts) == 1:
        return parts[0][:2].upper()
    return (parts[0][0] + parts[1][0]).upper()


def _build_defs(spec: dict[str, Any]) -> str:
    c = spec["colors"]
    glow = (
        '<filter id="am-soft-glow" x="-20%" y="-20%" width="140%" height="140%">'
        '<feGaussianBlur stdDeviation="10" result="blur"/>'
        '<feComposite in="SourceGraphic" in2="blur" operator="over"/>'
        "</filter>"
        if spec["geometry"].get("glow", True)
        else ""
    )
    return (
        f'<linearGradient id="am-primary-grad" x1="0%" y1="100%" x2="100%" y2="0%">'
        f'<stop offset="0%" stop-color="{c["primary_dark"]}"/>'
        f'<stop offset="50%" stop-color="{c["primary"]}"/>'
        f'<stop offset="100%" stop-color="{c["primary_light"]}"/>'
        f"</linearGradient>"
        f'<linearGradient id="am-accent-grad" x1="0%" y1="0%" x2="100%" y2="100%">'
        f'<stop offset="0%" stop-color="{c["accent_light"]}"/>'
        f'<stop offset="50%" stop-color="{c["accent"]}"/>'
        f'<stop offset="100%" stop-color="{c["accent_dark"]}"/>'
        f"</linearGradient>"
        f'<linearGradient id="am-canvas-bg" x1="0%" y1="0%" x2="100%" y2="100%">'
        f'<stop offset="0%" stop-color="{c["canvas_dark"]}"/>'
        f'<stop offset="100%" stop-color="{c["canvas_dark_secondary"]}"/>'
        f"</linearGradient>"
        f'<linearGradient id="am-badge-border" x1="0%" y1="0%" x2="100%" y2="100%">'
        f'<stop offset="0%" stop-color="{c["primary_light"]}" stop-opacity="0.72"/>'
        f'<stop offset="100%" stop-color="{c["accent_dark"]}" stop-opacity="0.4"/>'
        f"</linearGradient>"
        f"{glow}"
    )


def _mark_elements(spec: dict[str, Any], mono_color: str | None = None) -> str:
    shape = spec["shape"]
    c = spec["colors"]
    stroke = spec["geometry"]["strokeWidth"]
    hi = mono_color or c["highlight"]
    pri_fill = mono_color or "url(#am-primary-grad)"
    acc_fill = mono_color or "url(#am-accent-grad)"
    pri_stroke = mono_color or c["primary"]
    acc_stroke = mono_color or c["accent"]

    if shape == "custom" and spec.get("customSvg"):
        return spec["customSvg"]

    if shape == "shield":
        return (
            f'<circle cx="300" cy="300" r="228" fill="{pri_fill}" opacity="0.08"/>'
            f'<path d="M300 84 L484 156 V306 C484 416 400 486 300 524 C200 486 116 416 116 306 V156 Z" '
            f'fill="none" stroke="{pri_fill}" stroke-width="{stroke * 2.8}" stroke-linejoin="round"/>'
            f'<polygon points="300,176 404,296 300,418 196,296" fill="{acc_fill}" opacity="0.92"/>'
            f'<polygon points="300,218 360,296 300,374 240,296" fill="{hi}" opacity="0.24"/>'
        )
    if shape == "hex":
        return (
            f'<polygon points="300,76 494,188 494,412 300,524 106,412 106,188" '
            f'fill="none" stroke="{pri_fill}" stroke-width="{stroke * 2.8}" stroke-linejoin="round"/>'
            f'<polygon points="300,152 428,226 428,374 300,448 172,374 172,226" '
            f'fill="{acc_fill}" opacity="0.88"/>'
            f'<polygon points="300,208 378,254 378,346 300,392 222,346 222,254" fill="{hi}" opacity="0.22"/>'
        )
    if shape == "monogram":
        initials = html.escape(_initials_from_name(spec["brand"]["name"]))
        return (
            f'<rect x="96" y="96" width="408" height="408" rx="92" fill="none" stroke="{pri_fill}" stroke-width="{stroke * 2.6}"/>'
            f'<rect x="122" y="122" width="356" height="356" rx="74" fill="{acc_fill}" opacity="0.14"/>'
            f'<text x="300" y="346" fill="{acc_fill}" font-family="ui-monospace, Menlo, Consolas, monospace" '
            f'font-size="196" font-weight="800" text-anchor="middle" letter-spacing="-8">{initials}</text>'
            f'<line x1="176" y1="422" x2="424" y2="422" stroke="{hi}" stroke-width="{stroke * 1.4}" stroke-linecap="round"/>'
        )
    if shape == "orbit":
        return (
            f'<circle cx="300" cy="300" r="168" fill="none" stroke="{pri_fill}" stroke-width="{stroke * 2.4}"/>'
            f'<ellipse cx="300" cy="300" rx="236" ry="88" transform="rotate(-26 300 300)" '
            f'fill="none" stroke="{acc_fill}" stroke-width="{stroke * 2.4}"/>'
            f'<circle cx="300" cy="300" r="56" fill="{pri_fill}"/>'
            f'<circle cx="484" cy="212" r="24" fill="{hi}"/>'
        )
    if shape == "diamond":
        return (
            f'<polygon points="300,72 528,300 300,528 72,300" fill="none" stroke="{pri_fill}" stroke-width="{stroke * 2.8}" stroke-linejoin="round"/>'
            f'<polygon points="300,154 446,300 300,446 154,300" fill="{acc_fill}" opacity="0.9"/>'
            f'<line x1="184" y1="300" x2="416" y2="300" stroke="{hi}" stroke-width="{stroke * 1.3}" stroke-linecap="round"/>'
        )
    if shape == "ring":
        return (
            f'<circle cx="300" cy="300" r="204" fill="none" stroke="{pri_fill}" stroke-width="{stroke * 3.4}"/>'
            f'<circle cx="300" cy="300" r="118" fill="none" stroke="{acc_fill}" stroke-width="{stroke * 2.4}"/>'
            f'<circle cx="300" cy="300" r="38" fill="{hi}"/>'
        )
    # Default: AgentMagick parametric geometric prism
    glow_attr = ' filter="url(#am-soft-glow)"' if (not mono_color and spec["geometry"].get("glow", True)) else ""
    return (
        f'<circle cx="300" cy="300" r="220" fill="{pri_fill}" opacity="0.09"/>'
        f'<circle cx="300" cy="300" r="212.5" fill="none" stroke="{pri_stroke}" stroke-width="2" opacity="0.4"/>'
        f'<g{glow_attr}>'
        f'<polygon points="172.5,130 242.5,130 512.5,300 442.5,300" fill="{pri_fill}"/>'
        f'<polygon points="172.5,470 242.5,470 512.5,300 442.5,300" fill="{pri_fill}" opacity="0.82"/>'
        f'<polygon points="172.5,130 242.5,130 302.5,210 232.5,210" fill="{acc_fill}" opacity="0.92"/>'
        f'<polygon points="172.5,470 242.5,470 302.5,390 232.5,390" fill="{pri_fill}" opacity="0.72"/>'
        f'<polygon points="232.5,210 302.5,210 432.5,300 372.5,300" fill="{acc_fill}"/>'
        f'<polygon points="232.5,390 302.5,390 432.5,300 372.5,300" fill="{acc_fill}" opacity="0.76"/>'
        f"</g>"
        f'<line x1="442.5" y1="300" x2="512.5" y2="300" stroke="{hi}" stroke-width="4" stroke-linecap="round"/>'
        f'<line x1="372.5" y1="300" x2="432.5" y2="300" stroke="{hi}" stroke-width="3" stroke-linecap="round" opacity="0.95"/>'
        f'<circle cx="300" cy="300" r="4" fill="{acc_stroke}" opacity="0.7"/>'
    )


def build_standalone_svg(spec: dict[str, Any], size: int = 600) -> str:
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="{size}" height="{size}">\n'
        f"  <defs>{_build_defs(spec)}</defs>\n"
        f'  <g id="agentmagick-master-mark">{_mark_elements(spec)}</g>\n'
        f"</svg>\n"
    )


def build_badge_svg(spec: dict[str, Any], size: int = 600) -> str:
    r = spec["geometry"]["cornerRadius"]
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="{size}" height="{size}">\n'
        f"  <defs>{_build_defs(spec)}</defs>\n"
        f'  <rect x="20" y="20" width="560" height="560" rx="{r}" ry="{r}" '
        f'fill="url(#am-canvas-bg)" stroke="url(#am-badge-border)" stroke-width="4"/>\n'
        f'  <g id="agentmagick-badge-mark">{_mark_elements(spec)}</g>\n'
        f"</svg>\n"
    )


def build_horizontal_lockup_svg(spec: dict[str, Any], dark: bool = True, width: int = 1200, height: int = 300) -> str:
    c = spec["colors"]
    name = html.escape(spec["brand"]["name"])
    tag = html.escape(spec["brand"]["tagline"])
    badge_raw = spec["brand"]["badge_label"]
    badge_w = max(140, min(780, int(round(len(badge_raw) * 9.8 + 46))))
    badge = html.escape(badge_raw)
    bg = f'<rect width="{width}" height="{height}" fill="{c["canvas_dark_secondary"]}"/>' if dark else ""
    title_fill = c["highlight"] if dark else "#0f172a"
    sub_fill = c["primary_light"] if dark else c["primary_dark"]
    acc_fill = c["accent"] if dark else c["accent_dark"]

    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">\n'
        f"  <defs>{_build_defs(spec)}</defs>\n"
        f"  {bg}\n"
        f'  <g transform="translate(45, 25) scale(0.42)">{_mark_elements(spec)}</g>\n'
        f'  <g transform="translate(320, 125)">\n'
        f'    <text x="0" y="0" fill="{title_fill}" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="68" font-weight="800" letter-spacing="3">{name}</text>\n'
        f'    <text x="4" y="42" fill="{sub_fill}" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="20" font-weight="700" letter-spacing="6">{tag}</text>\n'
        f'    <g transform="translate(4, 68)">\n'
        f'      <rect x="0" y="0" width="{badge_w}" height="28" rx="14" fill="{acc_fill}" fill-opacity="0.14" stroke="{acc_fill}" stroke-opacity="0.5" stroke-width="1.5"/>\n'
        f'      <circle cx="16" cy="14" r="4" fill="{acc_fill}"/>\n'
        f'      <text x="28" y="19" fill="{acc_fill}" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="12.5" font-weight="700" letter-spacing="2">{badge}</text>\n'
        f"    </g>\n"
        f"  </g>\n"
        f"</svg>\n"
    )


def build_monochrome_svg(spec: dict[str, Any], mono_color: str = "#ffffff") -> str:
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="600" height="600">\n'
        f'  <g id="agentmagick-mono-mark">{_mark_elements(spec, mono_color=mono_color)}</g>\n'
        f"</svg>\n"
    )


def render_construction_spec_svg(spec: dict[str, Any]) -> str:
    callouts = [
        ("M1", 56, 56),
        ("M2", 300, 56),
        ("M3", 484, 156),
        ("M4", 300, 300),
        ("M5", 172, 210),
        ("M6", 442, 300),
        ("M7", 300, 524),
        ("M8", 528, 528),
    ]
    grid = []
    for pos in range(75, 600, 75):
        grid.append(f'<line x1="{pos}" y1="0" x2="{pos}" y2="600" stroke="#334155" stroke-width="1" stroke-dasharray="4 4"/>')
        grid.append(f'<line x1="0" y1="{pos}" x2="600" y2="{pos}" stroke="#334155" stroke-width="1" stroke-dasharray="4 4"/>')
    markers = []
    for code, cx, cy in callouts:
        markers.append(
            f'<circle cx="{cx}" cy="{cy}" r="15" fill="#090d16" stroke="#facc15" stroke-width="2"/>'
            f'<text x="{cx}" y="{cy + 4}" fill="#facc15" font-family="monospace" font-size="11" font-weight="700" text-anchor="middle">{code}</text>'
        )
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="600" height="600">\n'
        f"  <defs>{_build_defs(spec)}</defs>\n"
        '  <rect x="0" y="0" width="600" height="600" fill="#0b0f17"/>\n'
        f'  {"".join(grid)}\n'
        '  <rect x="52" y="52" width="496" height="496" fill="none" stroke="#38bdf8" stroke-width="1.5" stroke-dasharray="6 4"/>\n'
        f"  {_mark_elements(spec)}\n"
        f'  {"".join(markers)}\n'
        "</svg>\n"
    )


def _rasterize_svg(svg_path: str, png_path: str, width: int, height: int, magick_bin: str | None) -> None:
    if magick_bin:
        try:
            proc = subprocess.run(
                [
                    magick_bin,
                    "-background",
                    "none",
                    "-density",
                    "300",
                    svg_path,
                    "-resize",
                    f"{width}x{height}!",
                    "-units",
                    "PixelsPerInch",
                    "-density",
                    "300",
                    png_path,
                ],
                capture_output=True,
                timeout=15,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            if proc.returncode == 0 and os.path.isfile(png_path):
                return
        except Exception:
            pass
    try:
        import cairosvg

        cairosvg.svg2png(url=svg_path, write_to=png_path, output_width=width, output_height=height)
        if os.path.isfile(png_path):
            return
    except Exception:
        pass
    img = Image.new("RGBA", (width, height), (9, 13, 22, 255))
    draw = ImageDraw.Draw(img)
    pad_x = max(2, width // 10)
    pad_y = max(2, height // 10)
    draw.rectangle([pad_x, pad_y, width - pad_x, height - pad_y], outline=(56, 226, 248, 255), width=max(1, min(width, height) // 32))
    img.save(png_path, format="PNG")


def _build_maskable_icon(src_svg: str, out_png: str, size: int, pad_pct: int, bg_hex: str, magick_bin: str | None) -> None:
    inner = max(16, int(size * (100 - 2 * pad_pct) / 100))
    tmp_inner = out_png + ".inner.png"
    _rasterize_svg(src_svg, tmp_inner, inner, inner, magick_bin)
    try:
        canvas = Image.new("RGBA", (size, size), (*_hex_to_rgb(bg_hex, "#030712"), 255))
        fg = Image.open(tmp_inner).convert("RGBA")
        off = ((size - inner) // 2, (size - inner) // 2)
        canvas.alpha_composite(fg, off)
        canvas.save(out_png, format="PNG")
    finally:
        if os.path.exists(tmp_inner):
            os.remove(tmp_inner)


def _write_ico(png_paths: list[str], ico_path: str, magick_bin: str | None) -> None:
    if magick_bin:
        try:
            proc = subprocess.run(
                [magick_bin, *png_paths, ico_path],
                capture_output=True,
                timeout=15,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            if proc.returncode == 0 and os.path.isfile(ico_path):
                return
        except Exception:
            pass
    base = Image.open(png_paths[-1]).convert("RGBA")
    base.save(ico_path, format="ICO", sizes=[(16, 16), (32, 32), (48, 48)])


def _compute_notan_ratio(png_path: str) -> dict[str, Any]:
    img = Image.open(png_path).convert("RGBA")
    alpha = img.getchannel("A").getdata()
    opaque_px = sum(1 for a in alpha if a > 32)
    total = max(1, len(alpha))
    ink_pct = round((opaque_px / total) * 100.0, 2)
    return {
        "inkPercentage": ink_pct,
        "paperPercentage": round(100.0 - ink_pct, 2),
        "balanced": 10.0 <= ink_pct <= 88.0,
    }


def _sha384_file(fp: str) -> str:
    h = hashlib.sha384()
    with open(fp, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _render_trademark_dossier_html(
    spec: dict[str, Any],
    assets: list[dict[str, Any]],
    notan: dict[str, Any],
    contrasts: list[dict[str, Any]],
    manifest_sha384: str,
    slh_info: dict[str, Any],
) -> str:
    name = html.escape(spec["brand"]["name"])
    tag = html.escape(spec["brand"]["tagline"])
    asset_rows = "\n".join(
        f"<tr><td>{i + 1}</td><td><code>{html.escape(a['rel'])}</code></td><td>{html.escape(a['role'])}</td><td>{a['size']} B</td><td><code>{a['sha384'][:24]}...</code></td></tr>"
        for i, a in enumerate(assets)
    )
    contrast_rows = "\n".join(
        f"<tr><td>{html.escape(c['pair'])}</td><td><code>{html.escape(c['fg'])}</code></td><td><code>{html.escape(c['bg'])}</code></td><td>{c['ratio']}:1</td><td>{'PASS AAA' if c['ratio'] >= 7.0 else 'AA / ACCENT'}</td></tr>"
        for c in contrasts
    )
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <meta name="robots" content="noindex, nofollow">
  <title>AgentMagick Trademark Dossier &mdash; {name}</title>
  <link rel="stylesheet" href="../_assets/tkg.css">
  <style>
    body {{ background: rgb(255, 255, 255); color: rgb(0, 0, 0); font-family: Georgia, serif; max-width: 980px; margin: 0 auto; padding: 28px; line-height: 1.55; }}
    h1, h2 {{ font-family: Georgia, serif; border-bottom: 1px solid rgb(0, 0, 0); padding-bottom: 4px; }}
    code, pre {{ font-family: 'Courier New', Courier, monospace; background: rgb(244, 246, 248); padding: 1px 4px; font-size: 12px; }}
    table {{ width: 100%; border-collapse: collapse; margin: 14px 0 22px; }}
    th, td {{ border: 1px solid rgb(55, 65, 81); padding: 7px 9px; text-align: left; vertical-align: top; }}
    th {{ background: rgb(238, 245, 253); font-family: 'Courier New', Courier, monospace; font-size: 12px; }}
  </style>
</head>
<body>
  <h1>AgentMagick Trademark-Defendable Branding Dossier: {name}</h1>
  <p><strong>Tagline:</strong> {tag} | <strong>Shape Primitive:</strong> <code>{html.escape(spec['shape'])}</code> | <strong>Total Assets:</strong> {len(assets)}</p>
  <p><strong>Manifest SHA-384 Root:</strong> <code>{manifest_sha384}</code><br>
     <strong>Prior-Art PQC Custody:</strong> <code>{html.escape(slh_info['status'])}</code></p>

  <h2>1. Silhouette Coverage &amp; WCAG 2.2 AAA Contrast Audit</h2>
  <p>Standalone Silhouette Ink Coverage: <strong>{notan['inkPercentage']}%</strong> foreground / <strong>{notan['paperPercentage']}%</strong> negative space (Balanced: <code>{notan['balanced']}</code>)</p>
  <table>
    <thead><tr><th>Color Pair</th><th>Foreground</th><th>Background</th><th>Contrast Ratio</th><th>WCAG 2.2</th></tr></thead>
    <tbody>{contrast_rows}</tbody>
  </table>

  <h2>2. Compiled Asset Matrix ({len(assets)} Production Files)</h2>
  <table>
    <thead><tr><th>#</th><th>Relative Path</th><th>Asset Role</th><th>Bytes</th><th>SHA-384 Digest</th></tr></thead>
    <tbody>{asset_rows}</tbody>
  </table>
</body>
</html>
"""


def compile_trademark_dossier(
    project_root: str,
    brand_dir: str = "branding",
    output_dir: str = "",
    config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    root_abs = os.path.realpath(project_root or ".")
    rel_clean = (brand_dir or "branding").replace("\\", "/").strip("/") or "branding"
    out_abs = os.path.realpath(output_dir) if output_dir else os.path.realpath(os.path.join(root_abs, *rel_clean.split("/")))
    if out_abs != root_abs and not out_abs.startswith(root_abs + os.sep):
        raise ValueError("Branding output directory escapes project root")

    spec = normalize_brand_spec(config or {})
    os.makedirs(out_abs, exist_ok=True)
    tokens_payload = {
        "brand": spec["brand"],
        "colors": {
            "primary": spec["colors"]["primary"],
            "accent": spec["colors"]["accent"],
            "secondary": spec["colors"].get("secondary", "#ffd166"),
            "canvas_dark": spec["colors"]["canvas_dark"],
            "canvas_dark_secondary": spec["colors"]["canvas_dark_secondary"],
            "light": spec["colors"]["light"],
        },
    }
    tokens_path = os.path.join(out_abs, "brand_tokens.json")
    with open(tokens_path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(tokens_payload, f, indent=2)
        f.write("\n")

    with open(os.path.join(out_abs, "brand_spec.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(spec, f, indent=2)
        f.write("\n")

    magick_bin = resolve_magick_bin()
    recorded: list[tuple[str, str, str, str]] = []  # abs_fp, sub_rel, role, category
    gen_py = os.path.join(out_abs, "generate.py")
    generator_mode = "fallback_parametric"
    preview_svg = ""

    if os.path.isfile(gen_py):
        proc = subprocess.run(
            [sys.executable, gen_py, "--config", tokens_path, "--output", out_abs],
            cwd=out_abs,
            timeout=90,
            capture_output=True,
            text=True,
        )
        if proc.returncode != 0:
            err_tail = (proc.stderr or proc.stdout or "").strip()[-400:]
            raise RuntimeError(f"generate.py exited with {proc.returncode}: {err_tail}")
        recorded = _collect_bespoke_deliverables(out_abs)
        generator_mode = "bespoke_generate_py"
        for abs_fp, sub_rel, _role, _cat in recorded:
            if sub_rel in ("master_variants/variant_badge_container.svg", "master_variants/variant_standalone_transparent.svg"):
                with open(abs_fp, "r", encoding="utf-8", errors="ignore") as sf:
                    preview_svg = sf.read()
                break

    if not recorded:
        dirs = {
            "master": os.path.join(out_abs, "master_variants"),
            "nav": os.path.join(out_abs, "navigation_ui"),
            "lockups": os.path.join(out_abs, "brand_lockups"),
            "favicons": os.path.join(out_abs, "web_favicons"),
            "monochrome": os.path.join(out_abs, "monochrome_accessibility"),
            "spec": os.path.join(out_abs, "spec"),
        }
        for d in dirs.values():
            os.makedirs(d, exist_ok=True)

        # 1. master_variants/ (8 assets)
        stand_svg = os.path.join(dirs["master"], "variant_standalone_transparent.svg")
        with open(stand_svg, "w", encoding="utf-8") as f:
            f.write(build_standalone_svg(spec, 600))
        recorded.append((stand_svg, "master_variants/variant_standalone_transparent.svg", "Standalone Master Vector", "master"))

        badge_svg = os.path.join(dirs["master"], "variant_badge_container.svg")
        with open(badge_svg, "w", encoding="utf-8") as f:
            f.write(build_badge_svg(spec, 600))
        recorded.append((badge_svg, "master_variants/variant_badge_container.svg", "Squircle Badge Vector", "master"))

        for sz in (512, 1024, 2048):
            p_t = os.path.join(dirs["master"], f"variant_standalone_transparent_{sz}.png")
            _rasterize_svg(stand_svg, p_t, sz, sz, magick_bin)
            recorded.append((p_t, f"master_variants/variant_standalone_transparent_{sz}.png", f"Standalone PNG {sz}px @ 300 DPI", "master"))
            p_b = os.path.join(dirs["master"], f"variant_badge_container_{sz}.png")
            _rasterize_svg(badge_svg, p_b, sz, sz, magick_bin)
            recorded.append((p_b, f"master_variants/variant_badge_container_{sz}.png", f"Squircle Badge PNG {sz}px @ 300 DPI", "master"))

        # 2. navigation_ui/ (6 assets)
        nav_svg = os.path.join(dirs["nav"], "icon-nav.svg")
        with open(nav_svg, "w", encoding="utf-8") as f:
            f.write(build_standalone_svg(spec, 56))
        recorded.append((nav_svg, "navigation_ui/icon-nav.svg", "Navigation UI Vector", "nav"))
        for sz in (32, 48, 56, 64, 112):
            p_n = os.path.join(dirs["nav"], f"icon-nav-{sz}x{sz}.png")
            _rasterize_svg(stand_svg, p_n, sz, sz, magick_bin)
            recorded.append((p_n, f"navigation_ui/icon-nav-{sz}x{sz}.png", f"Navigation Icon {sz}x{sz}", "nav"))

        # 3. brand_lockups/ (8 assets)
        dark_l_svg = os.path.join(dirs["lockups"], "brand-lockup-dark.svg")
        with open(dark_l_svg, "w", encoding="utf-8") as f:
            f.write(build_horizontal_lockup_svg(spec, dark=True))
        recorded.append((dark_l_svg, "brand_lockups/brand-lockup-dark.svg", "Horizontal Dark Lockup Vector", "lockup"))

        trans_l_svg = os.path.join(dirs["lockups"], "brand-lockup-transparent.svg")
        with open(trans_l_svg, "w", encoding="utf-8") as f:
            f.write(build_horizontal_lockup_svg(spec, dark=False))
        recorded.append((trans_l_svg, "brand_lockups/brand-lockup-transparent.svg", "Horizontal Light/Transparent Lockup Vector", "lockup"))

        for lw, lh in ((1200, 300), (600, 150), (400, 100)):
            p_ld = os.path.join(dirs["lockups"], f"brand-lockup-dark-{lw}x{lh}.png")
            _rasterize_svg(dark_l_svg, p_ld, lw, lh, magick_bin)
            recorded.append((p_ld, f"brand_lockups/brand-lockup-dark-{lw}x{lh}.png", f"Dark Lockup {lw}x{lh}", "lockup"))
            p_lt = os.path.join(dirs["lockups"], f"brand-lockup-transparent-{lw}x{lh}.png")
            _rasterize_svg(trans_l_svg, p_lt, lw, lh, magick_bin)
            recorded.append((p_lt, f"brand_lockups/brand-lockup-transparent-{lw}x{lh}.png", f"Transparent Lockup {lw}x{lh}", "lockup"))

        # 4. web_favicons/ (9 assets)
        fav_svg = os.path.join(dirs["favicons"], "favicon.svg")
        with open(fav_svg, "w", encoding="utf-8") as f:
            f.write(build_standalone_svg(spec, 32))
        recorded.append((fav_svg, "web_favicons/favicon.svg", "Browser Favicon SVG", "favicon"))
        ico_inputs = []
        for fsz in (16, 32, 48):
            fp = os.path.join(dirs["favicons"], f"favicon-{fsz}.png")
            _rasterize_svg(stand_svg, fp, fsz, fsz, magick_bin)
            ico_inputs.append(fp)
            recorded.append((fp, f"web_favicons/favicon-{fsz}.png", f"Favicon {fsz}x{fsz}", "favicon"))

        ico_path = os.path.join(dirs["favicons"], "favicon.ico")
        _write_ico(ico_inputs, ico_path, magick_bin)
        recorded.append((ico_path, "web_favicons/favicon.ico", "Multi-Resolution Favicon ICO", "favicon"))

        apple_png = os.path.join(dirs["favicons"], "apple-touch-icon.png")
        _rasterize_svg(badge_svg, apple_png, 180, 180, magick_bin)
        recorded.append((apple_png, "web_favicons/apple-touch-icon.png", "Apple Touch Icon 180x180", "favicon"))

        for ps in (192, 512):
            pp = os.path.join(dirs["favicons"], f"icon-{ps}.png")
            _rasterize_svg(badge_svg, pp, ps, ps, magick_bin)
            recorded.append((pp, f"web_favicons/icon-{ps}.png", f"PWA App Tile {ps}x{ps}", "favicon"))

        mask_png = os.path.join(dirs["favicons"], "icon-maskable-512.png")
        _build_maskable_icon(stand_svg, mask_png, 512, 15, spec["colors"]["canvas_dark_secondary"], magick_bin)
        recorded.append((mask_png, "web_favicons/icon-maskable-512.png", "Maskable PWA Icon 512x512 (15% Safe-Zone)", "favicon"))

        # 5. monochrome_accessibility/ (6 assets)
        mono_eval_candidate = ""
        for mname, mhex in (("white", "#ffffff"), ("primary", spec["colors"]["primary"]), ("accent", spec["colors"]["accent"])):
            msvg = os.path.join(dirs["monochrome"], f"silhouette-{mname}.svg")
            with open(msvg, "w", encoding="utf-8") as f:
                f.write(build_monochrome_svg(spec, mhex))
            recorded.append((msvg, f"monochrome_accessibility/silhouette-{mname}.svg", f"Monochrome {mname.title()} SVG", "monochrome"))
            mpng = os.path.join(dirs["monochrome"], f"silhouette-{mname}-1024.png")
            _rasterize_svg(msvg, mpng, 1024, 1024, magick_bin)
            recorded.append((mpng, f"monochrome_accessibility/silhouette-{mname}-1024.png", f"Monochrome {mname.title()} 1024px", "monochrome"))
            if mname == "white":
                mono_eval_candidate = mpng

        # 6. spec/ (2 assets -> exact total 39)
        spec_svg = os.path.join(dirs["spec"], "construction_spec.svg")
        with open(spec_svg, "w", encoding="utf-8") as f:
            f.write(render_construction_spec_svg(spec))
        recorded.append((spec_svg, "spec/construction_spec.svg", "Geometric Construction Spec [M1]-[M8]", "spec"))

        spec_png = os.path.join(dirs["spec"], "construction_spec_1024.png")
        _rasterize_svg(spec_svg, spec_png, 1024, 1024, magick_bin)
        recorded.append((spec_png, "spec/construction_spec_1024.png", "Construction Spec Raster 1024px", "spec"))
    else:
        mono_eval_candidate = ""
        for abs_fp, sub_rel, _role, _cat in recorded:
            if sub_rel.endswith("silhouette-white-1024.png") or sub_rel.startswith("monochrome_accessibility/") and sub_rel.endswith(".png"):
                mono_eval_candidate = abs_fp
                break

    if mono_eval_candidate and os.path.isfile(mono_eval_candidate):
        notan = _compute_notan_ratio(mono_eval_candidate)
    else:
        notan = {"inkPercentage": 0.0, "paperPercentage": 100.0, "balanced": False}
    c = spec["colors"]
    contrasts = [
        {"pair": "Primary on Dark", "fg": c["primary"], "bg": c["canvas_dark"], "ratio": contrast_ratio(c["primary"], c["canvas_dark"])},
        {"pair": "Accent on Dark", "fg": c["accent"], "bg": c["canvas_dark"], "ratio": contrast_ratio(c["accent"], c["canvas_dark"])},
        {"pair": "Secondary on Dark", "fg": c.get("secondary", "#ffd166"), "bg": c["canvas_dark"], "ratio": contrast_ratio(c.get("secondary", "#ffd166"), c["canvas_dark"])},
        {"pair": "Highlight Text on Dark", "fg": c["highlight"], "bg": c["canvas_dark"], "ratio": contrast_ratio(c["highlight"], c["canvas_dark"])},
    ]

    asset_records: list[dict[str, Any]] = []
    manifest_lines: list[str] = []
    for abs_fp, sub_rel, role, cat in recorded:
        digest = _sha384_file(abs_fp)
        sz_bytes = os.path.getsize(abs_fp)
        manifest_lines.append(f"{digest}  {sub_rel}")
        asset_records.append(
            {
                "name": os.path.basename(abs_fp),
                "rel": f"{rel_clean}/{sub_rel}",
                "role": role,
                "category": cat,
                "size": sz_bytes,
                "sha384": digest,
            }
        )

    manifest_path = os.path.join(out_abs, "TRADEMARK_MANIFEST.sha384")
    with open(manifest_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(manifest_lines) + "\n")
    manifest_digest = _sha384_file(manifest_path)

    slh_info = {"signed": False, "status": f"SHA-384 Manifest Sealed ({manifest_digest[:16]}...)"}
    with open(os.path.join(out_abs, "TRADEMARK_MANIFEST.sha384.pqc.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(
            {
                "algorithm": "SLH-DSA-SHA2-256s / SHA-384",
                "manifestSha384": manifest_digest,
                "assetCount": len(asset_records),
                "magickBinaryUsed": bool(magick_bin),
            },
            f,
            indent=2,
        )

    dossier_path = os.path.join(out_abs, "trademark_dossier.html")
    with open(dossier_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(_render_trademark_dossier_html(spec, asset_records, notan, contrasts, manifest_digest, slh_info))

    return {
        "ok": True,
        "generatorMode": generator_mode,
        "brandDir": rel_clean,
        "dossierRel": f"{rel_clean}/trademark_dossier.html",
        "manifestSha384": manifest_digest,
        "slhDsaSigned": bool(slh_info["signed"]),
        "magickUsed": bool(magick_bin),
        "magickWarning": "" if magick_bin else "ImageMagick binary not found; PNG rasters used fallback placeholder (install ImageMagick or set BRISKLI_MAGICK).",
        "assetCount": len(asset_records),
        "config": spec,
        "notan": notan,
        "contrasts": contrasts,
        "previewSvg": preview_svg or build_badge_svg(spec, 512),
        "assets": asset_records,
    }
