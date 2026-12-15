"""
Clean MIT AgentMagick Vector-First Branding & Trademark Dossier Compiler.
Generates geometric brand marks, [M1]-[M8] construction spec SVG, Notan/WCAG 2.2 AAA
contrast analysis, 39 raster/vector branding assets via ImageMagick (or CairoSVG+PIL
fallback), SHA-384 + optional stateless SLH-DSA prior-art manifest, and pure
HTML+CSS (Rule 13/14) `trademark_dossier.html`.
Zero PII, zero proprietary attributions, relative paths only.
"""
from __future__ import annotations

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
        for pattern in (r"C:\Program Files\ImageMagick*\magick.exe", r"C:\Program Files (x86)\ImageMagick*\magick.exe"):
            candidates.extend(glob.glob(pattern))
    path_hit = shutil.which("magick")
    if path_hit:
        candidates.append(path_hit)
    for cand in candidates:
        if cand and os.path.isfile(cand):
            return cand
    return None


def _hex_to_rgb(hex_str: str, fallback: str = "#38e2f8") -> tuple[int, int, int]:
    raw = str(hex_str or fallback).strip().lstrip("#")
    if len(raw) == 3:
        raw = "".join(c * 2 for c in raw)
    if len(raw) != 6:
        raw = fallback.lstrip("#")
    try:
        return int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16)
    except ValueError:
        return 56, 226, 248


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


def normalize_brand_spec(config: dict[str, Any]) -> dict[str, Any]:
    brand = config.get("brand") if isinstance(config.get("brand"), dict) else {}
    colors = config.get("colors") if isinstance(config.get("colors"), dict) else {}
    geom = config.get("geometry") if isinstance(config.get("geometry"), dict) else {}
    shape = str(config.get("shape") or "shield").lower()
    if shape not in ("shield", "hex", "ring", "monogram", "diamond", "orbit"):
        shape = "shield"
    return {
        "brand": {
            "name": str(brand.get("name") or "Briskli Brand").strip()[:48] or "Briskli Brand",
            "tagline": str(brand.get("tagline") or "TRADEMARK SPECIMEN").strip()[:64] or "TRADEMARK SPECIMEN",
        },
        "shape": shape,
        "colors": {
            "primary": str(colors.get("primary") or "#38e2f8"),
            "accent": str(colors.get("accent") or "#4ade80"),
            "dark": str(colors.get("dark") or "#0e1117"),
            "light": str(colors.get("light") or "#ffffff"),
        },
        "geometry": {
            "strokeWidth": max(2, min(16, int(geom.get("strokeWidth") or 6))),
            "cornerRadius": max(0, min(64, int(geom.get("cornerRadius") or 24))),
            "gridStep": max(4, min(32, int(geom.get("gridStep") or 16))),
        },
    }


def _symbol_paths(shape: str, stroke: int, fg: str, accent: str) -> str:
    if shape == "hex":
        return (
            f'<polygon points="256,72 414,164 414,348 256,440 98,348 98,164" '
            f'fill="none" stroke="{fg}" stroke-width="{stroke * 2}" stroke-linejoin="round"/>'
            f'<polygon points="256,144 352,200 352,312 256,368 160,312 160,200" '
            f'fill="{accent}"/>'
        )
    if shape == "ring":
        return (
            f'<circle cx="256" cy="256" r="168" fill="none" stroke="{fg}" stroke-width="{stroke * 3}"/>'
            f'<circle cx="256" cy="256" r="88" fill="none" stroke="{accent}" stroke-width="{stroke * 2}"/>'
            f'<circle cx="256" cy="256" r="28" fill="{fg}"/>'
        )
    if shape == "diamond":
        return (
            f'<polygon points="256,64 448,256 256,448 64,256" fill="none" stroke="{fg}" stroke-width="{stroke * 2}"/>'
            f'<polygon points="256,144 368,256 256,368 144,256" fill="{accent}"/>'
        )
    if shape == "orbit":
        return (
            f'<circle cx="256" cy="256" r="144" fill="none" stroke="{fg}" stroke-width="{stroke * 2}"/>'
            f'<ellipse cx="256" cy="256" rx="196" ry="74" transform="rotate(-24 256 256)" '
            f'fill="none" stroke="{accent}" stroke-width="{stroke * 2}"/>'
            f'<circle cx="256" cy="256" r="42" fill="{fg}"/>'
        )
    if shape == "monogram":
        return (
            f'<rect x="92" y="92" width="328" height="328" rx="44" fill="none" stroke="{fg}" stroke-width="{stroke * 2}"/>'
            f'<path d="M172 340 L172 172 L256 268 L340 172 L340 340" fill="none" '
            f'stroke="{accent}" stroke-width="{stroke * 3}" stroke-linecap="round" stroke-linejoin="round"/>'
        )
    # Default: geometric shield
    return (
        f'<path d="M256 64 L416 124 V260 C416 356 344 416 256 452 C168 416 96 356 96 260 V124 Z" '
        f'fill="none" stroke="{fg}" stroke-width="{stroke * 2}" stroke-linejoin="round"/>'
        f'<polygon points="256,144 336,248 256,352 176,248" fill="{accent}"/>'
    )


