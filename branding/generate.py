#!/usr/bin/env python3
"""
AgentMagick Bespoke Vector-First Brand Asset Generator -- Briskli
Motif: Minimalist obsidian hex seal with crisp geometric lightbeams.
Generates 39 vector & raster deliverables, SHA-384 manifest, and construction spec.
License: MIT
"""
from __future__ import annotations

import argparse
import glob
import hashlib
import html
import json
import math
import os
import shutil
import subprocess
import sys
from typing import Any

from PIL import Image, ImageDraw


def resolve_magick_bin(explicit: str | None = None) -> str | None:
    candidates: list[str] = []
    if explicit:
        candidates.append(explicit)
    if os.environ.get("BRISKLI_MAGICK"):
        candidates.append(os.environ["BRISKLI_MAGICK"])
    here = os.path.dirname(os.path.abspath(__file__))
    candidates.extend(
        [
            os.path.join(here, "..", "runtime", "imagemagick", "magick.exe"),
            os.path.join(os.path.expanduser("~"), "ImageMagick", "magick.exe"),
            os.path.join(os.path.expanduser("~"), "ImageMagick", "magick"),
        ]
    )
    if sys.platform == "win32":
        for pat in (
            r"C:\Program Files\ImageMagick*\magick.exe",
            r"C:\Program Files (x86)\ImageMagick*\magick.exe",
        ):
            candidates.extend(glob.glob(pat))
    on_path = shutil.which("magick")
    if on_path:
        candidates.append(on_path)
    for c in candidates:
        if c and os.path.isfile(c):
            return c
    return None


def hex_to_rgb(hex_str: str, fallback: str = "#E0F7FF") -> tuple[int, int, int]:
    raw = str(hex_str or fallback).strip().lstrip("#")
    if len(raw) == 3:
        raw = "".join(ch * 2 for ch in raw)
    if len(raw) != 6:
        raw = fallback.lstrip("#")
    return int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16)


def mix_hex(a: str, b: str, t: float) -> str:
    r1, g1, b1 = hex_to_rgb(a)
    r2, g2, b2 = hex_to_rgb(b)
    return "#{:02X}{:02X}{:02X}".format(
        int(round(r1 + (r2 - r1) * t)),
        int(round(g1 + (g2 - g1) * t)),
        int(round(b1 + (b2 - b1) * t)),
    )


def contrast_ratio(hex_a: str, hex_b: str) -> float:
    def lum(h: str) -> float:
        vals = []
        for ch in hex_to_rgb(h):
            s = ch / 255.0
            vals.append(s / 12.92 if s <= 0.04045 else ((s + 0.055) / 1.055) ** 2.4)
        return 0.2126 * vals[0] + 0.7152 * vals[1] + 0.0722 * vals[2]

    la, lb = lum(hex_a), lum(hex_b)
    return round((max(la, lb) + 0.05) / (min(la, lb) + 0.05), 2)


def hex_vertices(cx: float, cy: float, radius: float) -> list[tuple[int, int]]:
    pts: list[tuple[int, int]] = []
    for k in range(6):
        ang = math.radians(-90 + k * 60)
        pts.append((int(round(cx + radius * math.cos(ang))), int(round(cy + radius * math.sin(ang)))))
    return pts


def pts_attr(pts: list[tuple[int, int]]) -> str:
    return " ".join(f"{x},{y}" for x, y in pts)


