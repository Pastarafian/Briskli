"""
100% Local Offline Branding & AgentMagick SLM CLI.
Supports BOTH deterministic CLI tokens (`shape prism`, `palette #090d16 #6366f1 #06b6d4`,
`brand "Name" tagline "Tag"`, `badge "LABEL"`, `glow on|off`) AND natural language prompts
(`"cyber emerald hex"`, `"minimal silver ring"`, `"indigo prism"`, `"solar amber shield"`).
Strictly bound to 127.0.0.1 loopback if an optional local Ollama/SLM daemon is enabled.
"""
from __future__ import annotations

import json
import re
import shlex
import urllib.parse
import urllib.request
from typing import Any

import branding_engine

HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

PALETTE_PRESETS = {
    "indigo": ("#090d16", "#6366f1", "#06b6d4"),
    "cyber": ("#071018", "#38e2f8", "#4ade80"),
    "emerald": ("#07130e", "#22c55e", "#38bdf8"),
    "amber": ("#140e06", "#f59e0b", "#fef08a"),
    "solar": ("#140e06", "#f59e0b", "#fef08a"),
    "crimson": ("#16080c", "#f43f5e", "#fb923c"),
    "silver": ("#0c1017", "#e2e8f0", "#38bdf8"),
    "minimal": ("#0c1017", "#f8fafc", "#94a3b8"),
}


def _validate_loopback_endpoint(endpoint: str) -> str:
    if not endpoint:
        return "http://127.0.0.1:11434/api/generate"
    parsed = urllib.parse.urlparse(endpoint)
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost"):
        raise ValueError("Rule 21: SLM endpoint must use http://127.0.0.1 or localhost only")
    return endpoint


def _recompute_color_shades(spec: dict[str, Any]) -> dict[str, Any]:
    return branding_engine.normalize_brand_spec(spec)


def _apply_natural_language(command: str, spec: dict[str, Any]) -> tuple[dict[str, Any], list[str]] | None:
    low = (command or "").strip().lower()
    if not low:
        return None
    changes: list[str] = []

    for shape_name in ("prism", "shield", "hex", "monogram", "orbit", "diamond", "ring"):
        if re.search(rf"\b{shape_name}\b", low):
            spec["shape"] = shape_name
            changes.append(f"shape={shape_name}")
            break

    for key, (dark, pri, acc) in PALETTE_PRESETS.items():
        if key in low:
            spec["colors"]["canvas_dark"] = dark
            spec["colors"]["dark"] = dark
            spec["colors"]["primary"] = pri
            spec["colors"]["accent"] = acc
            changes.append(f"palette={key}")
            break

    if "round" in low or "squircle" in low:
        spec["geometry"]["cornerRadius"] = 160
        changes.append("radius=160")
    elif "sharp" in low or "square" in low:
        spec["geometry"]["cornerRadius"] = 28
        changes.append("radius=28")

    if "glow" in low and ("off" in low or "no " in low or "disable" in low):
        spec["geometry"]["glow"] = False
        changes.append("glow=off")
    elif "glow" in low:
        spec["geometry"]["glow"] = True
        changes.append("glow=on")

    quoted = re.findall(r'"([^"]+)"', command)
    if quoted and "brand" not in low.split():
        spec["brand"]["name"] = quoted[0][:48]
        changes.append(f"brand='{quoted[0][:48]}'")
        if len(quoted) > 1:
            spec["brand"]["tagline"] = quoted[1][:64]
            changes.append(f"tagline='{quoted[1][:64]}'")

    return (spec, changes) if changes else None