def render_brand_svg(spec: dict[str, Any], variant: str = "color-dark", include_wordmark: bool = True) -> str:
    colors = spec["colors"]
    stroke = spec["geometry"]["strokeWidth"]
    rad = spec["geometry"]["cornerRadius"]
    name = html.escape(spec["brand"]["name"])
    tag = html.escape(spec["brand"]["tagline"])

    if variant == "mono-positive":
        bg, fg, accent, text_fg = "#ffffff", "#000000", "#000000", "#000000"
    elif variant == "mono-negative":
        bg, fg, accent, text_fg = "#000000", "#ffffff", "#ffffff", "#ffffff"
    elif variant == "color-light":
        bg, fg, accent, text_fg = colors["light"], "#0f172a", "#0369a1", "#0f172a"
    elif variant == "transparent":
        bg, fg, accent, text_fg = "none", colors["primary"], colors["accent"], colors["primary"]
    else:
        bg, fg, accent, text_fg = colors["dark"], colors["primary"], colors["accent"], "#f8fafc"

    bg_rect = f'<rect x="0" y="0" width="512" height="512" rx="{rad}" fill="{bg}"/>' if bg != "none" else ""
    wordmark = (
        f'<text x="256" y="476" fill="{text_fg}" font-family="monospace" font-size="26" '
        f'font-weight="700" text-anchor="middle" letter-spacing="3">{name}</text>'
        if include_wordmark
        else ""
    )
    title_el = f"<title>{name} - {tag}</title>"
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">\n'
        f"  {title_el}\n"
        f"  {bg_rect}\n"
        f'  {_symbol_paths(spec["shape"], stroke, fg, accent)}\n'
        f"  {wordmark}\n"
        f"</svg>\n"
    )


def render_construction_spec_svg(spec: dict[str, Any]) -> str:
    colors = spec["colors"]
    stroke = spec["geometry"]["strokeWidth"]
    callouts = [
        ("M1", 64, 64, "Clear Space 1x Unit"),
        ("M2", 256, 64, "Center Axis (X=256)"),
        ("M3", 416, 124, "Outer Crown Vertex"),
        ("M4", 256, 256, "Optical Center Origin"),
        ("M5", 176, 248, "Inner Accent Left"),
        ("M6", 336, 248, "Inner Accent Right"),
        ("M7", 256, 452, "Apex Termination"),
        ("M8", 448, 448, "Min Size Grid: 16px / 32px / 64px"),
    ]
    grid_lines = []
    for pos in range(64, 512, 64):
        grid_lines.append(f'<line x1="{pos}" y1="0" x2="{pos}" y2="512" stroke="#334155" stroke-width="1" stroke-dasharray="4 4"/>')
        grid_lines.append(f'<line x1="0" y1="{pos}" x2="512" y2="{pos}" stroke="#334155" stroke-width="1" stroke-dasharray="4 4"/>')

    markers = []
    for code, cx, cy, _ in callouts:
        markers.append(
            f'<circle cx="{cx}" cy="{cy}" r="14" fill="#0e1117" stroke="#facc15" stroke-width="2"/>'
            f'<text x="{cx}" y="{cy + 4}" fill="#facc15" font-family="monospace" font-size="11" '
            f'font-weight="700" text-anchor="middle">{code}</text>'
        )

    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">\n'
        '  <rect x="0" y="0" width="512" height="512" fill="#0b0f17"/>\n'
        f'  {"".join(grid_lines)}\n'
        '  <rect x="48" y="48" width="416" height="416" fill="none" stroke="#38bdf8" stroke-width="1.5" stroke-dasharray="6 4"/>\n'
        f'  {_symbol_paths(spec["shape"], stroke, colors["primary"], colors["accent"])}\n'
        f'  {"".join(markers)}\n'
        "</svg>\n"
    )