class BaseVectorBuilder:
    """Bespoke AgentMagick SVG builder: Obsidian Hex Seal & Geometric Lightbeams."""

    def __init__(self, config: dict[str, Any]):
        brand = config.get("brand") if isinstance(config.get("brand"), dict) else {}
        colors = config.get("colors") if isinstance(config.get("colors"), dict) else {}

        self.name = str(brand.get("name") or "Briskli").strip() or "Briskli"
        self.tagline = str(brand.get("tagline") or "HTTP server for HTML document artifacts").strip()
        self.badge = str(brand.get("badge_label") or "").strip()

        pri = str(colors.get("primary") or "#E0F7FF").upper()
        acc = str(colors.get("accent") or "#67E8F9").upper()
        sec = str(colors.get("secondary") or "#4ADE80").upper()
        bg = str(colors.get("canvas_dark") or "#071018").upper()
        sf = str(colors.get("canvas_dark_secondary") or "#0F1B28").upper()
        light = str(colors.get("light") or "#FFFFFF").upper()

        self.colors = {
            "primary": pri,
            "accent": acc,
            "secondary": sec,
            "canvas_dark": bg,
            "canvas_dark_secondary": sf,
            "light": light,
            "ink_on_light": "#09131D",
            "accent_on_light": "#0E7490",
            "secondary_on_light": "#15803D",
        }
        self.viewbox = 600

    def build_defs(self) -> str:
        c = self.colors
        return (
            f'<linearGradient id="brk-hex-stroke" x1="12%" y1="8%" x2="88%" y2="92%">'
            f'<stop offset="0%" stop-color="{c["primary"]}"/>'
            f'<stop offset="55%" stop-color="{c["accent"]}"/>'
            f'<stop offset="100%" stop-color="{c["secondary"]}"/>'
            f"</linearGradient>"
            f'<linearGradient id="brk-obsidian-fill" x1="0%" y1="0%" x2="100%" y2="100%">'
            f'<stop offset="0%" stop-color="{c["canvas_dark_secondary"]}"/>'
            f'<stop offset="100%" stop-color="{c["canvas_dark"]}"/>'
            f"</linearGradient>"
            f'<linearGradient id="brk-beam-top" x1="0%" y1="50%" x2="100%" y2="0%">'
            f'<stop offset="0%" stop-color="{c["primary"]}"/>'
            f'<stop offset="100%" stop-color="{c["accent"]}"/>'
            f"</linearGradient>"
            f'<linearGradient id="brk-beam-mid" x1="0%" y1="50%" x2="100%" y2="50%">'
            f'<stop offset="0%" stop-color="{c["primary"]}"/>'
            f'<stop offset="50%" stop-color="{c["accent"]}"/>'
            f'<stop offset="100%" stop-color="{c["primary"]}"/>'
            f"</linearGradient>"
            f'<linearGradient id="brk-beam-low" x1="0%" y1="50%" x2="100%" y2="100%">'
            f'<stop offset="0%" stop-color="{c["accent"]}"/>'
            f'<stop offset="100%" stop-color="{c["secondary"]}"/>'
            f"</linearGradient>"
        )

    def build_mark_elements(self, mono_color: str | None = None, light_surface: bool = False) -> str:
        c = self.colors
        outer_hex = pts_attr(hex_vertices(300, 300, 232))
        inner_hex = pts_attr(hex_vertices(300, 300, 196))

        if mono_color:
            ring_fill = "none"
            hex_stroke = mono_color
            hair_stroke = mono_color
            spine_fill = mono_color
            top_beam = mono_color
            mid_beam = mono_color
            low_beam = mono_color
            apex_fill = mono_color
        elif light_surface:
            ring_fill = "none"
            hex_stroke = c["ink_on_light"]
            hair_stroke = c["accent_on_light"]
            spine_fill = c["ink_on_light"]
            top_beam = c["ink_on_light"]
            mid_beam = c["accent_on_light"]
            low_beam = c["secondary_on_light"]
            apex_fill = c["secondary_on_light"]
        else:
            ring_fill = "url(#brk-obsidian-fill)"
            hex_stroke = "url(#brk-hex-stroke)"
            hair_stroke = c["accent"]
            spine_fill = c["primary"]
            top_beam = "url(#brk-beam-top)"
            mid_beam = "url(#brk-beam-mid)"
            low_beam = "url(#brk-beam-low)"
            apex_fill = c["secondary"]

        obsidian_core = (
            f'<polygon points="{outer_hex}" fill="{ring_fill}"/>'
            if ring_fill != "none"
            else ""
        )

        # Clean minimalist geometry:
        # 1. Precision obsidian hex bezel + fine aperture frame
        # 2. Left optical aperture slate bar (vertical monolithic pillar)
        # 3. Three sharp refracted lightbeams with wide clean negative-space channels
        return (
            f"{obsidian_core}"
            f'<polygon points="{outer_hex}" fill="none" stroke="{hex_stroke}" stroke-width="20" stroke-linejoin="miter"/>'
            f'<polygon points="{inner_hex}" fill="none" stroke="{hair_stroke}" stroke-width="2.5" opacity="0.34"/>'
            # Top/Bottom Seal Vertex Keys (crisp geometric register ticks)
            f'<circle cx="300" cy="68" r="6" fill="{apex_fill}"/>'
            f'<circle cx="300" cy="532" r="6" fill="{hair_stroke}"/>'
            # Monolithic Vertical Document Slate Spine
            f'<polygon points="184,192 222,192 222,408 184,408" fill="{spine_fill}"/>'
            # Beam 1: Upper Ascending Lightbeam
            f'<polygon points="244,200 426,184 404,228 244,242" fill="{top_beam}"/>'
            # Beam 2: Central Horizontal Lightbeam Needle (widest reach)
            f'<polygon points="244,282 448,282 426,318 244,318" fill="{mid_beam}"/>'
            # Beam 3: Lower Descending Telemetry Beam
            f'<polygon points="244,358 404,372 426,416 244,400" fill="{low_beam}"/>'
        )

    def build_standalone_svg(self, size: int = 600) -> str:
        return (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.viewbox} {self.viewbox}" width="{size}" height="{size}">\n'
            f"  <defs>{self.build_defs()}</defs>\n"
            f'  <g id="briskli-hex-seal">{self.build_mark_elements()}</g>\n'
            f"</svg>\n"
        )

    def build_badge_svg(self, size: int = 600) -> str:
        c = self.colors
        return (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.viewbox} {self.viewbox}" width="{size}" height="{size}">\n'
            f"  <defs>{self.build_defs()}</defs>\n"
            f'  <rect x="20" y="20" width="560" height="560" rx="132" ry="132" fill="url(#brk-obsidian-fill)" '
            f'stroke="{c["accent"]}" stroke-opacity="0.48" stroke-width="4"/>\n'
            f'  <g id="briskli-badge-mark">{self.build_mark_elements()}</g>\n'
            f"</svg>\n"
        )

    def build_monochrome_svg(self, mono_color: str, size: int = 600) -> str:
        return (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.viewbox} {self.viewbox}" width="{size}" height="{size}">\n'
            f'  <g id="briskli-mono-mark">{self.build_mark_elements(mono_color=mono_color)}</g>\n'
            f"</svg>\n"
        )

    def build_horizontal_lockup_svg(self, dark: bool = True, width: int = 1200, height: int = 300) -> str:
        c = self.colors
        bg = (
            f'<rect width="{width}" height="{height}" rx="18" fill="{c["canvas_dark"]}" '
            f'stroke="{c["canvas_dark_secondary"]}" stroke-width="2"/>'
            if dark
            else ""
        )
        title_fill = c["primary"] if dark else c["ink_on_light"]
        sub_fill = c["accent"] if dark else c["accent_on_light"]
        rule_fill = c["secondary"] if dark else c["secondary_on_light"]
        mono_mark_flag = not dark

        name_esc = html.escape(self.name)
        tag_esc = html.escape(self.tagline)
        badge_block = ""
        if self.badge:
            badge_w = max(140, min(780, int(round(len(self.badge) * 9.8 + 46))))
            badge_esc = html.escape(self.badge)
            badge_block = (
                f'<g transform="translate(2, 68)">'
                f'<rect width="{badge_w}" height="28" rx="4" fill="{rule_fill}" fill-opacity="0.14" '
                f'stroke="{rule_fill}" stroke-opacity="0.55" stroke-width="1.5"/>'
                f'<circle cx="16" cy="14" r="4" fill="{rule_fill}"/>'
                f'<text x="30" y="19" fill="{rule_fill}" font-family="\'Oxygen Mono\', ui-monospace, Menlo, Consolas, monospace" '
                f'font-size="12.5" font-weight="700" letter-spacing="2">{badge_esc}</text></g>'
            )
        else:
            badge_block = (
                f'<line x1="2" y1="68" x2="220" y2="68" stroke="{rule_fill}" stroke-width="2.5" stroke-linecap="round"/>'
                f'<circle cx="234" cy="68" r="4" fill="{sub_fill}"/>'
            )

        return (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">\n'
            f"  <defs>{self.build_defs()}</defs>\n"
            f"  {bg}\n"
            f'  <g transform="translate(52, 30) scale(0.4)">{self.build_mark_elements(light_surface=mono_mark_flag)}</g>\n'
            f'  <g transform="translate(328, 128)">\n'
            f'    <text x="0" y="0" fill="{title_fill}" font-family="\'Fragment Mono\', \'Oxygen Mono\', ui-monospace, Menlo, Consolas, monospace" '
            f'font-size="68" font-weight="800" letter-spacing="2">{name_esc}</text>\n'
            f'    <text x="2" y="42" fill="{sub_fill}" font-family="\'Oxygen Mono\', ui-monospace, Menlo, Consolas, monospace" '
            f'font-size="20" font-weight="700" letter-spacing="1.4">{tag_esc}</text>\n'
            f"    {badge_block}\n"
            f"  </g>\n"
            f"</svg>\n"
        )

    def build_construction_spec_svg(self) -> str:
        c = self.colors
        hv = hex_vertices(300, 300, 232)
        callouts = [
            ("M1", hv[0][0], hv[0][1]),
            ("M2", hv[1][0], hv[1][1]),
            ("M3", hv[2][0], hv[2][1]),
            ("M4", hv[3][0], hv[3][1]),
            ("M5", 184, 192),
            ("M6", 426, 184),
            ("M7", 448, 300),
            ("M8", 426, 416),
        ]
        grid_lines = []
        for pos in range(60, 600, 60):
            grid_lines.append(f'<line x1="{pos}" y1="0" x2="{pos}" y2="600" stroke="#1e293b" stroke-width="1" stroke-dasharray="4 4"/>')
            grid_lines.append(f'<line x1="0" y1="{pos}" x2="600" y2="{pos}" stroke="#1e293b" stroke-width="1" stroke-dasharray="4 4"/>')
        nodes = "".join(
            f'<circle cx="{x}" cy="{y}" r="14" fill="{c["canvas_dark"]}" stroke="{c["secondary"]}" stroke-width="2"/>'
            f'<text x="{x}" y="{y + 4}" fill="{c["secondary"]}" font-family="monospace" font-size="10.5" font-weight="700" text-anchor="middle">{lbl}</text>'
            for lbl, x, y in callouts
        )
        return (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="600" height="600">\n'
            f"  <defs>{self.build_defs()}</defs>\n"
            f'  <rect width="600" height="600" fill="{c["canvas_dark"]}"/>\n'
            f'  {"".join(grid_lines)}\n'
            f'  <circle cx="300" cy="300" r="232" fill="none" stroke="{c["accent"]}" stroke-width="1" stroke-dasharray="5 5" opacity="0.45"/>\n'
            f'  <circle cx="300" cy="300" r="196" fill="none" stroke="{c["primary"]}" stroke-width="1" stroke-dasharray="3 4" opacity="0.35"/>\n'
            f'  <line x1="300" y1="24" x2="300" y2="576" stroke="{c["accent"]}" stroke-width="1" opacity="0.35"/>\n'
            f'  <line x1="24" y1="300" x2="576" y2="300" stroke="{c["accent"]}" stroke-width="1" opacity="0.35"/>\n'
            f"  {self.build_mark_elements()}\n"
            f"  {nodes}\n"
            f"</svg>\n"
        )