def _apply_deterministic_command(command: str, spec: dict[str, Any]) -> tuple[dict[str, Any], str]:
    tokens = shlex.split(command or "")
    if not tokens:
        return spec, "No command supplied. Try: prism, hex, monogram, cyber emerald, or brand \"Nova\""

    structured_verbs = {"brand", "tagline", "badge", "shape", "stroke", "radius", "palette", "preset", "glow", "help", "status"}
    if tokens[0].lower() not in structured_verbs:
        nl = _apply_natural_language(command, spec)
        if nl:
            updated, notes = nl
            return _recompute_color_shades(updated), "; ".join(notes)

    i = 0
    notes: list[str] = []
    while i < len(tokens):
        tok = tokens[i].lower()
        nxt = tokens[i + 1] if i + 1 < len(tokens) else ""

        if tok == "brand" and nxt:
            spec["brand"]["name"] = nxt[:48]
            notes.append(f"brand='{nxt[:48]}'")
            i += 2
        elif tok == "tagline" and nxt:
            spec["brand"]["tagline"] = nxt[:64]
            notes.append(f"tagline='{nxt[:64]}'")
            i += 2
        elif tok == "badge" and nxt:
            spec["brand"]["badge_label"] = nxt[:36]
            notes.append(f"badge='{nxt[:36]}'")
            i += 2
        elif tok == "shape" and nxt:
            cand = nxt.lower()
            if cand not in branding_engine.ALLOWED_SHAPES:
                raise ValueError(f"Unsupported shape '{cand}'")
            spec["shape"] = cand
            notes.append(f"shape={cand}")
            i += 2
        elif tok == "stroke" and nxt:
            spec["geometry"]["strokeWidth"] = max(2, min(18, int(nxt)))
            notes.append(f"stroke={spec['geometry']['strokeWidth']}px")
            i += 2
        elif tok == "radius" and nxt:
            spec["geometry"]["cornerRadius"] = max(0, min(180, int(nxt)))
            notes.append(f"radius={spec['geometry']['cornerRadius']}px")
            i += 2
        elif tok == "glow" and nxt:
            spec["geometry"]["glow"] = nxt.lower() in ("on", "true", "1", "yes")
            notes.append(f"glow={spec['geometry']['glow']}")
            i += 2
        elif tok == "palette":
            cols = []
            j = i + 1
            while j < len(tokens) and HEX_COLOR_RE.match(tokens[j]):
                cols.append(tokens[j])
                j += 1
            if len(cols) == 2:
                spec["colors"]["primary"], spec["colors"]["accent"] = cols[0], cols[1]
            elif len(cols) >= 3:
                spec["colors"]["canvas_dark"] = cols[0]
                spec["colors"]["dark"] = cols[0]
                spec["colors"]["primary"] = cols[1]
                spec["colors"]["accent"] = cols[2]
            else:
                raise ValueError("palette requires 2 or 3 hex colors (e.g. palette #090d16 #6366f1 #06b6d4)")
            notes.append("palette=" + ",".join(cols))
            i = j
        elif tok == "preset" and nxt:
            p = nxt.lower()
            if p in PALETTE_PRESETS:
                dark, pri, acc = PALETTE_PRESETS[p]
                spec["colors"]["canvas_dark"] = dark
                spec["colors"]["dark"] = dark
                spec["colors"]["primary"] = pri
                spec["colors"]["accent"] = acc
            elif p == "minimal":
                spec["shape"] = "ring"
            elif p == "emblem":
                spec["shape"] = "shield"
            elif p == "tech":
                spec["shape"] = "prism"
            elif p == "monogram":
                spec["shape"] = "monogram"
            notes.append(f"preset={p}")
            i += 2
        elif tok == "help":
            notes.append("Try: \"cyber emerald hex\" | brand \"Name\" tagline \"Tag\" badge \"LIVE\" | shape prism|shield|hex|monogram|orbit|diamond|ring")
            i += 1
        elif tok == "status":
            notes.append(f"Active spec: {spec['brand']['name']} ({spec['shape']}, {spec['colors']['primary']}/{spec['colors']['accent']})")
            i += 1
        else:
            nl = _apply_natural_language(command, spec)
            if nl:
                updated, nl_notes = nl
                return _recompute_color_shades(updated), "; ".join(nl_notes)
            raise ValueError(f"Unrecognized CLI token '{tokens[i]}' (try e.g. \"indigo prism\" or 'help')")

    return _recompute_color_shades(spec), "; ".join(notes) or "Updated branding spec"


def _try_local_slm_json(prompt: str, endpoint: str) -> dict[str, Any] | None:
    safe_url = _validate_loopback_endpoint(endpoint)
    req_body = json.dumps(
        {
            "model": "gemma2:2b",
            "stream": False,
            "prompt": (
                "Convert the brand instruction into JSON keys {shape, primary, accent, name, tagline}. "
                f"Instruction: {prompt}\nJSON:"
            ),
        }
    ).encode("utf-8")
    req = urllib.request.Request(safe_url, data=req_body, headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=4) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        text = str(data.get("response") or "")
        m = re.search(r"\{[\s\S]+\}", text)
        return json.loads(m.group(0)) if m else None


def run_slm_command(
    command: str,
    config: dict[str, Any] | None = None,
    use_local_slm: bool = False,
    endpoint: str = "",
) -> dict[str, Any]:
    spec = branding_engine.normalize_brand_spec(config or {})
    if endpoint:
        _validate_loopback_endpoint(endpoint)

    engine_name = "deterministic-agentmagick"
    summary = ""

    if use_local_slm:
        try:
            slm_patch = _try_local_slm_json(command, endpoint)
            if isinstance(slm_patch, dict):
                if slm_patch.get("shape") in branding_engine.ALLOWED_SHAPES:
                    spec["shape"] = slm_patch["shape"]
                if HEX_COLOR_RE.match(str(slm_patch.get("primary") or "")):
                    spec["colors"]["primary"] = slm_patch["primary"]
                if HEX_COLOR_RE.match(str(slm_patch.get("accent") or "")):
                    spec["colors"]["accent"] = slm_patch["accent"]
                if slm_patch.get("name"):
                    spec["brand"]["name"] = str(slm_patch["name"])[:48]
                if slm_patch.get("tagline"):
                    spec["brand"]["tagline"] = str(slm_patch["tagline"])[:64]
                spec = _recompute_color_shades(spec)
                engine_name = "local-loopback-slm"
                summary = f"Applied local SLM spec update for {spec['brand']['name']}"
        except Exception:
            pass

    if not summary:
        spec, summary = _apply_deterministic_command(command, spec)

    return {
        "ok": True,
        "engine": engine_name,
        "summary": summary,
        "config": spec,
        "previewSvg": branding_engine.build_badge_svg(spec, 512),
    }