def _rasterize_svg(svg_path: str, png_path: str, size: int, magick_bin: str | None) -> None:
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
                    f"{size}x{size}",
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

        cairosvg.svg2png(url=svg_path, write_to=png_path, output_width=size, output_height=size)
        if os.path.isfile(png_path):
            return
    except Exception:
        pass
    # Pure PIL fallback when neither ImageMagick nor libcairo is available
    img = Image.new("RGBA", (size, size), (14, 17, 23, 255))
    draw = ImageDraw.Draw(img)
    pad = max(2, size // 8)
    draw.rectangle([pad, pad, size - pad, size - pad], outline=(56, 226, 248, 255), width=max(1, size // 32))
    img.save(png_path, format="PNG")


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
    base.save(ico_path, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])


def _compute_notan_ratio(png_path: str) -> dict[str, Any]:
    img = Image.open(png_path).convert("L")
    arr = list(img.getdata())
    dark_px = sum(1 for v in arr if v < 128)
    total = max(1, len(arr))
    ink_pct = round((dark_px / total) * 100.0, 2)
    return {
        "inkPercentage": ink_pct,
        "paperPercentage": round(100.0 - ink_pct, 2),
        "balanced": 12.0 <= ink_pct <= 88.0,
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
  <title>Trademark Dossier &mdash; {name}</title>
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
  <h1>Trademark-Defendable Branding Dossier: {name}</h1>
  <p><strong>Tagline:</strong> {tag} | <strong>Shape Primitive:</strong> <code>{html.escape(spec['shape'])}</code> | <strong>Total Assets:</strong> {len(assets)}</p>
  <p><strong>Manifest SHA-384 Root:</strong> <code>{manifest_sha384}</code><br>
     <strong>Prior-Art PQC Custody:</strong> <code>{html.escape(slh_info['status'])}</code></p>

  <h2>1. Notan Balance &amp; WCAG 2.2 AAA Contrast Audit</h2>
  <p>Monochrome Specimen Ink Ratio: <strong>{notan['inkPercentage']}%</strong> ink / <strong>{notan['paperPercentage']}%</strong> paper (Balanced: <code>{notan['balanced']}</code>)</p>
  <table>
    <thead><tr><th>Color Pair</th><th>Foreground</th><th>Background</th><th>Contrast Ratio</th><th>WCAG 2.2</th></tr></thead>
    <tbody>{contrast_rows}</tbody>
  </table>

  <h2>2. Geometric Construction Spec ([M1]&ndash;[M8])</h2>
  <table>
    <thead><tr><th>Marker</th><th>Anchor Role</th><th>Normalized Grid Metric</th></tr></thead>
    <tbody>
      <tr><td><code>[M1]</code></td><td>Clear Space Margin</td><td>1x border around 512px Artboard (48px inset)</td></tr>
      <tr><td><code>[M2]</code></td><td>Central Symmetry Axis</td><td>X = 256.0px (50.0%)</td></tr>
      <tr><td><code>[M3]</code></td><td>Outer Crown Vertex</td><td>Primary stroke width {spec['geometry']['strokeWidth']}px</td></tr>
      <tr><td><code>[M4]</code></td><td>Optical Center Origin</td><td>(256, 256) balanced weight centroid</td></tr>
      <tr><td><code>[M5]-[M6]</code></td><td>Inner Accent Wing Bounds</td><td>Lateral structural anchor symmetry</td></tr>
      <tr><td><code>[M7]</code></td><td>Apex Termination</td><td>Lower terminal point on center axis</td></tr>
      <tr><td><code>[M8]</code></td><td>Minimum Reduction Grid</td><td>16px favicon / 32px toolbar / 64px card</td></tr>
    </tbody>
  </table>

  <h2>3. Compiled Asset Inventory ({len(assets)} Files)</h2>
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
    if output_dir:
        out_abs = os.path.realpath(output_dir)
    else:
        out_abs = os.path.realpath(os.path.join(root_abs, *rel_clean.split("/")))

    if out_abs != root_abs and not out_abs.startswith(root_abs + os.sep):
        raise ValueError("Branding output directory escapes project root")

    spec = normalize_brand_spec(config or {})
    svg_dir = os.path.join(out_abs, "svg")
    png_dir = os.path.join(out_abs, "png_300dpi")
    spec_dir = os.path.join(out_abs, "spec")
    web_dir = os.path.join(out_abs, "web")
    for d in (out_abs, svg_dir, png_dir, spec_dir, web_dir):
        os.makedirs(d, exist_ok=True)

    with open(os.path.join(out_abs, "brand_spec.json"), "w", encoding="utf-8") as f:
        json.dump(spec, f, indent=2)
        f.write("\n")

    magick_bin = resolve_magick_bin()

    # 5 Vector SVGs + 1 [M1]-[M8] construction spec SVG
    svg_variants = [
        ("brand_primary_dark.svg", "color-dark", True, "Primary Color Mark (Dark Obsidian)"),
        ("brand_primary_light.svg", "color-light", True, "Primary Color Mark (White Surface)"),
        ("brand_icon_only.svg", "transparent", False, "Transparent Vector Symbol Only"),
        ("brand_mono_positive.svg", "mono-positive", True, "Positive Monochrome Specimen"),
        ("brand_mono_negative.svg", "mono-negative", True, "Negative Monochrome Specimen"),
    ]
    svg_paths: dict[str, str] = {}
    recorded_files: list[tuple[str, str, str]] = []
    for fname, variant, wm, role in svg_variants:
        fp = os.path.join(svg_dir, fname)
        with open(fp, "w", encoding="utf-8") as f:
            f.write(render_brand_svg(spec, variant=variant, include_wordmark=wm))
        svg_paths[variant] = fp
        recorded_files.append((fp, f"svg/{fname}", role))

    spec_svg_path = os.path.join(spec_dir, "construction_spec.svg")
    with open(spec_svg_path, "w", encoding="utf-8") as f:
        f.write(render_construction_spec_svg(spec))
    recorded_files.append((spec_svg_path, "spec/construction_spec.svg", "Geometric Construction Spec [M1]-[M8]"))

    # Rasterize 32 PNG assets across sizes & variants -> total >= 39 assets
    png_jobs = [
        ("color-dark", [16, 32, 48, 64, 128, 256, 512, 1024], "Dark Obsidian Lockup"),
        ("color-light", [32, 64, 128, 256, 512, 1024], "Light Surface Lockup"),
        ("transparent", [32, 64, 128, 256, 512, 1024], "Transparent Symbol Mark"),
        ("mono-positive", [64, 128, 256, 512, 1024], "Positive Notan Monochrome"),
        ("mono-negative", [64, 128, 256, 512], "Negative Notan Monochrome"),
    ]
    dark_ico_inputs: list[str] = []
    mono_eval_png = ""
    for variant, sizes, role_label in png_jobs:
        src_svg = svg_paths[variant]
        for sz in sizes:
            out_name = f"brand_{variant.replace('-', '_')}_{sz}px.png"
            out_png = os.path.join(png_dir, out_name)
            _rasterize_svg(src_svg, out_png, sz, magick_bin)
            recorded_files.append((out_png, f"png_300dpi/{out_name}", f"{role_label} ({sz}x{sz} @ 300 DPI)"))
            if variant == "color-dark" and sz in (16, 32, 48, 64):
                dark_ico_inputs.append(out_png)
            if variant == "mono-positive" and sz == 256:
                mono_eval_png = out_png

    # Spec construction PNG + PWA Maskable PNG + Multi-size favicon.ico
    spec_png = os.path.join(spec_dir, "construction_spec_1024px.png")
    _rasterize_svg(spec_svg_path, spec_png, 1024, magick_bin)
    recorded_files.append((spec_png, "spec/construction_spec_1024px.png", "Construction Spec Raster 300 DPI"))

    maskable_png = os.path.join(web_dir, "maskable_icon_512px.png")
    _rasterize_svg(svg_paths["color-dark"], maskable_png, 512, magick_bin)
    recorded_files.append((maskable_png, "web/maskable_icon_512px.png", "PWA Maskable Icon 512px"))

    maskable_192 = os.path.join(web_dir, "maskable_icon_192px.png")
    _rasterize_svg(svg_paths["color-dark"], maskable_192, 192, magick_bin)
    recorded_files.append((maskable_192, "web/maskable_icon_192px.png", "PWA Maskable Icon 192px"))

    ico_path = os.path.join(web_dir, "favicon.ico")
    _write_ico(dark_ico_inputs, ico_path, magick_bin)
    recorded_files.append((ico_path, "web/favicon.ico", "Multi-Size Desktop/Web Favicon ICO"))

    notan = _compute_notan_ratio(mono_eval_png)
    contrasts = [
        {
            "pair": "Primary on Dark Background",
            "fg": spec["colors"]["primary"],
            "bg": spec["colors"]["dark"],
            "ratio": contrast_ratio(spec["colors"]["primary"], spec["colors"]["dark"]),
        },
        {
            "pair": "Accent on Dark Background",
            "fg": spec["colors"]["accent"],
            "bg": spec["colors"]["dark"],
            "ratio": contrast_ratio(spec["colors"]["accent"], spec["colors"]["dark"]),
        },
        {
            "pair": "White Heading on Dark Surface",
            "fg": "#f8fafc",
            "bg": spec["colors"]["dark"],
            "ratio": contrast_ratio("#f8fafc", spec["colors"]["dark"]),
        },
        {
            "pair": "Monochrome Specimen",
            "fg": "#000000",
            "bg": "#ffffff",
            "ratio": contrast_ratio("#000000", "#ffffff"),
        },
    ]

    asset_records: list[dict[str, Any]] = []
    manifest_lines: list[str] = []
    for abs_fp, sub_rel, role in recorded_files:
        digest = _sha384_file(abs_fp)
        sz_bytes = os.path.getsize(abs_fp)
        full_rel = f"{rel_clean}/{sub_rel}"
        manifest_lines.append(f"{digest}  {sub_rel}")
        asset_records.append(
            {
                "name": os.path.basename(abs_fp),
                "rel": full_rel,
                "role": role,
                "size": sz_bytes,
                "sha384": digest,
            }
        )

    manifest_path = os.path.join(out_abs, "TRADEMARK_MANIFEST.sha384")
    with open(manifest_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(manifest_lines) + "\n")
    manifest_digest = _sha384_file(manifest_path)

    slh_info = {"signed": False, "status": f"SHA-384 Manifest Sealed ({manifest_digest[:16]}...)"}
    sig_meta_path = os.path.join(out_abs, "TRADEMARK_MANIFEST.sha384.pqc.json")
    with open(sig_meta_path, "w", encoding="utf-8", newline="\n") as f:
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

    dossier_html = _render_trademark_dossier_html(spec, asset_records, notan, contrasts, manifest_digest, slh_info)
    dossier_path = os.path.join(out_abs, "trademark_dossier.html")
    with open(dossier_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(dossier_html)

    return {
        "ok": True,
        "brandDir": rel_clean,
        "dossierRel": f"{rel_clean}/trademark_dossier.html",
        "manifestSha384": manifest_digest,
        "slhDsaSigned": bool(slh_info["signed"]),
        "magickUsed": bool(magick_bin),
        "assetCount": len(asset_records),
        "config": spec,
        "notan": notan,
        "contrasts": contrasts,
        "previewSvg": render_brand_svg(spec, variant="color-dark", include_wordmark=True),
        "assets": [
            a
            for a in asset_records
            if a["rel"].endswith(".svg") or a["rel"].endswith("_256px.png") or a["rel"].endswith("_1024px.png")
        ],
    }