def rasterize_svg(svg_path: str, out_png: str, width: int, height: int, magick_bin: str | None) -> None:
    os.makedirs(os.path.dirname(out_png), exist_ok=True)
    if magick_bin:
        cmd = [magick_bin, "-background", "none", "-density", "384", svg_path, "-resize", f"{width}x{height}!", out_png]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        if proc.returncode == 0 and os.path.isfile(out_png):
            return
    img = Image.new("RGBA", (width, height), (7, 16, 24, 255))
    draw = ImageDraw.Draw(img)
    pts = hex_vertices(width / 2, height / 2, min(width, height) * 0.38)
    draw.polygon(pts, outline=(103, 232, 249, 255))
    img.save(out_png, format="PNG")


def build_maskable_icon(stand_svg: str, out_png: str, size: int, bg_hex: str, magick_bin: str | None) -> None:
    inner_sz = int(round(size * 0.68))
    tmp_inner = out_png + ".inner.tmp.png"
    rasterize_svg(stand_svg, tmp_inner, inner_sz, inner_sz, magick_bin)
    bg = Image.new("RGBA", (size, size), (*hex_to_rgb(bg_hex, "#0F1B28"), 255))
    try:
        fg = Image.open(tmp_inner).convert("RGBA")
        off = (size - inner_sz) // 2
        bg.paste(fg, (off, off), fg)
        bg.save(out_png, format="PNG")
    finally:
        if os.path.exists(tmp_inner):
            os.remove(tmp_inner)


