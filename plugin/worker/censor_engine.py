"""
100% Offline PII, Secret & Vision Censoring Engine for Briskli 2.0.
- Uses Windows offline WinRT OCR (`Windows.Media.Ocr.OcrEngine`) when running on Windows
  to detect emails, phone numbers, keys/tokens, JWTs, local user paths, IPv4 addresses,
  credit cards, and SSNs.
- Optionally uses local portable YOLO/ONNX weights in BRISKLI_MODELS_DIR without ever
  downloading weights over the network.
- Provides Point-and-Censor snapping via OCR word box hit-testing or fast local
  Otsu+Sobel connected-component ROI segmentation (NumPy/OpenCV).
"""
from __future__ import annotations

import atexit
import base64
import csv
import io
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from typing import Any

os.environ.setdefault("ULTRALYTICS_OFFLINE", "1")
os.environ.setdefault("YOLO_VERBOSE", "False")

from PIL import Image
import numpy as np

EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", re.I)
API_KEY_RE = re.compile(
    r"(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{12,})"
)
IPV4_RE = re.compile(r"\b(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\b")
UUID_RE = re.compile(r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\b")
PHONE_RE = re.compile(r"(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}\b")
SSN_RE = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
HEX_SECRET_RE = re.compile(r"\b[0-9a-fA-F]{32,}\b")
USER_PATH_RE = re.compile(r"(?:[A-Za-z]:\\Users\\[^\s\"']+|/Users/[^\s\"']+|/home/[^\s\"']+)")
CARD_RE = re.compile(r"\b(?:\d[ -]*?){13,19}\b")
HANDLE_RE = re.compile(r"(?:^|(?<=\s))@[A-Za-z0-9_]{3,32}\b")
CAP_NAME_RE = re.compile(r"\b[A-Z][a-z]{2,18}\s+[A-Z][a-z]{2,18}\b")
COMMON_TITLE_WORDS = frozenset({
    "New", "Open", "Save", "Close", "File", "Edit", "View", "Help", "Settings", "Options",
    "Project", "Document", "Studio", "Layer", "Original", "Edited", "Select", "Cancel",
    "Confirm", "Send", "Agent", "Server", "Status", "Error", "Warning", "Notice",
    "Production", "Suite", "Trademark", "Dossier", "Contrast", "Gate", "Brief",
})


def decode_image_data_url(data_url: str) -> Image.Image:
    if not isinstance(data_url, str) or ";base64," not in data_url:
        raise ValueError("Invalid image data URL")
    _, b64 = data_url.split(";base64,", 1)
    raw = base64.b64decode(b64)
    img = Image.open(io.BytesIO(raw))
    return img.convert("RGB")


def _luhn_ok(digits: str) -> bool:
    if not (13 <= len(digits) <= 19) or not digits.isdigit():
        return False
    total = 0
    for idx, ch in enumerate(reversed(digits)):
        n = int(ch)
        if idx % 2 == 1:
            n *= 2
            if n > 9:
                n -= 9
        total += n
    return total % 10 == 0


def _has_high_entropy_mix(token: str) -> bool:
    if len(token) < 20 or not re.fullmatch(r"[A-Za-z0-9_/+=-]+", token):
        return False
    classes = sum([
        any(c.islower() for c in token),
        any(c.isupper() for c in token),
        any(c.isdigit() for c in token),
        any(c in "_/+=-" for c in token),
    ])
    return classes >= 3


def classify_sensitive_text(text: str, sensitivity: str = "standard") -> str | None:
    s = (text or "").strip()
    if not s:
        return None
    if EMAIL_RE.search(s):
        return "PII_EMAIL"
    if API_KEY_RE.search(s):
        return "SECRET_TOKEN"
    if USER_PATH_RE.search(s):
        return "LOCAL_USER_PATH"
    if SSN_RE.search(s):
        return "PII_SSN"
    for m in CARD_RE.finditer(s):
        digits = re.sub(r"[^0-9]", "", m.group(0))
        if _luhn_ok(digits):
            return "PII_CARD"
    if HEX_SECRET_RE.search(s):
        return "HEX_KEY_OR_HASH"
    if str(sensitivity or "standard").lower() == "strict":
        ip_m = IPV4_RE.search(s)
        if ip_m and ip_m.group(0) not in ("127.0.0.1", "0.0.0.0"):
            return "NETWORK_IP"
        if UUID_RE.search(s):
            return "PII_UUID"
        if PHONE_RE.search(s):
            return "PII_PHONE"
        if HANDLE_RE.search(s):
            return "SOCIAL_HANDLE"
        if _has_high_entropy_mix(s):
            return "HIGH_ENTROPY_TOKEN"
        cap_m = CAP_NAME_RE.search(s)
        if cap_m:
            parts = cap_m.group(0).split()
            if len(parts) == 2 and parts[0] not in COMMON_TITLE_WORDS and parts[1] not in COMMON_TITLE_WORDS:
                return "PII_NAME"
    return None


_OCR_LOCK = threading.Lock()
_OCR_PROC: subprocess.Popen[str] | None = None
_OCR_READ_Q: queue.Queue[str | None] | None = None

_WINRT_PERSISTENT_PS = r"""
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
} | Select-Object -First 1)
function AwaitOp($op, $resType) {
  $t = $asTask.MakeGenericMethod($resType).Invoke($null, @($op))
  $t.Wait()
  return $t.Result
}
$eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $trimmed = $line.Trim()
  if (-not $trimmed) { continue }
  try {
    if ($null -eq $eng) {
      [Console]::Out.WriteLine('{"ok":false,"words":[]}')
      [Console]::Out.Flush()
      continue
    }
    $req = ConvertFrom-Json -InputObject $trimmed
    $imgPath = [string]$req.image_path
    $file = AwaitOp ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imgPath)) ([Windows.Storage.StorageFile])
    $stream = AwaitOp ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    try {
      $dec = AwaitOp ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $bmp = AwaitOp ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      try {
        $res = AwaitOp ($eng.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
        $words = @()
        foreach ($ln in $res.Lines) {
          $lineText = [string]$ln.Text
          foreach ($w in $ln.Words) {
            $r = $w.BoundingRect
            $words += [pscustomobject]@{
              text = [string]$w.Text
              lineText = $lineText
              x = [int][math]::Floor($r.X)
              y = [int][math]::Floor($r.Y)
              w = [int][math]::Ceiling($r.Width)
              h = [int][math]::Ceiling($r.Height)
            }
          }
        }
        $json = ConvertTo-Json -InputObject @{ ok = $true; words = $words } -Compress
        [Console]::Out.WriteLine($json)
      } finally {
        if ($null -ne $bmp) { $bmp.Dispose() }
      }
    } finally {
      if ($null -ne $stream) { $stream.Dispose() }
    }
  } catch {
    [Console]::Out.WriteLine('{"ok":false,"words":[]}')
  }
  [Console]::Out.Flush()
}
"""


def shutdown_ocr_helper() -> None:
    global _OCR_PROC, _OCR_READ_Q
    proc = _OCR_PROC
    _OCR_PROC = None
    _OCR_READ_Q = None
    if proc is not None:
        try:
            if proc.stdin:
                proc.stdin.close()
        except Exception:
            pass
        try:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=1.5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


atexit.register(shutdown_ocr_helper)


def _ensure_winrt_helper() -> tuple[subprocess.Popen[str], queue.Queue[str | None]]:
    global _OCR_PROC, _OCR_READ_Q
    if _OCR_PROC is not None and _OCR_PROC.poll() is None and _OCR_READ_Q is not None:
        return _OCR_PROC, _OCR_READ_Q
    shutdown_ocr_helper()
    encoded = base64.b64encode(_WINRT_PERSISTENT_PS.encode("utf-16le")).decode("ascii")
    proc = subprocess.Popen(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        encoding="utf-8",
        bufsize=1,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    q: queue.Queue[str | None] = queue.Queue()

    def _reader() -> None:
        try:
            assert proc.stdout is not None
            for ln in proc.stdout:
                q.put(ln)
        except Exception:
            pass
        finally:
            q.put(None)

    t = threading.Thread(target=_reader, daemon=True)
    t.start()
    _OCR_PROC = proc
    _OCR_READ_Q = q
    return proc, q


def _run_posix_tesseract_ocr(tmp_path: str) -> list[dict[str, Any]]:
    tess = shutil.which("tesseract")
    if not tess:
        return []
    try:
        proc = subprocess.run(
            [tess, tmp_path, "stdout", "tsv"],
            capture_output=True,
            text=True,
            timeout=15,
        )
        if proc.returncode != 0 or not proc.stdout.strip():
            return []
        reader = csv.DictReader(io.StringIO(proc.stdout), delimiter="\t")
        lines_map: dict[tuple[str, str, str, str], list[dict[str, Any]]] = {}
        for row in reader:
            if str(row.get("level")) != "5":
                continue
            txt = str(row.get("text") or "").strip()
            if not txt:
                continue
            key = (
                str(row.get("page_num", "")),
                str(row.get("block_num", "")),
                str(row.get("par_num", "")),
                str(row.get("line_num", "")),
            )
            lines_map.setdefault(key, []).append(
                {
                    "text": txt,
                    "x": int(row.get("left") or 0),
                    "y": int(row.get("top") or 0),
                    "w": int(row.get("width") or 0),
                    "h": int(row.get("height") or 0),
                }
            )
        words: list[dict[str, Any]] = []
        for group in lines_map.values():
            line_text = " ".join(w["text"] for w in group)
            for w in group:
                words.append({**w, "lineText": line_text})
        return words
    except Exception:
        return []


def run_winrt_ocr(img: Image.Image) -> list[dict[str, Any]]:
    """Run offline WinRT OCR via persistent helper on Windows (or tesseract if present on POSIX)."""
    tmp_fd, tmp_path = tempfile.mkstemp(prefix="briskli_ocr_", suffix=".png")
    os.close(tmp_fd)
    try:
        img.save(tmp_path, format="PNG")
        if sys.platform != "win32":
            return _run_posix_tesseract_ocr(tmp_path)

        with _OCR_LOCK:
            for attempt in range(2):
                try:
                    proc, q = _ensure_winrt_helper()
                    assert proc.stdin is not None
                    proc.stdin.write(json.dumps({"image_path": tmp_path}) + "\n")
                    proc.stdin.flush()
                    raw_line = q.get(timeout=15)
                    if raw_line is None:
                        shutdown_ocr_helper()
                        continue
                    parsed = json.loads(raw_line.strip() or "{}")
                    words = parsed.get("words") or []
                    if isinstance(words, dict):
                        words = [words]
                    return [w for w in words if isinstance(w, dict)]
                except Exception:
                    shutdown_ocr_helper()
                    if attempt == 1:
                        return []
            return []
    finally:
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except OSError:
            pass


def _find_local_yolo_model() -> str | None:
    model_dir = os.environ.get("BRISKLI_MODELS_DIR") or os.path.join(
        os.path.dirname(os.path.dirname(__file__)), "runtime", "models"
    )
    for name in ("yolov8n-face.onnx", "yolov8n-face.pt", "yolov8n.onnx", "yolov8n.pt"):
        cand = os.path.join(model_dir, name)
        if os.path.isfile(cand):
            return cand
    return None


def _run_local_yolo_boxes(img: Image.Image) -> list[dict[str, Any]]:
    model_path = _find_local_yolo_model()
    if not model_path:
        return []
    try:
        from ultralytics import YOLO

        model = YOLO(model_path, task="detect")
        results = model.predict(img, verbose=False, conf=0.35)
        boxes = []
        for r in results:
            if r.boxes is None:
                continue
            names = r.names or {}
            for b in r.boxes:
                cls_id = int(b.cls[0].item())
                cls_name = str(names.get(cls_id, cls_id)).lower()
                if cls_name not in ("person", "face", "cell phone", "laptop"):
                    continue
                x1, y1, x2, y2 = [int(round(v)) for v in b.xyxy[0].tolist()]
                boxes.append(
                    {
                        "x": max(0, x1),
                        "y": max(0, y1),
                        "w": max(12, x2 - x1),
                        "h": max(12, y2 - y1),
                        "label": f"VISION_{cls_name.upper()}",
                        "confidence": round(float(b.conf[0].item()), 3),
                        "kind": "vision",
                    }
                )
        return boxes
    except Exception:
        return []


def _boxes_overlap_or_contained(a: dict[str, Any], b: dict[str, Any]) -> bool:
    ax1, ay1 = int(a["x"]), int(a["y"])
    ax2, ay2 = ax1 + int(a["w"]), ay1 + int(a["h"])
    bx1, by1 = int(b["x"]), int(b["y"])
    bx2, by2 = bx1 + int(b["w"]), by1 + int(b["h"])
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    if ix2 <= ix1 or iy2 <= iy1:
        return False
    inter = (ix2 - ix1) * (iy2 - iy1)
    area_a = max(1, (ax2 - ax1) * (ay2 - ay1))
    area_b = max(1, (bx2 - bx1) * (by2 - by1))
    union = area_a + area_b - inter
    iou = inter / max(1, union)
    contain = inter / min(area_a, area_b)
    return iou >= 0.45 or contain >= 0.80


def _dedup_boxes(boxes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = []
    for box in boxes:
        hit_idx = -1
        for idx, existing in enumerate(merged):
            if _boxes_overlap_or_contained(existing, box):
                hit_idx = idx
                break
        if hit_idx < 0:
            merged.append(dict(box))
        else:
            ex = merged[hit_idx]
            nx1 = min(int(ex["x"]), int(box["x"]))
            ny1 = min(int(ex["y"]), int(box["y"]))
            nx2 = max(int(ex["x"]) + int(ex["w"]), int(box["x"]) + int(box["w"]))
            ny2 = max(int(ex["y"]) + int(ex["h"]), int(box["y"]) + int(box["h"]))
            ex["x"] = nx1
            ex["y"] = ny1
            ex["w"] = nx2 - nx1
            ex["h"] = ny2 - ny1
            ex["confidence"] = max(float(ex.get("confidence", 0.0)), float(box.get("confidence", 0.0)))
    return merged


def _make_word_box(w_obj: dict[str, Any], label: str, pad: int = 4) -> dict[str, Any]:
    bx = max(0, int(w_obj.get("x", 0)) - pad)
    by = max(0, int(w_obj.get("y", 0)) - pad)
    bw = max(14, int(w_obj.get("w", 20)) + pad * 2)
    bh = max(14, int(w_obj.get("h", 14)) + pad * 2)
    return {
        "x": bx,
        "y": by,
        "w": bw,
        "h": bh,
        "label": label,
        "confidence": 0.95,
        "kind": "ocr",
    }


def auto_censor(image_data_url: str, mode: str = "solid", sensitivity: str = "standard") -> dict[str, Any]:
    img = decode_image_data_url(image_data_url)
    words = run_winrt_ocr(img)
    raw_boxes: list[dict[str, Any]] = []
    engines = []
    if words:
        engines.append("winrt-ocr-offline" if sys.platform == "win32" else "tesseract-offline")

    sens = str(sensitivity or "standard").lower()

    # 1. Word-level PII/secret classification
    for w_obj in words:
        word_text = str(w_obj.get("text") or "")
        kind = classify_sensitive_text(word_text, sens)
        if kind:
            raw_boxes.append(_make_word_box(w_obj, kind))

    # 2. Adjacent-word span classification for multi-word tokens (cards, phones, paths, strict names)
    lines_by_text: list[list[dict[str, Any]]] = []
    cur_line: list[dict[str, Any]] = []
    cur_line_key: str | None = None
    for w_obj in words:
        lt = str(w_obj.get("lineText") or "")
        if cur_line_key is None or lt == cur_line_key:
            cur_line.append(w_obj)
            cur_line_key = lt
        else:
            if cur_line:
                lines_by_text.append(cur_line)
            cur_line = [w_obj]
            cur_line_key = lt
    if cur_line:
        lines_by_text.append(cur_line)

    for line_words in lines_by_text:
        n = len(line_words)
        for i in range(n):
            for span_len in (2, 3, 4):
                if i + span_len > n:
                    break
                seg = line_words[i : i + span_len]
                joined = " ".join(str(w.get("text") or "").strip() for w in seg)
                kind = classify_sensitive_text(joined, sens)
                if kind and not all(classify_sensitive_text(str(w.get("text") or ""), sens) for w in seg):
                    if kind == "PII_NAME" and span_len != 2:
                        continue
                    pad = 4
                    x1 = max(0, min(int(w.get("x", 0)) for w in seg) - pad)
                    y1 = max(0, min(int(w.get("y", 0)) for w in seg) - pad)
                    x2 = max(int(w.get("x", 0)) + int(w.get("w", 20)) for w in seg) + pad
                    y2 = max(int(w.get("y", 0)) + int(w.get("h", 14)) for w in seg) + pad
                    raw_boxes.append(
                        {
                            "x": x1,
                            "y": y1,
                            "w": max(14, x2 - x1),
                            "h": max(14, y2 - y1),
                            "label": kind,
                            "confidence": 0.92,
                            "kind": "ocr",
                        }
                    )

    vision_boxes = _run_local_yolo_boxes(img)
    if vision_boxes:
        engines.append("local-yolo-offline")
        raw_boxes.extend(vision_boxes)

    boxes = _dedup_boxes(raw_boxes)

    return {
        "ok": True,
        "mode": mode,
        "sensitivity": sens,
        "boxes": boxes,
        "engines": engines,
        "ocrWordCount": len(words),
        "rule5Warning": (
            "Rule 5 Notice: Automated redaction is assistive only. Visually verify all secrets/PII are covered before sharing."
        ),
    }


def _snap_region_numpy(img: Image.Image, click_x: int, click_y: int) -> dict[str, int]:
    """NumPy Sobel-like gradient-magnitude (|gx| + |gy|) connected bounding-box snapping around (click_x, click_y)."""
    arr = np.asarray(img.convert("L"), dtype=np.float32)
    h, w = arr.shape
    cx = max(0, min(w - 1, click_x))
    cy = max(0, min(h - 1, click_y))

    x0 = max(0, cx - 180)
    y0 = max(0, cy - 80)
    x1 = min(w, cx + 180)
    y1 = min(h, cy + 80)
    roi = arr[y0:y1, x0:x1]
    rh, rw = roi.shape
    if rh < 3 or rw < 3:
        return {"x": max(0, cx - 44), "y": max(0, cy - 14), "w": min(w, 88), "h": min(h, 28)}

    # 3x3 Sobel gradient magnitude |gx| + |gy|
    rp = np.pad(roi, 1, mode="edge")
    gx = (
        (rp[:-2, 2:] + 2.0 * rp[1:-1, 2:] + rp[2:, 2:])
        - (rp[:-2, :-2] + 2.0 * rp[1:-1, :-2] + rp[2:, :-2])
    )
    gy = (
        (rp[2:, :-2] + 2.0 * rp[2:, 1:-1] + rp[2:, 2:])
        - (rp[:-2, :-2] + 2.0 * rp[:-2, 1:-1] + rp[:-2, 2:])
    )
    grad = np.abs(gx) + np.abs(gy)
    thresh = max(36.0, float(np.mean(grad) + 1.05 * np.std(grad)))
    edge = grad >= thresh

    # Morphological dilation (horizontal 4px, vertical 2px) to bridge glyph strokes into tokens/controls
    dil_h = edge.copy()
    for shift in range(1, 5):
        if shift < rw:
            dil_h[:, shift:] |= edge[:, :-shift]
            dil_h[:, :-shift] |= edge[:, shift:]
    dil = dil_h.copy()
    for shift in range(1, 3):
        if shift < rh:
            dil[shift:, :] |= dil_h[:-shift, :]
            dil[:-shift, :] |= dil_h[shift:, :]

    ly = cy - y0
    lx = cx - x0
    seed_pt: tuple[int, int] | None = None
    if dil[ly, lx]:
        seed_pt = (lx, ly)
    else:
        # Find nearest edge pixel within 12px radius
        best_d2 = 12 * 12 + 1
        sy0 = max(0, ly - 12)
        sy1 = min(rh, ly + 13)
        sx0 = max(0, lx - 12)
        sx1 = min(rw, lx + 13)
        ys, xs = np.nonzero(dil[sy0:sy1, sx0:sx1])
        for ry, rx in zip(ys.tolist(), xs.tolist()):
            px, py = sx0 + rx, sy0 + ry
            d2 = (px - lx) ** 2 + (py - ly) ** 2
            if d2 < best_d2:
                best_d2 = d2
                seed_pt = (px, py)

    if seed_pt is None:
        return {"x": max(0, cx - 44), "y": max(0, cy - 14), "w": min(w, 88), "h": min(h, 28)}

    visited = np.zeros((rh, rw), dtype=bool)
    stack = [seed_pt]
    min_x = max_x = seed_pt[0]
    min_y = max_y = seed_pt[1]
    count = 0
    max_pixels = 24000

    while stack and count < max_pixels:
        px, py = stack.pop()
        if visited[py, px] or not dil[py, px]:
            continue
        visited[py, px] = True
        count += 1
        if px < min_x:
            min_x = px
        if px > max_x:
            max_x = px
        if py < min_y:
            min_y = py
        if py > max_y:
            max_y = py
        if px > 0 and not visited[py, px - 1]:
            stack.append((px - 1, py))
        if px + 1 < rw and not visited[py, px + 1]:
            stack.append((px + 1, py))
        if py > 0 and not visited[py - 1, px]:
            stack.append((px, py - 1))
        if py + 1 < rh and not visited[py + 1, px]:
            stack.append((px, py + 1))

    bw = max_x - min_x + 1
    bh = max_y - min_y + 1
    if bw < 10 or bh < 10 or (bw > rw - 6 and bh > rh - 6):
        return {"x": max(0, cx - 44), "y": max(0, cy - 14), "w": min(w, 88), "h": min(h, 28)}

    pad = 4
    rx = max(0, x0 + min_x - pad)
    ry = max(0, y0 + min_y - pad)
    return {
        "x": rx,
        "y": ry,
        "w": min(w - rx, bw + pad * 2),
        "h": min(h - ry, bh + pad * 2),
    }


def point_censor(image_data_url: str, x: int, y: int, mode: str = "solid") -> dict[str, Any]:
    img = decode_image_data_url(image_data_url)
    words = run_winrt_ocr(img)
    for w_obj in words:
        wx = int(w_obj.get("x", 0))
        wy = int(w_obj.get("y", 0))
        ww = int(w_obj.get("w", 0))
        wh = int(w_obj.get("h", 0))
        if wx - 6 <= x <= wx + ww + 6 and wy - 6 <= y <= wy + wh + 6:
            return {
                "ok": True,
                "mode": mode,
                "method": "winrt-ocr-snap",
                "box": {
                    "x": max(0, wx - 4),
                    "y": max(0, wy - 4),
                    "w": max(16, ww + 8),
                    "h": max(14, wh + 8),
                    "label": f"OCR: {w_obj.get('text', 'WORD')[:24]}",
                    "kind": "point-ocr",
                },
            }

    snapped = _snap_region_numpy(img, x, y)
    return {
        "ok": True,
        "mode": mode,
        "method": "region-contour-snap",
        "box": {
            **snapped,
            "label": "POINT_REGION",
            "kind": "point-region",
        },
    }
