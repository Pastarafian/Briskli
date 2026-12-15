/**
 * Briskli 2.0 Pure ImageData Retouching, Color Grading, Histogram & Filter Engine
 * Zero external dependencies. Implements Groups 4, 5, 6 & 7 raster operations on Layer 1.
 */
(() => {
  function clamp8(v) {
    return v < 0 ? 0 : v > 255 ? 255 : v | 0;
  }

  function cloneImageData(img) {
    return new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
  }

  function rgbToHsl(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h = 0;
    let s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r:
          h = (g - b) / d + (g < b ? 6 : 0);
          break;
        case g:
          h = (b - r) / d + 2;
          break;
        default:
          h = (r - g) / d + 4;
          break;
      }
      h /= 6;
    }
    return [h, s, l];
  }

  function hue2rgb(p, q, t) {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  }

  function hslToRgb(h, s, l) {
    if (s === 0) {
      const v = clamp8(l * 255);
      return [v, v, v];
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return [
      clamp8(hue2rgb(p, q, h + 1 / 3) * 255),
      clamp8(hue2rgb(p, q, h) * 255),
      clamp8(hue2rgb(p, q, h - 1 / 3) * 255)
    ];
  }

  function computeHistogram(imgData) {
    const r = new Uint32Array(256);
    const g = new Uint32Array(256);
    const b = new Uint32Array(256);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      r[d[i]] += 1;
      g[d[i + 1]] += 1;
      b[d[i + 2]] += 1;
    }
    return { r, g, b };
  }

  function drawHistogram(canvas, imgData) {
    if (!canvas || !imgData) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const { r, g, b } = computeHistogram(imgData);
    let maxVal = 1;
    for (let i = 1; i < 255; i += 1) {
      if (r[i] > maxVal) maxVal = r[i];
      if (g[i] > maxVal) maxVal = g[i];
      if (b[i] > maxVal) maxVal = b[i];
    }
    const drawChan = (arr, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x < 256; x += 1) {
        const px = (x / 255) * w;
        const py = h - Math.min(1, arr[x] / maxVal) * (h - 4);
        if (x === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    };
    ctx.globalCompositeOperation = 'lighter';
    drawChan(r, 'rgb(255, 110, 110)');
    drawChan(g, 'rgb(74, 232, 138)');
    drawChan(b, 'rgb(103, 212, 252)');
    ctx.globalCompositeOperation = 'source-over';
  }

  function preserveUnmasked(origData, nextData, mask) {
    if (!mask || mask.length !== origData.width * origData.height) return nextData;
    const s = origData.data;
    const d = nextData.data;
    for (let p = 0; p < mask.length; p += 1) {
      if (mask[p]) continue;
      const i = p * 4;
      d[i] = s[i];
      d[i + 1] = s[i + 1];
      d[i + 2] = s[i + 2];
      d[i + 3] = s[i + 3];
    }
    return nextData;
  }

  function applyColorAdjust(imgData, { brightness = 0, contrast = 0, hue = 0, saturation = 0, gamma = 1.0, invert = false }, mask = null) {
    const out = cloneImageData(imgData);
    const d = out.data;
    const validMask = mask && mask.length === imgData.width * imgData.height ? mask : null;
    const cFactor = (259 * (contrast + 255)) / (255 * (259 - contrast));
    const bDelta = brightness * 2.55;
    const invGamma = 1 / Math.max(0.1, gamma);
    const hueShift = hue / 360;
    const satShift = saturation / 100;

    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      if (validMask && !validMask[i >> 2]) continue;
      let r = clamp8(cFactor * (d[i] + bDelta - 128) + 128);
      let g = clamp8(cFactor * (d[i + 1] + bDelta - 128) + 128);
      let b = clamp8(cFactor * (d[i + 2] + bDelta - 128) + 128);

      if (Math.abs(gamma - 1.0) > 0.01) {
        r = clamp8(Math.pow(r / 255, invGamma) * 255);
        g = clamp8(Math.pow(g / 255, invGamma) * 255);
        b = clamp8(Math.pow(b / 255, invGamma) * 255);
      }

      if (hueShift !== 0 || satShift !== 0) {
        const [hh, ss, ll] = rgbToHsl(r, g, b);
        const nh = (hh + hueShift + 1) % 1;
        const ns = Math.max(0, Math.min(1, ss + satShift));
        [r, g, b] = hslToRgb(nh, ns, ll);
      }

      if (invert) {
        r = 255 - r;
        g = 255 - g;
        b = 255 - b;
      }

      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
    }
    return out;
  }

  function convolve3x3(imgData, kernel, factor = 1, bias = 0) {
    const src = imgData.data;
    const w = imgData.width;
    const h = imgData.height;
    const out = cloneImageData(imgData);
    const dst = out.data;

    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const centerIdx = (y * w + x) * 4;
        if (src[centerIdx + 3] === 0) continue;
        let rr = 0;
        let gg = 0;
        let bb = 0;
        for (let ky = -1; ky <= 1; ky += 1) {
          const sy = Math.min(h - 1, Math.max(0, y + ky));
          for (let kx = -1; kx <= 1; kx += 1) {
            const sx = Math.min(w - 1, Math.max(0, x + kx));
            const wt = kernel[(ky + 1) * 3 + (kx + 1)];
            const idx = (sy * w + sx) * 4;
            rr += src[idx] * wt;
            gg += src[idx + 1] * wt;
            bb += src[idx + 2] * wt;
          }
        }
        dst[centerIdx] = clamp8(rr * factor + bias);
        dst[centerIdx + 1] = clamp8(gg * factor + bias);
        dst[centerIdx + 2] = clamp8(bb * factor + bias);
      }
    }
    return out;
  }

  function applyBoxBlur(imgData, radius = 3) {
    const r = Math.max(1, Math.min(18, radius | 0));
    const src = imgData.data;
    const w = imgData.width;
    const h = imgData.height;
    const out = cloneImageData(imgData);
    const dst = out.data;
    const side = r * 2 + 1;

    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const ci = (y * w + x) * 4;
        if (src[ci + 3] === 0) continue;
        let rr = 0;
        let gg = 0;
        let bb = 0;
        let aa = 0;
        let cnt = 0;
        for (let dy = -r; dy <= r; dy += 1) {
          const sy = y + dy;
          if (sy < 0 || sy >= h) continue;
          for (let dx = -r; dx <= r; dx += 1) {
            const sx = x + dx;
            if (sx < 0 || sx >= w) continue;
            const i = (sy * w + sx) * 4;
            rr += src[i];
            gg += src[i + 1];
            bb += src[i + 2];
            aa += src[i + 3];
            cnt += 1;
          }
        }
        dst[ci] = rr / cnt;
        dst[ci + 1] = gg / cnt;
        dst[ci + 2] = bb / cnt;
        dst[ci + 3] = aa / Math.max(1, cnt || side * side);
      }
    }
    return out;
  }

  function applyPixelate(imgData, blockSize = 10) {
    const bs = Math.max(2, Math.min(64, blockSize | 0));
    const w = imgData.width;
    const h = imgData.height;
    const out = cloneImageData(imgData);
    const d = out.data;

    for (let y = 0; y < h; y += bs) {
      for (let x = 0; x < w; x += bs) {
        let rr = 0;
        let gg = 0;
        let bb = 0;
        let aa = 0;
        let cnt = 0;
        for (let dy = 0; dy < bs && y + dy < h; dy += 1) {
          for (let dx = 0; dx < bs && x + dx < w; dx += 1) {
            const i = ((y + dy) * w + (x + dx)) * 4;
            rr += d[i];
            gg += d[i + 1];
            bb += d[i + 2];
            aa += d[i + 3];
            cnt += 1;
          }
        }
        const ar = (rr / cnt) | 0;
        const ag = (gg / cnt) | 0;
        const ab = (bb / cnt) | 0;
        const aaVal = (aa / cnt) | 0;
        for (let dy = 0; dy < bs && y + dy < h; dy += 1) {
          for (let dx = 0; dx < bs && x + dx < w; dx += 1) {
            const i = ((y + dy) * w + (x + dx)) * 4;
            d[i] = ar;
            d[i + 1] = ag;
            d[i + 2] = ab;
            d[i + 3] = aaVal;
          }
        }
      }
    }
    return out;
  }

  function applyFilterPreset(imgData, name, mask = null) {
    const raw = _applyFilterPresetUnmasked(imgData, name);
    return preserveUnmasked(imgData, raw, mask);
  }

  function _applyFilterPresetUnmasked(imgData, name) {
    switch (name) {
      case 'grayscale':
      case 'inkwell': {
        const out = applyColorAdjust(imgData, { saturation: -100, contrast: name === 'inkwell' ? 22 : 0 });
        return out;
      }
      case 'sepia': {
        const out = cloneImageData(imgData);
        const d = out.data;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] === 0) continue;
          const r = d[i];
          const g = d[i + 1];
          const b = d[i + 2];
          d[i] = clamp8(r * 0.393 + g * 0.769 + b * 0.189);
          d[i + 1] = clamp8(r * 0.349 + g * 0.686 + b * 0.168);
          d[i + 2] = clamp8(r * 0.272 + g * 0.534 + b * 0.131);
        }
        return out;
      }
      case 'invert':
        return applyColorAdjust(imgData, { invert: true });
      case 'sharpen':
        return convolve3x3(imgData, [0, -1, 0, -1, 5, -1, 0, -1, 0]);
      case 'box_blur':
        return applyBoxBlur(imgData, 2);
      case 'gaussian_blur':
        return convolve3x3(imgData, [1, 2, 1, 2, 4, 2, 1, 2, 1], 1 / 16);
      case 'mosaic':
        return applyPixelate(imgData, 10);
      case 'oil_paint': {
        const out = cloneImageData(imgData);
        const d = out.data;
        const step = 36;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] === 0) continue;
          d[i] = Math.round(d[i] / step) * step;
          d[i + 1] = Math.round(d[i + 1] / step) * step;
          d[i + 2] = Math.round(d[i + 2] / step) * step;
        }
        return convolve3x3(out, [1, 1, 1, 1, 2, 1, 1, 1, 1], 1 / 10);
      }
      case 'solarize': {
        const out = cloneImageData(imgData);
        const d = out.data;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] === 0) continue;
          if (d[i] > 128) d[i] = 255 - d[i];
          if (d[i + 1] > 128) d[i + 1] = 255 - d[i + 1];
          if (d[i + 2] > 128) d[i + 2] = 255 - d[i + 2];
        }
        return out;
      }
      case 'vignette': {
        const out = cloneImageData(imgData);
        const d = out.data;
        const w = out.width;
        const h = out.height;
        const cx = w / 2;
        const cy = h / 2;
        const maxDist = Math.hypot(cx, cy) || 1;
        for (let y = 0; y < h; y += 1) {
          for (let x = 0; x < w; x += 1) {
            const idx = (y * w + x) * 4;
            if (d[idx + 3] === 0) continue;
            const dist = Math.hypot(x - cx, y - cy) / maxDist;
            const mul = Math.max(0.28, 1 - Math.pow(dist, 1.8) * 0.72);
            d[idx] = clamp8(d[idx] * mul);
            d[idx + 1] = clamp8(d[idx + 1] * mul);
            d[idx + 2] = clamp8(d[idx + 2] * mul);
          }
        }
        return out;
      }
      case 'vintage':
        return applyFilterPreset(applyColorAdjust(imgData, { contrast: 10, saturation: -25 }), 'sepia');
      case 'clarendon':
        return applyColorAdjust(imgData, { contrast: 24, saturation: 28, brightness: 4 });
      case 'gingham':
        return applyColorAdjust(imgData, { brightness: 8, contrast: -12, saturation: -22, hue: -8 });
      case 'lofi':
        return applyFilterPreset(applyColorAdjust(imgData, { contrast: 32, saturation: 35 }), 'vignette');
      case '1977':
        return applyColorAdjust(imgData, { contrast: 14, brightness: 8, hue: -12, saturation: 18 });
      default:
        return imgData;
    }
  }

  function hexToRgba(hex, alpha = 255) {
    const clean = String(hex || '#000000').replace('#', '');
    const full = clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean.padEnd(6, '0');
    return [
      Number.parseInt(full.slice(0, 2), 16) || 0,
      Number.parseInt(full.slice(2, 4), 16) || 0,
      Number.parseInt(full.slice(4, 6), 16) || 0,
      alpha | 0
    ];
  }

  function colorMatch(d, idx, tr, tg, tb, ta, tolSq) {
    const dr = d[idx] - tr;
    const dg = d[idx + 1] - tg;
    const db = d[idx + 2] - tb;
    const da = d[idx + 3] - ta;
    return dr * dr + dg * dg + db * db + da * da <= tolSq;
  }

  function floodSelectMask(imgData, startX, startY, tolerance = 24) {
    const w = imgData.width;
    const h = imgData.height;
    const x0 = Math.max(0, Math.min(w - 1, startX | 0));
    const y0 = Math.max(0, Math.min(h - 1, startY | 0));
    const d = imgData.data;
    const idx0 = (y0 * w + x0) * 4;
    const tr = d[idx0];
    const tg = d[idx0 + 1];
    const tb = d[idx0 + 2];
    const ta = d[idx0 + 3];
    const tolSq = tolerance * tolerance * 4;
    const mask = new Uint8Array(w * h);
    const seen = new Uint8Array(w * h);
    const stack = [x0, y0];
    seen[y0 * w + x0] = 1;
    let minX = x0;
    let minY = y0;
    let maxX = x0;
    let maxY = y0;

    while (stack.length > 0) {
      const y = stack.pop();
      const x = stack.pop();
      const p = y * w + x;
      if (mask[p]) continue;
      const idx = p * 4;
      if (!colorMatch(d, idx, tr, tg, tb, ta, tolSq)) continue;
      mask[p] = 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0 && !seen[p - 1]) { seen[p - 1] = 1; stack.push(x - 1, y); }
      if (x + 1 < w && !seen[p + 1]) { seen[p + 1] = 1; stack.push(x + 1, y); }
      if (y > 0 && !seen[p - w]) { seen[p - w] = 1; stack.push(x, y - 1); }
      if (y + 1 < h && !seen[p + w]) { seen[p + w] = 1; stack.push(x, y + 1); }
    }
    return { mask, bounds: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } };
  }

  function applyFloodFill(sampleData, layer1Data, startX, startY, fillHex, tolerance = 20, alpha = 255) {
    const { mask } = floodSelectMask(sampleData, startX, startY, tolerance);
    const out = cloneImageData(layer1Data);
    const [fr, fg, fb, fa] = hexToRgba(fillHex, alpha);
    const d = out.data;
    for (let p = 0; p < mask.length; p += 1) {
      if (!mask[p]) continue;
      const idx = p * 4;
      d[idx] = fr;
      d[idx + 1] = fg;
      d[idx + 2] = fb;
      d[idx + 3] = fa;
    }
    return out;
  }

  function applyChangeColor(sampleData, layer1Data, startX, startY, newHex, tolerance = 28, alpha = 255, mask = null) {
    const w = sampleData.width;
    const h = sampleData.height;
    const x0 = Math.max(0, Math.min(w - 1, startX | 0));
    const y0 = Math.max(0, Math.min(h - 1, startY | 0));
    const s = sampleData.data;
    const i0 = (y0 * w + x0) * 4;
    const tr = s[i0];
    const tg = s[i0 + 1];
    const tb = s[i0 + 2];
    const ta = s[i0 + 3];
    const [nr, ng, nb, na] = hexToRgba(newHex, alpha);
    const tolSq = tolerance * tolerance * 4;
    const validMask = mask && mask.length === w * h ? mask : null;
    const out = cloneImageData(layer1Data);
    const d = out.data;

    for (let i = 0; i < d.length; i += 4) {
      if (validMask && !validMask[i >> 2]) continue;
      const dr = s[i] - tr;
      const dg = s[i + 1] - tg;
      const db = s[i + 2] - tb;
      const da = s[i + 3] - ta;
      if (dr * dr + dg * dg + db * db + da * da <= tolSq) {
        d[i] = nr;
        d[i + 1] = ng;
        d[i + 2] = nb;
        d[i + 3] = na;
      }
    }
    return out;
  }

  function applyRegionBrushDab(compositeData, dstData, cx, cy, radius, mode) {
    const w = compositeData.width;
    const h = compositeData.height;
    const r = Math.max(4, Math.min(48, radius | 0));
    const x0 = Math.max(0, (cx - r) | 0);
    const y0 = Math.max(0, (cy - r) | 0);
    const x1 = Math.min(w - 1, (cx + r) | 0);
    const y1 = Math.min(h - 1, (cy + r) | 0);
    const rSq = r * r;
    const src = compositeData.data;
    const dst = dstData.data;

    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy > rSq) continue;
        const ci = (y * w + x) * 4;
        if (src[ci + 3] === 0) continue;
        if (mode === 'retouch_desat') {
          const lum = clamp8(src[ci] * 0.299 + src[ci + 1] * 0.587 + src[ci + 2] * 0.114);
          dst[ci] = lum;
          dst[ci + 1] = lum;
          dst[ci + 2] = lum;
          dst[ci + 3] = src[ci + 3];
        } else if (mode === 'retouch_blur') {
          let rr = 0;
          let gg = 0;
          let bb = 0;
          let cnt = 0;
          for (let ky = -2; ky <= 2; ky += 1) {
            const sy = Math.min(h - 1, Math.max(0, y + ky));
            for (let kx = -2; kx <= 2; kx += 1) {
              const sx = Math.min(w - 1, Math.max(0, x + kx));
              const si = (sy * w + sx) * 4;
              rr += src[si];
              gg += src[si + 1];
              bb += src[si + 2];
              cnt += 1;
            }
          }
          dst[ci] = (rr / cnt) | 0;
          dst[ci + 1] = (gg / cnt) | 0;
          dst[ci + 2] = (bb / cnt) | 0;
          dst[ci + 3] = src[ci + 3];
        } else if (mode === 'retouch_sharpen') {
          const k = [0, -1, 0, -1, 5, -1, 0, -1, 0];
          let rr = 0;
          let gg = 0;
          let bb = 0;
          for (let ky = -1; ky <= 1; ky += 1) {
            const sy = Math.min(h - 1, Math.max(0, y + ky));
            for (let kx = -1; kx <= 1; kx += 1) {
              const sx = Math.min(w - 1, Math.max(0, x + kx));
              const wt = k[(ky + 1) * 3 + (kx + 1)];
              const si = (sy * w + sx) * 4;
              rr += src[si] * wt;
              gg += src[si + 1] * wt;
              bb += src[si + 2] * wt;
            }
          }
          dst[ci] = clamp8(rr);
          dst[ci + 1] = clamp8(gg);
          dst[ci + 2] = clamp8(bb);
          dst[ci + 3] = src[ci + 3];
        }
      }
    }
    return { x: x0, y: y0, w: Math.max(1, x1 - x0 + 1), h: Math.max(1, y1 - y0 + 1) };
  }

  function applyRegionBrushEffect(compositeData, layer1Data, cx, cy, radius, mode) {
    const out = cloneImageData(layer1Data);
    applyRegionBrushDab(compositeData, out, cx, cy, radius, mode);
    return out;
  }

  function buildMagicMaskOverlay(mask, width, height) {
    if (!mask || !width || !height || typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(width, height);
    const d = img.data;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const p = y * width + x;
        if (!mask[p]) continue;
        const isEdge =
          x === 0 ||
          y === 0 ||
          x === width - 1 ||
          y === height - 1 ||
          !mask[p - 1] ||
          !mask[p + 1] ||
          !mask[p - width] ||
          !mask[p + width];
        const i = p * 4;
        if (isEdge) {
          const dash = ((x + y) >> 2) & 1;
          d[i] = dash ? 103 : 10;
          d[i + 1] = dash ? 232 : 14;
          d[i + 2] = dash ? 249 : 22;
          d[i + 3] = 245;
        } else {
          d[i] = 103;
          d[i + 1] = 232;
          d[i + 2] = 249;
          d[i + 3] = 36;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  function applyMaskFill(layer1Data, mask, fillHex, alpha = 255) {
    if (!mask) return layer1Data;
    const out = cloneImageData(layer1Data);
    const [fr, fg, fb, fa] = hexToRgba(fillHex, alpha);
    const d = out.data;
    for (let p = 0; p < mask.length; p += 1) {
      if (!mask[p]) continue;
      const idx = p * 4;
      d[idx] = fr;
      d[idx + 1] = fg;
      d[idx + 2] = fb;
      d[idx + 3] = fa;
    }
    return out;
  }

  window.BriskliStudioFilters = {
    drawHistogram,
    applyColorAdjust,
    applyFilterPreset,
    floodSelectMask,
    applyFloodFill,
    applyMaskFill,
    applyChangeColor,
    applyRegionBrushDab,
    applyRegionBrushEffect,
    buildMagicMaskOverlay,
    hexToRgba
  };
})();