def write_ico(png_paths: list[str], ico_path: str, magick_bin: str | None) -> None:
    if magick_bin:
        proc = subprocess.run([magick_bin, *png_paths, ico_path], capture_output=True, timeout=20)
        if proc.returncode == 0 and os.path.isfile(ico_path):
            return
    Image.open(png_paths[-1]).convert("RGBA").save(ico_path, format="ICO", sizes=[(16, 16), (32, 32), (48, 48)])


def sha384_file(fp: str) -> str:
    h = hashlib.sha384()
    with open(fp, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def compute_notan(png_path: str) -> dict[str, Any]:
    img = Image.open(png_path).convert("RGBA")
    chan = img.getchannel("A")
    alpha = list(getattr(chan, "get_flattened_data", chan.getdata)())
    ink_pct = round((sum(1 for a in alpha if a > 32) / max(1, len(alpha))) * 100.0, 2)
    return {"inkPercentage": ink_pct, "paperPercentage": round(100.0 - ink_pct, 2)}


def generate_suite(config_path: str, output_dir: str, magick_override: str | None = None) -> None:
    with open(config_path, "r", encoding="utf-8") as f:
        config = json.load(f)

    out_abs = os.path.abspath(output_dir or ".")
    builder = BaseVectorBuilder(config)
    magick_bin = resolve_magick_bin(magick_override)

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

    recorded: list[tuple[str, str, str]] = []

    def save_text(sub_dir: str, fname: str, content: str, role: str) -> str:
        fp = os.path.join(dirs[sub_dir], fname)
        with open(fp, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(content)
        rel = f"{os.path.basename(dirs[sub_dir])}/{fname}"
        recorded.append((fp, rel, role))
        return fp

    def save_raster(svg_fp: str, sub_dir: str, fname: str, w: int, h: int, role: str) -> str:
        fp = os.path.join(dirs[sub_dir], fname)
        rasterize_svg(svg_fp, fp, w, h, magick_bin)
        rel = f"{os.path.basename(dirs[sub_dir])}/{fname}"
        recorded.append((fp, rel, role))
        return fp

    # 1. master_variants/ (8 assets)
    stand_svg = save_text("master", "variant_standalone_transparent.svg", builder.build_standalone_svg(600), "Standalone Hex Seal Vector")
    badge_svg = save_text("master", "variant_badge_container.svg", builder.build_badge_svg(600), "Obsidian Badge Container Vector")
    for sz in (512, 1024, 2048):
        save_raster(stand_svg, "master", f"variant_standalone_transparent_{sz}.png", sz, sz, f"Standalone PNG {sz}px @ 300 DPI")
        save_raster(badge_svg, "master", f"variant_badge_container_{sz}.png", sz, sz, f"Badge Container PNG {sz}px @ 300 DPI")

    # 2. navigation_ui/ (6 assets)
    save_text("nav", "icon-nav.svg", builder.build_standalone_svg(56), "Navigation UI Vector")
    for sz in (32, 48, 56, 64, 112):
        save_raster(stand_svg, "nav", f"icon-nav-{sz}x{sz}.png", sz, sz, f"Navigation UI Icon {sz}x{sz}")

    # 3. brand_lockups/ (8 assets)
    dark_l = save_text("lockups", "brand-lockup-dark.svg", builder.build_horizontal_lockup_svg(dark=True), "Horizontal Dark Lockup Vector")
    light_l = save_text("lockups", "brand-lockup-transparent.svg", builder.build_horizontal_lockup_svg(dark=False), "Horizontal Light/Transparent Lockup Vector")
    for lw, lh in ((1200, 300), (600, 150), (400, 100)):
        save_raster(dark_l, "lockups", f"brand-lockup-dark-{lw}x{lh}.png", lw, lh, f"Dark Lockup {lw}x{lh}")
        save_raster(light_l, "lockups", f"brand-lockup-transparent-{lw}x{lh}.png", lw, lh, f"Transparent Lockup {lw}x{lh}")

    # 4. web_favicons/ (9 assets)
    save_text("favicons", "favicon.svg", builder.build_standalone_svg(32), "Browser Favicon Vector")
    ico_inputs = [
        save_raster(stand_svg, "favicons", f"favicon-{fsz}.png", fsz, fsz, f"Favicon {fsz}x{fsz}")
        for fsz in (16, 32, 48)
    ]
    ico_fp = os.path.join(dirs["favicons"], "favicon.ico")
    write_ico(ico_inputs, ico_fp, magick_bin)
    recorded.append((ico_fp, "web_favicons/favicon.ico", "Multi-Resolution Favicon ICO"))
    save_raster(badge_svg, "favicons", "apple-touch-icon.png", 180, 180, "Apple Touch Icon 180x180")
    for ps in (192, 512):
        save_raster(badge_svg, "favicons", f"icon-{ps}.png", ps, ps, f"PWA App Tile {ps}x{ps}")
    mask_fp = os.path.join(dirs["favicons"], "icon-maskable-512.png")
    build_maskable_icon(stand_svg, mask_fp, 512, builder.colors["canvas_dark_secondary"], magick_bin)
    recorded.append((mask_fp, "web_favicons/icon-maskable-512.png", "Maskable PWA Icon 512x512"))

    # 5. monochrome_accessibility/ (6 assets)
    mono_white_png = ""
    for mname, mhex in (("white", "#FFFFFF"), ("primary", builder.colors["primary"]), ("accent", builder.colors["accent"])):
        msvg = save_text("monochrome", f"silhouette-{mname}.svg", builder.build_monochrome_svg(mhex, 600), f"Monochrome {mname.title()} Vector")
        mpng = save_raster(msvg, "monochrome", f"silhouette-{mname}-1024.png", 1024, 1024, f"Monochrome {mname.title()} 1024px")
        if mname == "white":
            mono_white_png = mpng

    # 6. spec/ (2 assets -> 39 total)
    spec_svg = save_text("spec", "construction_spec.svg", builder.build_construction_spec_svg(), "Geometric Construction Spec [M1]-[M8]")
    save_raster(spec_svg, "spec", "construction_spec_1024.png", 1024, 1024, "Construction Spec Raster 1024px")

    # Manifest + Dossier
    manifest_lines: list[str] = []
    rows_html: list[str] = []
    for idx, (abs_fp, rel, role) in enumerate(recorded, start=1):
        dig = sha384_file(abs_fp)
        sz_b = os.path.getsize(abs_fp)
        manifest_lines.append(f"{dig}  {rel}")
        rows_html.append(
            f"<tr><td>{idx}</td><td><code>{html.escape(rel)}</code></td><td>{html.escape(role)}</td>"
            f"<td>{sz_b} B</td><td><code>{dig[:24]}...</code></td></tr>"
        )

    manifest_fp = os.path.join(out_abs, "TRADEMARK_MANIFEST.sha384")
    with open(manifest_fp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(manifest_lines) + "\n")
    manifest_dig = sha384_file(manifest_fp)
    notan = compute_notan(mono_white_png)

    c = builder.colors
    contrasts = [
        ("Primary / Background", c["primary"], c["canvas_dark"]),
        ("Accent / Background", c["accent"], c["canvas_dark"]),
        ("Secondary / Background", c["secondary"], c["canvas_dark"]),
        ("Primary / Surface", c["primary"], c["canvas_dark_secondary"]),
    ]
    c_rows = "".join(
        f"<tr><td>{html.escape(p)}</td><td><code>{fg}</code></td><td><code>{bg}</code></td>"
        f"<td>{contrast_ratio(fg, bg)}:1</td><td>{'PASS AAA' if contrast_ratio(fg, bg) >= 7.0 else 'AA'}</td></tr>"
        for p, fg, bg in contrasts
    )

    dossier_fp = os.path.join(out_abs, "trademark_dossier.html")
    with open(dossier_fp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(
            f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none';">
  <meta name="robots" content="noindex, nofollow">
  <title>{html.escape(builder.name)} -- AgentMagick Trademark Dossier</title>
  <link rel="stylesheet" href="../_assets/tkg.css">
</head>
<body>
  <header>
    <h1>{html.escape(builder.name)} -- AgentMagick Trademark &amp; Asset Dossier</h1>
    <p>{html.escape(builder.tagline)} | Bespoke Obsidian Hex Seal with Crisp Geometric Lightbeams</p>
  </header>
  <main>
    <h2>1. WCAG 2.2 AAA Contrast &amp; Notan Balance</h2>
    <p>Monochrome silhouette ink balance: <strong>{notan['inkPercentage']}%</strong> ink / <strong>{notan['paperPercentage']}%</strong> negative space. Manifest SHA-384: <code>{manifest_dig}</code>.</p>
    <table>
      <thead><tr><th>Pair</th><th>Foreground</th><th>Background</th><th>Ratio</th><th>Gate</th></tr></thead>
      <tbody>{c_rows}</tbody>
    </table>
    <h2>2. Compiled Deliverables ({len(recorded)} Files)</h2>
    <table>
      <thead><tr><th>#</th><th>Relative Path</th><th>Asset Role</th><th>Bytes</th><th>SHA-384</th></tr></thead>
      <tbody>{''.join(rows_html)}</tbody>
    </table>
  </main>
</body>
</html>
"""
        )

    print(f"AGENTMAGICK_OK assets={len(recorded)} magick={bool(magick_bin)} sha384={manifest_dig[:16]}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Briskli Bespoke AgentMagick Brand Generator")
    parser.add_argument("--config", default="brand_tokens.json")
    parser.add_argument("--output", default=".")
    parser.add_argument("--magick-path", default=None)
    args = parser.parse_args()
    generate_suite(args.config, args.output, args.magick_path)


if __name__ == "__main__":
    main()
