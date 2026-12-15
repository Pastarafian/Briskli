/**
 * Briskli 2.0 Two-Layer Stripped MiniPaint Canvas Engine (zero dependencies)
 * Layer 0: Locked Original Canvas (never overwritten by drawing/annotations)
 * Layer 1: Single Editable Layer (raster strokes/retouch/filters + movable vector objects)
 */
(() => {
  const F = window.BriskliStudioFilters;

  class TwoLayerCanvasEngine {
    constructor(displayCanvas, onStateChange) {
      this.displayCanvas = displayCanvas;
      this.ctx = displayCanvas.getContext('2d', { willReadFrequently: true });
      this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};

      // Immutable original (Layer 0)
      this.layer0 = document.createElement('canvas');
      this.layer0Ctx = this.layer0.getContext('2d', { willReadFrequently: true });

      // Single editable raster buffer (Layer 1 raster plane)
      this.layer1 = document.createElement('canvas');
      this.layer1Ctx = this.layer1.getContext('2d', { willReadFrequently: true });

      // Vector / movable annotations sitting on Layer 1
      this.objects = [];
      this.selectedObjectId = '';
      this.activeMarquee = null; // { x, y, w, h }
      this.magicMask = null; // { mask: Uint8Array, bounds }

      this.width = 960;
      this.height = 540;
      this.zoom = 1;
      this.showGrid = false;
      this.peekOriginal = false;

      // Active tool parameters
      this.tool = 'arrow';
      this.strokeColor = '#ff3b3b';
      this.fillColor = '#22c55e';
      this.fillShape = false;
      this.lineWidth = 4;
      this.opacity = 1;
      this.fontSize = 18;
      this.fontFamily = "'Fragment Mono', 'Oxygen Mono', monospace";
      this.tolerance = 24;
      this.censorMode = 'solid'; // 'solid' | 'pixelate'
      this.cloneSource = null; // { x, y }
      this.cloneStrokeOffset = { dx: 0, dy: 0 };
      this.polygonDraft = []; // [{ x, y }]
      this.hoverPoint = null;
      this.magicMask = null;
      this.magicOverlayCanvas = null;
      this.layer0CutoutMask = null; // Uint8Array | null (non-destructive Layer 0 cutout)
      this.layer0MaskedCanvas = null;
      this.activeMarquee = null;
      this.activeCropHandle = null;
      this.cropDragStart = null;
      this.previewCanvas = null;

      this.undoStack = [];
      this.redoStack = [];
      this.pointerDown = false;
      this.dragStart = null;
      this.lastPt = null;
      this.midPt = null;
      this.activeStrokeId = '';
      this.dragOffset = null;
      this.activeHandle = null;
      this.activeDraftObj = null;
      this._pendingSelectSnap = null;
      this._selectDirty = false;
      this._strokeSourceImageData = null;
      this._strokeSourceCanvas = null;
      this._strokeLayer1Data = null;
      this._brushScratchCanvas = null;
      this._brushBaseLayer1Data = null;

      this.initBlank(960, 540);
      this.bindPointerEvents();
    }

    get cropRect() {
      return this.tool === 'crop' ? this.activeMarquee : null;
    }

    initBlank(w = 960, h = 540) {
      this.width = Math.max(16, w | 0);
      this.height = Math.max(16, h | 0);
      this.layer0.width = this.width;
      this.layer0.height = this.height;
      this.layer1.width = this.width;
      this.layer1.height = this.height;
      this.displayCanvas.width = this.width;
      this.displayCanvas.height = this.height;
      this.layer0Ctx.fillStyle = '#0e1117';
      this.layer0Ctx.fillRect(0, 0, this.width, this.height);
      this.layer1Ctx.clearRect(0, 0, this.width, this.height);
      this.objects = [];
      this.selectedObjectId = '';
      this.activeMarquee = null;
      this.magicMask = null;
      this.magicOverlayCanvas = null;
      this.layer0CutoutMask = null;
      this.layer0MaskedCanvas = null;
      this.polygonDraft = [];
      this.undoStack = [];
      this.redoStack = [];
      this.render();
      this.onStateChange('init');
    }

    loadImageDataUrl(dataUrl) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const w = Math.max(16, img.naturalWidth || img.width || 960);
          const h = Math.max(16, img.naturalHeight || img.height || 540);
          this.width = w;
          this.height = h;
          this.layer0.width = w;
          this.layer0.height = h;
          this.layer1.width = w;
          this.layer1.height = h;
          this.displayCanvas.width = w;
          this.displayCanvas.height = h;
          this.layer0Ctx.clearRect(0, 0, w, h);
          this.layer0Ctx.drawImage(img, 0, 0, w, h);
          this.layer1Ctx.clearRect(0, 0, w, h);
          this.objects = [];
          this.selectedObjectId = '';
          this.activeMarquee = null;
          this.magicMask = null;
          this.magicOverlayCanvas = null;
          this.layer0CutoutMask = null;
          this.layer0MaskedCanvas = null;
          this.polygonDraft = [];
          this.undoStack = [];
          this.redoStack = [];
          this.render();
          this.onStateChange('load');
          resolve({ width: w, height: h });
        };
        img.onerror = () => reject(new Error('Failed loading image into Layer 0'));
        img.src = dataUrl;
      });
    }

    async loadRevisionPair(origDataUrl, layer1DataUrl) {
      await this.loadImageDataUrl(origDataUrl);
      if (layer1DataUrl) {
        await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            this.layer1Ctx.clearRect(0, 0, this.width, this.height);
            this.layer1Ctx.drawImage(img, 0, 0, this.width, this.height);
            resolve();
          };
          img.onerror = () => resolve();
          img.src = layer1DataUrl;
        });
      }
      this.render();
      this.onStateChange('restore');
    }

    _rebuildMaskedLayer0() {
      if (!this.layer0CutoutMask || this.layer0CutoutMask.length !== this.width * this.height) {
        this.layer0MaskedCanvas = null;
        return;
      }
      if (!this.layer0MaskedCanvas) {
        this.layer0MaskedCanvas = document.createElement('canvas');
      }
      this.layer0MaskedCanvas.width = this.width;
      this.layer0MaskedCanvas.height = this.height;
      const mCtx = this.layer0MaskedCanvas.getContext('2d', { willReadFrequently: true });
      mCtx.clearRect(0, 0, this.width, this.height);
      mCtx.drawImage(this.layer0, 0, 0);
      const img = mCtx.getImageData(0, 0, this.width, this.height);
      const d = img.data;
      const mask = this.layer0CutoutMask;
      for (let p = 0; p < mask.length; p += 1) {
        if (mask[p]) d[p * 4 + 3] = 0;
      }
      mCtx.putImageData(img, 0, 0);
    }

    _getVisibleLayer0Canvas() {
      return this.layer0MaskedCanvas || this.layer0;
    }

    captureSnapshot({ includeLayer0 = false } = {}) {
      return {
        width: this.width,
        height: this.height,
        layer0: includeLayer0 ? new Uint8ClampedArray(this.layer0Ctx.getImageData(0, 0, this.width, this.height).data) : null,
        layer1: new Uint8ClampedArray(this.layer1Ctx.getImageData(0, 0, this.width, this.height).data),
        cutout: this.layer0CutoutMask ? new Uint8Array(this.layer0CutoutMask) : null,
        objectsJson: JSON.stringify(this.objects),
        selectedObjectId: this.selectedObjectId
      };
    }

    _snapshotBytes(snap) {
      if (!snap) return 0;
      return (
        (snap.layer1 ? snap.layer1.byteLength : 0) +
        (snap.layer0 ? snap.layer0.byteLength : 0) +
        (snap.cutout ? snap.cutout.byteLength : 0) +
        (snap.objectsJson ? snap.objectsJson.length * 2 : 0)
      );
    }

    _enforceHistoryBudget(activeStack, otherStack) {
      const MAX_ENTRIES = 30;
      const MAX_BYTES = 64 * 1024 * 1024;
      while (activeStack.length > MAX_ENTRIES) {
        activeStack.shift();
      }
      while (otherStack.length > MAX_ENTRIES) {
        otherStack.shift();
      }
      const totalBytes = () =>
        this.undoStack.reduce((sum, s) => sum + this._snapshotBytes(s), 0) +
        this.redoStack.reduce((sum, s) => sum + this._snapshotBytes(s), 0);
      while (totalBytes() > MAX_BYTES && (otherStack.length > 0 || activeStack.length > 1)) {
        if (otherStack.length > 0) {
          otherStack.shift();
        } else if (activeStack.length > 1) {
          activeStack.shift();
        } else {
          break;
        }
      }
    }

    restoreSnapshot(snap) {
      if (!snap) return;
      const sizeChanged = snap.width !== this.width || snap.height !== this.height;
      if (sizeChanged) {
        this.width = snap.width;
        this.height = snap.height;
        this.layer0.width = snap.width;
        this.layer0.height = snap.height;
        this.layer1.width = snap.width;
        this.layer1.height = snap.height;
        this.displayCanvas.width = snap.width;
        this.displayCanvas.height = snap.height;
      }
      if (snap.layer0) {
        const l0Img = new ImageData(new Uint8ClampedArray(snap.layer0), snap.width, snap.height);
        this.layer0Ctx.putImageData(l0Img, 0, 0);
      }
      if (snap.layer1) {
        const l1Img = new ImageData(new Uint8ClampedArray(snap.layer1), snap.width, snap.height);
        this.layer1Ctx.putImageData(l1Img, 0, 0);
      }
      this.layer0CutoutMask = snap.cutout ? new Uint8Array(snap.cutout) : null;
      this._rebuildMaskedLayer0();
      this.objects = JSON.parse(snap.objectsJson || '[]');
      this.selectedObjectId = snap.selectedObjectId || '';
      this.magicMask = null;
      this.magicOverlayCanvas = null;
      if (sizeChanged) this.setZoom(this.zoom);
      this.render();
      this.onStateChange('history');
    }

    pushUndo(opts = {}) {
      const includeLayer0 = typeof opts === 'boolean' ? opts : Boolean(opts.includeLayer0);
      this.undoStack.push(this.captureSnapshot({ includeLayer0 }));
      this.redoStack = [];
      this._enforceHistoryBudget(this.undoStack, this.redoStack);
    }

    undo() {
      if (!this.undoStack.length) return false;
      const prev = this.undoStack.pop();
      const needsLayer0 = Boolean(prev.layer0 || prev.width !== this.width || prev.height !== this.height);
      this.redoStack.push(this.captureSnapshot({ includeLayer0: needsLayer0 }));
      this._enforceHistoryBudget(this.redoStack, this.undoStack);
      this.restoreSnapshot(prev);
      return true;
    }

    redo() {
      if (!this.redoStack.length) return false;
      const next = this.redoStack.pop();
      const needsLayer0 = Boolean(next.layer0 || next.width !== this.width || next.height !== this.height);
      this.undoStack.push(this.captureSnapshot({ includeLayer0: needsLayer0 }));
      this._enforceHistoryBudget(this.undoStack, this.redoStack);
      this.restoreSnapshot(next);
      return true;
    }

    setZoom(nextZoom) {
      this.zoom = Math.max(0.25, Math.min(4.0, Number(nextZoom) || 1));
      this.displayCanvas.style.width = `${Math.round(this.width * this.zoom)}px`;
      this.displayCanvas.style.height = `${Math.round(this.height * this.zoom)}px`;
    }

    fitToContainer(containerEl) {
      if (!containerEl) return this.zoom;
      const availW = Math.max(240, (containerEl.clientWidth || 800) - 32);
      const availH = Math.max(180, (containerEl.clientHeight || 500) - 32);
      const scale = Math.min(1, availW / Math.max(1, this.width), availH / Math.max(1, this.height));
      const clamped = Math.max(0.25, Math.min(2, Math.round(scale * 100) / 100));
      this.setZoom(clamped);
      return clamped;
    }

    getHistoryCounts() {
      return {
        undo: this.undoStack.length,
        redo: this.redoStack.length
      };
    }

    clearGradingPreview() {
      if (!this.previewCanvas) return;
      this.previewCanvas = null;
      this.render();
    }

    setGradingPreview(params) {
      if (!params) {
        this.clearGradingPreview();
        return;
      }
      const mask = this.magicMask?.mask || null;
      const base = this.ensureLayer1OpaqueBaseFromLayer0();
      const graded = F.applyColorAdjust(base, params, mask);
      let out = graded;
      if (mask && mask.length === this.width * this.height) {
        const l1 = this.layer1Ctx.getImageData(0, 0, this.width, this.height);
        const s = graded.data;
        const d = l1.data;
        for (let p = 0; p < mask.length; p += 1) {
          if (!mask[p]) continue;
          const i = p * 4;
          d[i] = s[i];
          d[i + 1] = s[i + 1];
          d[i + 2] = s[i + 2];
          d[i + 3] = s[i + 3];
        }
        out = l1;
      }
      if (!this.previewCanvas) {
        this.previewCanvas = document.createElement('canvas');
      }
      this.previewCanvas.width = this.width;
      this.previewCanvas.height = this.height;
      this.previewCanvas.getContext('2d').putImageData(out, 0, 0);
      this.render();
    }

    canvasPoint(ev) {
      const rect = this.displayCanvas.getBoundingClientRect();
      const sx = this.width / Math.max(1, rect.width);
      const sy = this.height / Math.max(1, rect.height);
      return {
        x: Math.round((ev.clientX - rect.left) * sx),
        y: Math.round((ev.clientY - rect.top) * sy)
      };
    }

    getRasterCompositeImageData() {
      const tmp = document.createElement('canvas');
      tmp.width = this.width;
      tmp.height = this.height;
      const tctx = tmp.getContext('2d', { willReadFrequently: true });
      tctx.drawImage(this._getVisibleLayer0Canvas(), 0, 0);
      tctx.drawImage(this.layer1, 0, 0);
      return tctx.getImageData(0, 0, this.width, this.height);
    }

    getCompositeImageData() {
      const tmp = document.createElement('canvas');
      tmp.width = this.width;
      tmp.height = this.height;
      const tctx = tmp.getContext('2d', { willReadFrequently: true });
      tctx.drawImage(this._getVisibleLayer0Canvas(), 0, 0);
      tctx.drawImage(this.layer1, 0, 0);
      for (const obj of this.objects) {
        this.drawObject(tctx, obj, tmp);
      }
      return tctx.getImageData(0, 0, this.width, this.height);
    }

    ensureLayer1OpaqueBaseFromLayer0() {
      return this.getRasterCompositeImageData();
    }

    _mergeMaskedIntoLayer1(nextImgData, mask) {
      if (!mask || mask.length !== this.width * this.height) {
        this.layer1Ctx.putImageData(nextImgData, 0, 0);
        return;
      }
      const l1 = this.layer1Ctx.getImageData(0, 0, this.width, this.height);
      const s = nextImgData.data;
      const d = l1.data;
      for (let p = 0; p < mask.length; p += 1) {
        if (!mask[p]) continue;
        const i = p * 4;
        d[i] = s[i];
        d[i + 1] = s[i + 1];
        d[i + 2] = s[i + 2];
        d[i + 3] = s[i + 3];
      }
      this.layer1Ctx.putImageData(l1, 0, 0);
    }

    applyColorGrading(params) {
      this.previewCanvas = null;
      this.pushUndo();
      const mask = this.magicMask?.mask || null;
      const base = this.ensureLayer1OpaqueBaseFromLayer0();
      const next = F.applyColorAdjust(base, params, mask);
      this._mergeMaskedIntoLayer1(next, mask);
      this.render();
      this.onStateChange('filter');
    }

    applyFilter(filterName) {
      this.previewCanvas = null;
      this.pushUndo();
      const mask = this.magicMask?.mask || null;
      const base = this.ensureLayer1OpaqueBaseFromLayer0();
      const next = F.applyFilterPreset(base, filterName, mask);
      this._mergeMaskedIntoLayer1(next, mask);
      this.render();
      this.onStateChange('filter');
    }

    measureTextObjectBounds(obj) {
      const fs = obj.fontSize || 18;
      const lines = String(obj.text || '').split(/\r?\n/);
      this.ctx.save();
      this.ctx.font = `700 ${fs}px ${obj.fontFamily || this.fontFamily}`;
      let maxW = 40;
      for (const ln of lines) {
        const w = this.ctx.measureText(ln).width;
        if (w > maxW) maxW = w;
      }
      this.ctx.restore();
      const lineHeight = Math.round(fs * 1.28);
      const boxW = Math.ceil(maxW + 14);
      const boxH = Math.ceil(Math.max(1, lines.length) * lineHeight + 6);
      obj.x2 = obj.x1 + boxW;
      obj.y2 = obj.y1 + boxH;
      return { lines, lineHeight, boxW, boxH };
    }

    getSelectedObject() {
      if (!this.selectedObjectId) return null;
      return this.objects.find((o) => o.id === this.selectedObjectId) || null;
    }

    updateSelectedObjectProps(patch = {}, pushHistory = true) {
      const obj = this.getSelectedObject();
      if (!obj) return null;
      if (pushHistory) this.pushUndo();
      if (typeof patch.color === 'string') obj.color = patch.color;
      if (typeof patch.fillColor === 'string') obj.fillColor = patch.fillColor;
      if (Number.isFinite(patch.lineWidth)) obj.lineWidth = Math.max(1, Math.min(48, patch.lineWidth));
      if (Number.isFinite(patch.opacity)) obj.opacity = Math.max(0.05, Math.min(1, patch.opacity));
      if (Number.isFinite(patch.fontSize)) obj.fontSize = Math.max(8, Math.min(96, patch.fontSize));
      if (typeof patch.text === 'string' && obj.type === 'text') {
        const clean = patch.text.trim();
        if (clean) obj.text = clean;
      }
      if (obj.type === 'text') {
        this.measureTextObjectBounds(obj);
      }
      this.render();
      this.onStateChange('object_props', { object: obj });
      return obj;
    }

    clearMagicMask() {
      this.magicMask = null;
      this.magicOverlayCanvas = null;
      if (this.tool !== 'crop') {
        this.activeMarquee = null;
      }
      this.render();
      this.onStateChange('magic_mask_clear');
    }

    clearCropSelection() {
      this.activeMarquee = null;
      this.activeCropHandle = null;
      this.cropDragStart = null;
      this.render();
      this.onStateChange('crop_clear');
    }

    eraseMagicSelection() {
      if (!this.magicMask?.mask) return false;
      this.pushUndo();
      const mask = this.magicMask.mask;
      if (!this.layer0CutoutMask || this.layer0CutoutMask.length !== this.width * this.height) {
        this.layer0CutoutMask = new Uint8Array(this.width * this.height);
      }
      const d1 = this.layer1Ctx.getImageData(0, 0, this.width, this.height);
      for (let p = 0; p < mask.length; p += 1) {
        if (!mask[p]) continue;
        this.layer0CutoutMask[p] = 1;
        d1.data[p * 4 + 3] = 0;
      }
      this.layer1Ctx.putImageData(d1, 0, 0);
      this._rebuildMaskedLayer0();
      this.magicMask = null;
      this.magicOverlayCanvas = null;
      if (this.tool !== 'crop') {
        this.activeMarquee = null;
      }
      this.render();
      this.onStateChange('magic_erase');
      return true;
    }

    addCensorBoxes(boxes, mode = this.censorMode) {
      if (!Array.isArray(boxes) || !boxes.length) return;
      this.pushUndo();
      for (const b of boxes) {
        const w = Math.max(8, Math.round(b.w || 16));
        const h = Math.max(8, Math.round(b.h || 14));
        const x = Math.max(0, Math.min(this.width - 4, Math.round(b.x || 0)));
        const y = Math.max(0, Math.min(this.height - 4, Math.round(b.y || 0)));
        this.objects.push({
          id: `obj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          type: 'censor',
          mode: mode || 'solid',
          x1: x,
          y1: y,
          x2: x + w,
          y2: y + h,
          label: b.label || 'CENSOR',
          color: '#000000'
        });
      }
      this.render();
      this.onStateChange('censor');
    }

    hasCensorObjects() {
      return this.objects.some((o) => o.type === 'censor');
    }

    deleteSelectedObject() {
      if (!this.selectedObjectId) return false;
      this.pushUndo();
      this.objects = this.objects.filter((o) => o.id !== this.selectedObjectId);
      this.selectedObjectId = '';
      this.render();
      this.onStateChange('delete');
      return true;
    }

    duplicateSelectedObject() {
      if (!this.selectedObjectId) return null;
      const src = this.objects.find((o) => o.id === this.selectedObjectId);
      if (!src) return null;
      this.pushUndo();
      const copy = JSON.parse(JSON.stringify(src));
      copy.id = `obj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      copy.x1 += 16;
      copy.y1 += 16;
      copy.x2 += 16;
      copy.y2 += 16;
      if (Array.isArray(copy.points)) {
        copy.points = copy.points.map((p) => ({ x: p.x + 16, y: p.y + 16 }));
      }
      this.objects.push(copy);
      this.selectedObjectId = copy.id;
      this.render();
      this.onStateChange('duplicate');
      return copy;
    }

    nudgeSelectedObject(dx, dy) {
      if (!this.selectedObjectId) return false;
      const hit = this.objects.find((o) => o.id === this.selectedObjectId);
      if (!hit) return false;
      this.pushUndo();
      hit.x1 += dx;
      hit.x2 += dx;
      hit.y1 += dy;
      hit.y2 += dy;
      if (Array.isArray(hit.points)) {
        hit.points = hit.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      }
      this.render();
      this.onStateChange('nudge');
      return true;
    }

    clearLayer1() {
      this.pushUndo();
      this.layer1Ctx.clearRect(0, 0, this.width, this.height);
      this.objects = [];
      this.selectedObjectId = '';
      this.activeMarquee = null;
      this.magicMask = null;
      this.magicOverlayCanvas = null;
      this.layer0CutoutMask = null;
      this.layer0MaskedCanvas = null;
      this.polygonDraft = [];
      this.render();
      this.onStateChange('clear');
    }

    _transformCutoutMask(oldW, oldH, newW, newH, drawFn) {
      if (!this.layer0CutoutMask || this.layer0CutoutMask.length !== oldW * oldH) {
        this.layer0CutoutMask = null;
        this.layer0MaskedCanvas = null;
        return;
      }
      const src = document.createElement('canvas');
      src.width = oldW;
      src.height = oldH;
      const sCtx = src.getContext('2d');
      const sImg = sCtx.createImageData(oldW, oldH);
      for (let p = 0; p < this.layer0CutoutMask.length; p += 1) {
        if (this.layer0CutoutMask[p]) sImg.data[p * 4 + 3] = 255;
      }
      sCtx.putImageData(sImg, 0, 0);
      const dst = drawFn(src);
      const dData = dst.getContext('2d').getImageData(0, 0, newW, newH).data;
      const nextMask = new Uint8Array(newW * newH);
      let anySet = false;
      for (let p = 0; p < nextMask.length; p += 1) {
        if (dData[p * 4 + 3] >= 128) {
          nextMask[p] = 1;
          anySet = true;
        }
      }
      this.layer0CutoutMask = anySet ? nextMask : null;
    }

    _syncPolygonBounds(o) {
      if (!Array.isArray(o.points) || !o.points.length) return o;
      const xs = o.points.map((p) => p.x);
      const ys = o.points.map((p) => p.y);
      return {
        ...o,
        x1: Math.min(...xs),
        y1: Math.min(...ys),
        x2: Math.max(...xs),
        y2: Math.max(...ys)
      };
    }

    resizeCanvas(newW, newH) {
      const w = Math.max(16, Math.min(4096, newW | 0));
      const h = Math.max(16, Math.min(4096, newH | 0));
      if (!w || !h) return;
      this.pushUndo({ includeLayer0: true });
      const oldW = this.width;
      const oldH = this.height;
      const s0 = this.cloneCanvasScaled(this.layer0, w, h);
      const s1 = this.cloneCanvasScaled(this.layer1, w, h);
      this._transformCutoutMask(oldW, oldH, w, h, (src) => this.cloneCanvasScaled(src, w, h));
      const sx = w / oldW;
      const sy = h / oldH;
      this.width = w;
      this.height = h;
      this.layer0.width = w;
      this.layer0.height = h;
      this.layer1.width = w;
      this.layer1.height = h;
      this.displayCanvas.width = w;
      this.displayCanvas.height = h;
      this.layer0Ctx.drawImage(s0, 0, 0);
      this.layer1Ctx.drawImage(s1, 0, 0);
      this.objects = this.objects.map((o) => {
        if (Array.isArray(o.points)) {
          return this._syncPolygonBounds({
            ...o,
            points: o.points.map((p) => ({ x: Math.round(p.x * sx), y: Math.round(p.y * sy) }))
          });
        }
        return {
          ...o,
          x1: Math.round(o.x1 * sx),
          y1: Math.round(o.y1 * sy),
          x2: Math.round(o.x2 * sx),
          y2: Math.round(o.y2 * sy)
        };
      });
      this._rebuildMaskedLayer0();
      this.magicMask = null;
      this.magicOverlayCanvas = null;
      this.setZoom(this.zoom);
      this.render();
      this.onStateChange('resize');
    }

    cropToRect(rx, ry, rw, rh) {
      const x = Math.max(0, Math.min(this.width - 8, rx | 0));
      const y = Math.max(0, Math.min(this.height - 8, ry | 0));
      const w = Math.max(8, Math.min(this.width - x, rw | 0));
      const h = Math.max(8, Math.min(this.height - y, rh | 0));
      this.pushUndo({ includeLayer0: true });
      const cropCanvas = (src) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        c.getContext('2d').drawImage(src, x, y, w, h, 0, 0, w, h);
        return c;
      };
      const c0 = cropCanvas(this.layer0);
      const c1 = cropCanvas(this.layer1);
      this._transformCutoutMask(this.width, this.height, w, h, cropCanvas);

      this.width = w;
      this.height = h;
      this.layer0.width = w;
      this.layer0.height = h;
      this.layer1.width = w;
      this.layer1.height = h;
      this.displayCanvas.width = w;
      this.displayCanvas.height = h;
      this.layer0Ctx.drawImage(c0, 0, 0);
      this.layer1Ctx.drawImage(c1, 0, 0);
      this.objects = this.objects.map((o) => {
        if (Array.isArray(o.points)) {
          return this._syncPolygonBounds({
            ...o,
            points: o.points.map((p) => ({ x: p.x - x, y: p.y - y }))
          });
        }
        return {
          ...o,
          x1: o.x1 - x,
          y1: o.y1 - y,
          x2: o.x2 - x,
          y2: o.y2 - y
        };
      });
      this._rebuildMaskedLayer0();
      this.activeMarquee = null;
      this.magicMask = null;
      this.magicOverlayCanvas = null;
      this.setZoom(this.zoom);
      this.render();
      this.onStateChange('crop');
    }

    rotate90(cw = true) {
      this.pushUndo({ includeLayer0: true });
      const oldW = this.width;
      const oldH = this.height;
      const nw = oldH;
      const nh = oldW;
      const rot = (src) => {
        const dst = document.createElement('canvas');
        dst.width = nw;
        dst.height = nh;
        const c = dst.getContext('2d');
        c.translate(cw ? nw : 0, cw ? 0 : nh);
        c.rotate(cw ? Math.PI / 2 : -Math.PI / 2);
        c.drawImage(src, 0, 0);
        return dst;
      };
      const r0 = rot(this.layer0);
      const r1 = rot(this.layer1);
      this._transformCutoutMask(oldW, oldH, nw, nh, rot);
      const tx = (x, y) => (cw ? [oldH - y, x] : [y, oldW - x]);
      this.objects = this.objects.map((o) => {
        if (Array.isArray(o.points)) {
          return this._syncPolygonBounds({
            ...o,
            points: o.points.map((p) => {
              const [nx, ny] = tx(p.x, p.y);
              return { x: nx, y: ny };
            })
          });
        }
        const [nx1, ny1] = tx(o.x1, o.y1);
        const [nx2, ny2] = tx(o.x2, o.y2);
        return { ...o, x1: nx1, y1: ny1, x2: nx2, y2: ny2 };
      });
      this.width = nw;
      this.height = nh;
      this.layer0.width = nw;
      this.layer0.height = nh;
      this.layer1.width = nw;
      this.layer1.height = nh;
      this.displayCanvas.width = nw;
      this.displayCanvas.height = nh;
      this.layer0Ctx.drawImage(r0, 0, 0);
      this.layer1Ctx.drawImage(r1, 0, 0);
      this._rebuildMaskedLayer0();
      this.magicMask = null;
      this.magicOverlayCanvas = null;
      this.setZoom(this.zoom);
      this.render();
      this.onStateChange('rotate');
    }

    flip(horizontal = true) {
      this.pushUndo({ includeLayer0: true });
      const flipC = (src) => {
        const dst = document.createElement('canvas');
        dst.width = this.width;
        dst.height = this.height;
        const c = dst.getContext('2d');
        c.translate(horizontal ? this.width : 0, horizontal ? 0 : this.height);
        c.scale(horizontal ? -1 : 1, horizontal ? 1 : -1);
        c.drawImage(src, 0, 0);
        return dst;
      };
      const f0 = flipC(this.layer0);
      const f1 = flipC(this.layer1);
      this._transformCutoutMask(this.width, this.height, this.width, this.height, flipC);
      this.layer0Ctx.clearRect(0, 0, this.width, this.height);
      this.layer0Ctx.drawImage(f0, 0, 0);
      this.layer1Ctx.clearRect(0, 0, this.width, this.height);
      this.layer1Ctx.drawImage(f1, 0, 0);
      this.objects = this.objects.map((o) => {
        if (Array.isArray(o.points)) {
          return this._syncPolygonBounds({
            ...o,
            points: o.points.map((p) => ({
              x: horizontal ? this.width - p.x : p.x,
              y: horizontal ? p.y : this.height - p.y
            }))
          });
        }
        return {
          ...o,
          x1: horizontal ? this.width - o.x1 : o.x1,
          x2: horizontal ? this.width - o.x2 : o.x2,
          y1: horizontal ? o.y1 : this.height - o.y1,
          y2: horizontal ? o.y2 : this.height - o.y2
        };
      });
      this._rebuildMaskedLayer0();
      this.magicMask = null;
      this.magicOverlayCanvas = null;
      this.render();
      this.onStateChange('flip');
    }

    addBorder(px = 12, color = this.strokeColor) {
      const b = Math.max(2, Math.min(128, px | 0));
      this.pushUndo({ includeLayer0: true });
      const oldW = this.width;
      const oldH = this.height;
      const nw = oldW + b * 2;
      const nh = oldH + b * 2;
      const shift = (src, fillBg) => {
        const dst = document.createElement('canvas');
        dst.width = nw;
        dst.height = nh;
        const c = dst.getContext('2d');
        if (fillBg) {
          c.fillStyle = fillBg;
          c.fillRect(0, 0, nw, nh);
        }
        c.drawImage(src, b, b);
        return dst;
      };
      const n0 = shift(this.layer0, color);
      const n1 = shift(this.layer1, null);
      this._transformCutoutMask(oldW, oldH, nw, nh, (src) => shift(src, null));
      this.width = nw;
      this.height = nh;
      this.layer0.width = nw;
      this.layer0.height = nh;
      this.layer1.width = nw;
      this.layer1.height = nh;
      this.displayCanvas.width = nw;
      this.displayCanvas.height = nh;
      this.layer0Ctx.drawImage(n0, 0, 0);
      this.layer1Ctx.drawImage(n1, 0, 0);
      this.objects = this.objects.map((o) => {
        if (Array.isArray(o.points)) {
          return this._syncPolygonBounds({
            ...o,
            points: o.points.map((p) => ({ x: p.x + b, y: p.y + b }))
          });
        }
        return {
          ...o,
          x1: o.x1 + b,
          x2: o.x2 + b,
          y1: o.y1 + b,
          y2: o.y2 + b
        };
      });
      this._rebuildMaskedLayer0();
      this.magicMask = null;
      this.magicOverlayCanvas = null;
      this.setZoom(this.zoom);
      this.render();
      this.onStateChange('border');
    }

    trimUniformEdges() {
      const d = this.layer0Ctx.getImageData(0, 0, this.width, this.height).data;
      const tr = d[0];
      const tg = d[1];
      const tb = d[2];
      const ta = d[3];
      let minX = this.width;
      let minY = this.height;
      let maxX = 0;
      let maxY = 0;
      for (let y = 0; y < this.height; y += 1) {
        for (let x = 0; x < this.width; x += 1) {
          const i = (y * this.width + x) * 4;
          if (
            Math.abs(d[i] - tr) > 12 ||
            Math.abs(d[i + 1] - tg) > 12 ||
            Math.abs(d[i + 2] - tb) > 12 ||
            Math.abs(d[i + 3] - ta) > 12
          ) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX > minX + 8 && maxY > minY + 8) {
        this.cropToRect(minX, minY, maxX - minX + 1, maxY - minY + 1);
      }
    }

    cloneCanvasScaled(src, w, h) {
      const dst = document.createElement('canvas');
      dst.width = w;
      dst.height = h;
      dst.getContext('2d').drawImage(src, 0, 0, w, h);
      return dst;
    }

    getObjectHandles(o) {
      if (!o) return [];
      if (o.type === 'line' || o.type === 'arrow') {
        return [
          { key: 'p1', x: o.x1, y: o.y1 },
          { key: 'p2', x: o.x2, y: o.y2 }
        ];
      }
      if (['rect', 'circle', 'censor'].includes(o.type)) {
        const minX = Math.min(o.x1, o.x2);
        const maxX = Math.max(o.x1, o.x2);
        const minY = Math.min(o.y1, o.y2);
        const maxY = Math.max(o.y1, o.y2);
        return [
          { key: 'nw', x: minX, y: minY },
          { key: 'ne', x: maxX, y: minY },
          { key: 'sw', x: minX, y: maxY },
          { key: 'se', x: maxX, y: maxY }
        ];
      }
      return [];
    }

    hitTestHandle(x, y) {
      if (!this.selectedObjectId) return null;
      const obj = this.objects.find((o) => o.id === this.selectedObjectId);
      if (!obj) return null;
      for (const h of this.getObjectHandles(obj)) {
        if (Math.abs(x - h.x) <= 9 && Math.abs(y - h.y) <= 9) {
          return { obj, handle: h.key };
        }
      }
      return null;
    }

    hitTestObject(x, y) {
      for (let i = this.objects.length - 1; i >= 0; i -= 1) {
        const o = this.objects[i];
        const minX = Math.min(o.x1, o.x2) - 8;
        const maxX = Math.max(o.x1, o.x2) + 8;
        const minY = Math.min(o.y1, o.y2) - 8;
        const maxY = Math.max(o.y1, o.y2) + 8;
        if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
          return o;
        }
      }
      return null;
    }

    getCropHandles(rect = this.activeMarquee) {
      if (!rect) return [];
      return [
        { key: 'nw', x: rect.x, y: rect.y },
        { key: 'ne', x: rect.x + rect.w, y: rect.y },
        { key: 'sw', x: rect.x, y: rect.y + rect.h },
        { key: 'se', x: rect.x + rect.w, y: rect.y + rect.h }
      ];
    }

    hitTestCropHandle(x, y) {
      if (this.tool !== 'crop' || !this.activeMarquee) return '';
      const tol = Math.max(10, 10 / Math.max(0.2, this.zoom));
      for (const h of this.getCropHandles(this.activeMarquee)) {
        if (Math.abs(x - h.x) <= tol && Math.abs(y - h.y) <= tol) {
          return h.key;
        }
      }
      const m = this.activeMarquee;
      if (x >= m.x && x <= m.x + m.w && y >= m.y && y <= m.y + m.h) {
        return 'move';
      }
      return '';
    }

    bindPointerEvents() {
      this.displayCanvas.addEventListener('pointerleave', () => {
        if (this.hoverPoint) {
          this.hoverPoint = null;
          if (!this.pointerDown) this.render();
        }
      });

      this.displayCanvas.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || this.peekOriginal) return;
        const pt = this.canvasPoint(ev);
        this.hoverPoint = pt;
        this.pointerDown = true;
        this.dragStart = pt;
        this.lastPt = pt;
        this.midPt = pt;
        this.activeHandle = null;
        this.activeCropHandle = null;
        this.displayCanvas.setPointerCapture?.(ev.pointerId);

        if (this.tool === 'crop' && this.activeMarquee) {
          const cHit = this.hitTestCropHandle(pt.x, pt.y);
          if (cHit) {
            this.activeCropHandle = cHit;
            this.cropDragStart = {
              x: this.activeMarquee.x,
              y: this.activeMarquee.y,
              w: this.activeMarquee.w,
              h: this.activeMarquee.h,
              pt
            };
            this.render();
            return;
          }
        }

        if (this.tool === 'select') {
          this._pendingSelectSnap = null;
          this._selectDirty = false;
          const handleHit = this.hitTestHandle(pt.x, pt.y);
          if (handleHit) {
            this._pendingSelectSnap = this.captureSnapshot();
            this.activeHandle = handleHit.handle;
            const o = handleHit.obj;
            if (o.type !== 'line' && o.type !== 'arrow') {
              const lx = Math.min(o.x1, o.x2);
              const rx = Math.max(o.x1, o.x2);
              const ty = Math.min(o.y1, o.y2);
              const by = Math.max(o.y1, o.y2);
              o.x1 = lx;
              o.x2 = rx;
              o.y1 = ty;
              o.y2 = by;
            }
            this.dragOffset = null;
            this.render();
            this.onStateChange('select');
            return;
          }
          const hit = this.hitTestObject(pt.x, pt.y);
          this.selectedObjectId = hit ? hit.id : '';
          if (hit) {
            this._pendingSelectSnap = this.captureSnapshot();
            this.dragOffset = { x1: hit.x1 - pt.x, y1: hit.y1 - pt.y, x2: hit.x2 - pt.x, y2: hit.y2 - pt.y };
          }
          this.render();
          this.onStateChange('select');
          return;
        }

        if (this.tool === 'eyedropper') {
          const comp = this.getCompositeImageData();
          const px = Math.max(0, Math.min(this.width - 1, pt.x));
          const py = Math.max(0, Math.min(this.height - 1, pt.y));
          const i = (py * this.width + px) * 4;
          const hex =
            '#' +
            [comp.data[i], comp.data[i + 1], comp.data[i + 2]]
              .map((v) => v.toString(16).padStart(2, '0'))
              .join('');
          this.strokeColor = hex;
          this.onStateChange('eyedropper', { color: hex });
          this.pointerDown = false;
          return;
        }

        if (this.tool === 'point_censor') {
          this.pointerDown = false;
          this.onStateChange('point_censor_click', pt);
          return;
        }

        if (this.tool === 'fill') {
          this.pushUndo();
          const l1 = this.layer1Ctx.getImageData(0, 0, this.width, this.height);
          const px = Math.max(0, Math.min(this.width - 1, pt.x | 0));
          const py = Math.max(0, Math.min(this.height - 1, pt.y | 0));
          const alphaByte = Math.round(Math.max(0.05, Math.min(1, this.opacity ?? 1)) * 255);
          let next;
          if (this.magicMask?.mask && this.magicMask.mask[py * this.width + px]) {
            next = F.applyMaskFill(l1, this.magicMask.mask, this.strokeColor, alphaByte);
          } else {
            const comp = this.getCompositeImageData();
            next = F.applyFloodFill(comp, l1, px, py, this.strokeColor, this.tolerance, alphaByte);
          }
          this.layer1Ctx.putImageData(next, 0, 0);
          this.pointerDown = false;
          this.render();
          this.onStateChange('fill');
          return;
        }

        if (this.tool === 'change_color') {
          this.pushUndo();
          const comp = this.getCompositeImageData();
          const l1 = this.layer1Ctx.getImageData(0, 0, this.width, this.height);
          const alphaByte = Math.round(Math.max(0.05, Math.min(1, this.opacity ?? 1)) * 255);
          const next = F.applyChangeColor(comp, l1, pt.x, pt.y, this.strokeColor, this.tolerance, alphaByte, this.magicMask?.mask || null);
          this.layer1Ctx.putImageData(next, 0, 0);
          this.pointerDown = false;
          this.render();
          this.onStateChange('change_color');
          return;
        }

        if (this.tool === 'magic_wand') {
          const comp = this.getCompositeImageData();
          this.magicMask = F.floodSelectMask(comp, pt.x, pt.y, this.tolerance);
          this.magicOverlayCanvas = F.buildMagicMaskOverlay(this.magicMask.mask, this.width, this.height);
          this.activeMarquee = this.magicMask.bounds;
          this.pointerDown = false;
          this.render();
          this.onStateChange('magic_wand', { bounds: this.magicMask.bounds });
          return;
        }

        if (this.tool === 'clone') {
          if (ev.altKey || !this.cloneSource) {
            this.cloneSource = { x: pt.x, y: pt.y };
            this.pointerDown = false;
            this.render();
            this.onStateChange('clone_source', pt);
            return;
          }
          this.cloneStrokeOffset = {
            dx: this.cloneSource.x - pt.x,
            dy: this.cloneSource.y - pt.y
          };
          this.pushUndo();
          this._beginStrokeSourceSnapshot();
          this.drawBrushDab(pt, pt);
          this.render();
          return;
        }

        if (this.tool === 'text') {
          const existingText = this.hitTestObject(pt.x, pt.y);
          if (existingText && existingText.type === 'text') {
            this.selectedObjectId = existingText.id;
            this.pointerDown = false;
            this.render();
            this.onStateChange('text_edit', { object: existingText });
            return;
          }
          this.pointerDown = false;
          this.onStateChange('text_prompt', pt);
          return;
        }

        if (this.tool === 'polygon') {
          const closeTol = Math.max(10, 10 / Math.max(0.2, this.zoom));
          if (
            this.polygonDraft.length >= 3 &&
            Math.hypot(pt.x - this.polygonDraft[0].x, pt.y - this.polygonDraft[0].y) <= closeTol
          ) {
            this.pointerDown = false;
            this.commitPolygonDraft();
            return;
          }
          this.polygonDraft.push(pt);
          this.pointerDown = false;
          this.render();
          this.onStateChange('polygon_point', { count: this.polygonDraft.length });
          return;
        }

        if (['brush', 'pencil', 'eraser', 'clone', 'retouch_blur', 'retouch_sharpen', 'retouch_desat'].includes(this.tool)) {
          this.pushUndo();
          if (['retouch_blur', 'retouch_sharpen', 'retouch_desat'].includes(this.tool)) {
            this._beginStrokeSourceSnapshot();
          } else if (this.tool === 'brush' && (this.opacity ?? 1) < 0.999) {
            this._beginBrushScratch();
          }
          this.drawBrushDab(pt, pt);
          this.render();
          return;
        }

        if (['arrow', 'line', 'rect', 'circle', 'censor'].includes(this.tool)) {
          this.activeDraftObj = {
            id: `obj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            type: this.tool,
            mode: this.censorMode,
            x1: pt.x,
            y1: pt.y,
            x2: pt.x,
            y2: pt.y,
            color: this.tool === 'censor' ? '#000000' : this.strokeColor,
            fillColor: this.fillShape ? this.fillColor : '',
            lineWidth: this.lineWidth,
            opacity: this.tool === 'censor' ? 1 : this.opacity
          };
          this.render();
        }
      });

      this.displayCanvas.addEventListener('dblclick', (ev) => {
        if (this.tool === 'polygon' && this.polygonDraft.length >= 3) {
          this.commitPolygonDraft();
          return;
        }
        const pt = this.canvasPoint(ev);
        const hit = this.hitTestObject(pt.x, pt.y);
        if (hit && hit.type === 'text') {
          this.selectedObjectId = hit.id;
          this.render();
          this.onStateChange('text_edit', { object: hit });
        }
      });

      this.displayCanvas.addEventListener('pointermove', (ev) => {
        const pt = this.canvasPoint(ev);
        this.hoverPoint = pt;
        if (!this.pointerDown) {
          if (
            ['brush', 'pencil', 'eraser', 'clone', 'retouch_blur', 'retouch_sharpen', 'retouch_desat'].includes(this.tool) ||
            (this.tool === 'polygon' && this.polygonDraft.length > 0)
          ) {
            this.render();
          }
          return;
        }

        if (this.tool === 'crop' && this.activeCropHandle && this.cropDragStart) {
          const s = this.cropDragStart;
          const dx = pt.x - s.pt.x;
          const dy = pt.y - s.pt.y;
          let nx = s.x;
          let ny = s.y;
          let nw = s.w;
          let nh = s.h;
          if (this.activeCropHandle === 'move') {
            nx = Math.max(0, Math.min(this.width - nw, s.x + dx));
            ny = Math.max(0, Math.min(this.height - nh, s.y + dy));
          } else {
            let x1 = s.x;
            let y1 = s.y;
            let x2 = s.x + s.w;
            let y2 = s.y + s.h;
            if (this.activeCropHandle.includes('w')) x1 = Math.max(0, Math.min(x2 - 8, s.x + dx));
            if (this.activeCropHandle.includes('e')) x2 = Math.min(this.width, Math.max(x1 + 8, s.x + s.w + dx));
            if (this.activeCropHandle.includes('n')) y1 = Math.max(0, Math.min(y2 - 8, s.y + dy));
            if (this.activeCropHandle.includes('s')) y2 = Math.min(this.height, Math.max(y1 + 8, s.y + s.h + dy));
            nx = x1;
            ny = y1;
            nw = x2 - x1;
            nh = y2 - y1;
          }
          this.activeMarquee = { x: Math.round(nx), y: Math.round(ny), w: Math.round(nw), h: Math.round(nh) };
          this.render();
          return;
        }

        if (this.tool === 'select' && this.selectedObjectId && this.activeHandle) {
          const hit = this.objects.find((o) => o.id === this.selectedObjectId);
          if (hit) {
            if (!this._selectDirty && this._pendingSelectSnap && (pt.x !== this.lastPt?.x || pt.y !== this.lastPt?.y)) {
              this._selectDirty = true;
              this.undoStack.push(this._pendingSelectSnap);
              this.redoStack = [];
              this._enforceHistoryBudget(this.undoStack, this.redoStack);
              this._pendingSelectSnap = null;
            }
            if (this.activeHandle === 'p1') {
              hit.x1 = pt.x;
              hit.y1 = pt.y;
            } else if (this.activeHandle === 'p2') {
              hit.x2 = pt.x;
              hit.y2 = pt.y;
            } else if (this.activeHandle === 'nw') {
              hit.x1 = pt.x;
              hit.y1 = pt.y;
            } else if (this.activeHandle === 'ne') {
              hit.x2 = pt.x;
              hit.y1 = pt.y;
            } else if (this.activeHandle === 'sw') {
              hit.x1 = pt.x;
              hit.y2 = pt.y;
            } else if (this.activeHandle === 'se') {
              hit.x2 = pt.x;
              hit.y2 = pt.y;
            }
            this.lastPt = pt;
            this.render();
          }
          return;
        }

        if (this.tool === 'select' && this.selectedObjectId && this.dragOffset) {
          const hit = this.objects.find((o) => o.id === this.selectedObjectId);
          if (hit) {
            if (!this._selectDirty && this._pendingSelectSnap && (pt.x !== this.lastPt?.x || pt.y !== this.lastPt?.y)) {
              this._selectDirty = true;
              this.undoStack.push(this._pendingSelectSnap);
              this.redoStack = [];
              this._enforceHistoryBudget(this.undoStack, this.redoStack);
              this._pendingSelectSnap = null;
            }
            hit.x1 = pt.x + this.dragOffset.x1;
            hit.y1 = pt.y + this.dragOffset.y1;
            hit.x2 = pt.x + this.dragOffset.x2;
            hit.y2 = pt.y + this.dragOffset.y2;
            if (Array.isArray(hit.points)) {
              const dx = pt.x - this.lastPt.x;
              const dy = pt.y - this.lastPt.y;
              hit.points = hit.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
            }
            this.lastPt = pt;
            this.render();
          }
          return;
        }

        if (['brush', 'pencil', 'eraser', 'clone', 'retouch_blur', 'retouch_sharpen', 'retouch_desat'].includes(this.tool)) {
          this.drawBrushDab(this.lastPt || pt, pt);
          this.lastPt = pt;
          this.render();
          return;
        }

        if (this.activeDraftObj) {
          let tx = pt.x;
          let ty = pt.y;
          if (ev.shiftKey) {
            const dx = pt.x - this.activeDraftObj.x1;
            const dy = pt.y - this.activeDraftObj.y1;
            if (this.activeDraftObj.type === 'line' || this.activeDraftObj.type === 'arrow') {
              const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
              const dist = Math.hypot(dx, dy);
              tx = Math.round(this.activeDraftObj.x1 + Math.cos(ang) * dist);
              ty = Math.round(this.activeDraftObj.y1 + Math.sin(ang) * dist);
            } else {
              const side = Math.max(Math.abs(dx), Math.abs(dy));
              tx = this.activeDraftObj.x1 + (dx >= 0 ? side : -side);
              ty = this.activeDraftObj.y1 + (dy >= 0 ? side : -side);
            }
          }
          this.activeDraftObj.x2 = tx;
          this.activeDraftObj.y2 = ty;
          this.render();
          return;
        }

        if (['crop', 'gradient'].includes(this.tool) && this.dragStart) {
          this.activeMarquee = {
            x: Math.min(this.dragStart.x, pt.x),
            y: Math.min(this.dragStart.y, pt.y),
            w: Math.abs(pt.x - this.dragStart.x),
            h: Math.abs(pt.y - this.dragStart.y),
            x1: this.dragStart.x,
            y1: this.dragStart.y,
            x2: pt.x,
            y2: pt.y
          };
          this.render();
        }
      });

      const finish = () => {
        if (!this.pointerDown) return;
        this.pointerDown = false;
        this.midPt = null;
        this.activeHandle = null;
        this.activeCropHandle = null;
        this.cropDragStart = null;
        this._pendingSelectSnap = null;
        this._selectDirty = false;
        this._strokeSourceImageData = null;
        this._strokeSourceCanvas = null;
        this._strokeLayer1Data = null;
        this._brushScratchCanvas = null;
        this._brushBaseLayer1Data = null;
        if (this.activeDraftObj) {
          const o = this.activeDraftObj;
          this.activeDraftObj = null;
          if (Math.hypot(o.x2 - o.x1, o.y2 - o.y1) >= 4) {
            this.pushUndo();
            this.objects.push(o);
            this.selectedObjectId = o.id;
          }
          this.render();
          this.onStateChange('object');
        } else if (this.tool === 'gradient' && this.activeMarquee) {
          this.pushUndo();
          const gradCanvas = document.createElement('canvas');
          gradCanvas.width = this.width;
          gradCanvas.height = this.height;
          const gCtx = gradCanvas.getContext('2d');
          const g = gCtx.createLinearGradient(
            this.activeMarquee.x1,
            this.activeMarquee.y1,
            this.activeMarquee.x2,
            this.activeMarquee.y2
          );
          g.addColorStop(0, this.strokeColor);
          g.addColorStop(1, this.fillColor);
          gCtx.fillStyle = g;
          gCtx.fillRect(0, 0, this.width, this.height);
          if (this.magicMask?.mask) {
            const img = gCtx.getImageData(0, 0, this.width, this.height);
            const mask = this.magicMask.mask;
            for (let p = 0; p < mask.length; p += 1) {
              if (!mask[p]) img.data[p * 4 + 3] = 0;
            }
            gCtx.putImageData(img, 0, 0);
          }
          this.layer1Ctx.save();
          this.layer1Ctx.globalAlpha = Math.max(0.05, Math.min(1, this.opacity ?? 1));
          this.layer1Ctx.drawImage(gradCanvas, 0, 0);
          this.layer1Ctx.restore();
          this.activeMarquee = null;
          this.render();
          this.onStateChange('gradient');
        } else if (this.tool === 'crop' && this.activeMarquee) {
          this.render();
          this.onStateChange('crop_marquee', { bounds: this.activeMarquee });
        } else {
          this.render();
          this.onStateChange('stroke');
        }
      };

      window.addEventListener('pointerup', finish);
    }

    commitPolygonDraft() {
      if (this.polygonDraft.length < 3) return;
      this.pushUndo();
      const xs = this.polygonDraft.map((p) => p.x);
      const ys = this.polygonDraft.map((p) => p.y);
      const obj = {
        id: `obj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        type: 'polygon',
        points: [...this.polygonDraft],
        x1: Math.min(...xs),
        y1: Math.min(...ys),
        x2: Math.max(...xs),
        y2: Math.max(...ys),
        color: this.strokeColor,
        fillColor: this.fillShape ? this.fillColor : '',
        lineWidth: this.lineWidth,
        opacity: this.opacity
      };
      this.objects.push(obj);
      this.selectedObjectId = obj.id;
      this.polygonDraft = [];
      this.render();
      this.onStateChange('polygon');
    }

    addTextObject(x, y, text) {
      const clean = String(text || '').trim();
      if (!clean) return;
      this.pushUndo();
      const id = `obj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const obj = {
        id,
        type: 'text',
        x1: x,
        y1: y,
        x2: x + 80,
        y2: y + this.fontSize + 10,
        text: clean,
        color: this.strokeColor,
        fontSize: this.fontSize,
        fontFamily: this.fontFamily,
        opacity: this.opacity
      };
      this.measureTextObjectBounds(obj);
      this.objects.push(obj);
      this.selectedObjectId = id;
      this.render();
      this.onStateChange('text');
    }

    _beginStrokeSourceSnapshot() {
      const comp = this.getRasterCompositeImageData();
      this._strokeSourceImageData = comp;
      const c = document.createElement('canvas');
      c.width = this.width;
      c.height = this.height;
      c.getContext('2d').putImageData(comp, 0, 0);
      this._strokeSourceCanvas = c;
      this._strokeLayer1Data = this.layer1Ctx.getImageData(0, 0, this.width, this.height);
    }

    _beginBrushScratch() {
      this._brushBaseLayer1Data = this.layer1Ctx.getImageData(0, 0, this.width, this.height);
      const c = document.createElement('canvas');
      c.width = this.width;
      c.height = this.height;
      this._brushScratchCanvas = c;
    }

    drawBrushDab(p1, p2) {
      const ctx = this.layer1Ctx;
      if (this.tool === 'eraser') {
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.strokeStyle = 'rgba(0,0,0,1)';
        ctx.lineWidth = Math.max(2, this.lineWidth * 3);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.restore();
        return;
      }

      if (this.tool === 'clone') {
        if (!this.cloneSource) return;
        if (!this._strokeSourceCanvas) this._beginStrokeSourceSnapshot();
        const r = Math.max(4, this.lineWidth * 2);
        const step = Math.max(2, r * 0.35);
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const count = dist <= 0.5 ? 1 : Math.max(1, Math.ceil(dist / step));
        for (let i = 1; i <= count; i += 1) {
          const t = count === 1 ? 1 : i / count;
          const cx = Math.round(p1.x + (p2.x - p1.x) * t);
          const cy = Math.round(p1.y + (p2.y - p1.y) * t);
          const sx = Math.max(r, Math.min(this.width - r, cx + (this.cloneStrokeOffset?.dx || 0)));
          const sy = Math.max(r, Math.min(this.height - r, cy + (this.cloneStrokeOffset?.dy || 0)));
          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.clip();
          ctx.drawImage(this._strokeSourceCanvas, sx - r, sy - r, r * 2, r * 2, cx - r, cy - r, r * 2, r * 2);
          ctx.restore();
        }
        return;
      }

      if (['retouch_blur', 'retouch_sharpen', 'retouch_desat'].includes(this.tool)) {
        if (!this._strokeSourceImageData || !this._strokeLayer1Data) {
          this._beginStrokeSourceSnapshot();
        }
        const radius = Math.max(8, this.lineWidth * 3);
        const step = Math.max(2, radius * 0.35);
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const count = dist <= 0.5 ? 1 : Math.max(1, Math.ceil(dist / step));
        let minX = this.width;
        let minY = this.height;
        let maxX = 0;
        let maxY = 0;
        for (let i = 1; i <= count; i += 1) {
          const t = count === 1 ? 1 : i / count;
          const cx = Math.round(p1.x + (p2.x - p1.x) * t);
          const cy = Math.round(p1.y + (p2.y - p1.y) * t);
          const rect = F.applyRegionBrushDab(
            this._strokeSourceImageData,
            this._strokeLayer1Data,
            cx,
            cy,
            radius,
            this.tool
          );
          if (rect.x < minX) minX = rect.x;
          if (rect.y < minY) minY = rect.y;
          if (rect.x + rect.w > maxX) maxX = rect.x + rect.w;
          if (rect.y + rect.h > maxY) maxY = rect.y + rect.h;
        }
        if (maxX > minX && maxY > minY) {
          ctx.putImageData(this._strokeLayer1Data, 0, 0, minX, minY, maxX - minX, maxY - minY);
        }
        return;
      }

      if (this.tool === 'pencil') {
        ctx.save();
        ctx.globalAlpha = Math.max(0.05, Math.min(1, this.opacity ?? 1));
        ctx.fillStyle = this.strokeColor;
        let x0 = Math.round(p1.x);
        let y0 = Math.round(p1.y);
        const x1 = Math.round(p2.x);
        const y1 = Math.round(p2.y);
        const dx = Math.abs(x1 - x0);
        const dy = -Math.abs(y1 - y0);
        const sx = x0 < x1 ? 1 : -1;
        const sy = y0 < y1 ? 1 : -1;
        let err = dx + dy;
        while (true) {
          ctx.fillRect(x0, y0, 1, 1);
          if (x0 === x1 && y0 === y1) break;
          const e2 = 2 * err;
          if (e2 >= dy) {
            err += dy;
            x0 += sx;
          }
          if (e2 <= dx) {
            err += dx;
            y0 += sy;
          }
        }
        ctx.restore();
        return;
      }

      const alpha = Math.max(0.05, Math.min(1, this.opacity ?? 1));
      const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      const drawTarget = alpha < 0.999 && this._brushScratchCanvas ? this._brushScratchCanvas.getContext('2d') : ctx;
      drawTarget.save();
      drawTarget.globalAlpha = alpha < 0.999 && this._brushScratchCanvas ? 1 : alpha;
      drawTarget.strokeStyle = this.strokeColor;
      drawTarget.lineWidth = Math.max(1, this.lineWidth);
      drawTarget.lineCap = 'round';
      drawTarget.lineJoin = 'round';
      drawTarget.beginPath();
      drawTarget.moveTo(this.midPt ? this.midPt.x : p1.x, this.midPt ? this.midPt.y : p1.y);
      drawTarget.quadraticCurveTo(p1.x, p1.y, mid.x, mid.y);
      drawTarget.stroke();
      drawTarget.restore();
      if (alpha < 0.999 && this._brushScratchCanvas && this._brushBaseLayer1Data) {
        ctx.putImageData(this._brushBaseLayer1Data, 0, 0);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.drawImage(this._brushScratchCanvas, 0, 0);
        ctx.restore();
      }
      this.midPt = mid;
    }

    drawObject(ctx, o, sourceCanvas = this.layer0) {
      ctx.save();
      ctx.globalAlpha = Math.max(0.05, Math.min(1, o.opacity ?? 1));
      ctx.strokeStyle = o.color || '#ff3b3b';
      ctx.lineWidth = Math.max(1, o.lineWidth || 3);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (o.type === 'line' || o.type === 'arrow') {
        ctx.beginPath();
        ctx.moveTo(o.x1, o.y1);
        ctx.lineTo(o.x2, o.y2);
        ctx.stroke();
        if (o.type === 'arrow') {
          const ang = Math.atan2(o.y2 - o.y1, o.x2 - o.x1);
          const head = Math.max(10, ctx.lineWidth * 3.2);
          ctx.beginPath();
          ctx.moveTo(o.x2, o.y2);
          ctx.lineTo(o.x2 - head * Math.cos(ang - Math.PI / 6), o.y2 - head * Math.sin(ang - Math.PI / 6));
          ctx.lineTo(o.x2 - head * Math.cos(ang + Math.PI / 6), o.y2 - head * Math.sin(ang + Math.PI / 6));
          ctx.closePath();
          ctx.fillStyle = o.color || '#ff3b3b';
          ctx.fill();
        }
      } else if (o.type === 'rect') {
        const x = Math.min(o.x1, o.x2);
        const y = Math.min(o.y1, o.y2);
        const w = Math.abs(o.x2 - o.x1);
        const h = Math.abs(o.y2 - o.y1);
        if (o.fillColor) {
          ctx.fillStyle = o.fillColor;
          ctx.fillRect(x, y, w, h);
        }
        ctx.strokeRect(x, y, w, h);
      } else if (o.type === 'circle') {
        const cx = (o.x1 + o.x2) / 2;
        const cy = (o.y1 + o.y2) / 2;
        const rx = Math.max(2, Math.abs(o.x2 - o.x1) / 2);
        const ry = Math.max(2, Math.abs(o.y2 - o.y1) / 2);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        if (o.fillColor) {
          ctx.fillStyle = o.fillColor;
          ctx.fill();
        }
        ctx.stroke();
      } else if (o.type === 'polygon' && Array.isArray(o.points) && o.points.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(o.points[0].x, o.points[0].y);
        for (let i = 1; i < o.points.length; i += 1) {
          ctx.lineTo(o.points[i].x, o.points[i].y);
        }
        ctx.closePath();
        if (o.fillColor) {
          ctx.fillStyle = o.fillColor;
          ctx.fill();
        }
        ctx.stroke();
      } else if (o.type === 'text') {
        const fs = o.fontSize || 18;
        const { lines, lineHeight, boxW, boxH } = this.measureTextObjectBounds(o);
        ctx.font = `700 ${fs}px ${o.fontFamily || "'Fragment Mono', monospace"}`;
        ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(10, 14, 22, 0.82)';
        ctx.fillRect(o.x1, o.y1, boxW, boxH);
        ctx.strokeStyle = o.color || '#38e2f8';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(o.x1, o.y1, boxW, boxH);
        ctx.fillStyle = o.color || '#f8fafc';
        lines.forEach((ln, idx) => {
          ctx.fillText(ln, o.x1 + 7, o.y1 + 4 + idx * lineHeight);
        });
      } else if (o.type === 'censor') {
        const x = Math.min(o.x1, o.x2);
        const y = Math.min(o.y1, o.y2);
        const w = Math.max(8, Math.abs(o.x2 - o.x1));
        const h = Math.max(8, Math.abs(o.y2 - o.y1));
        if (o.mode === 'pixelate') {
          const x0 = Math.max(0, Math.min(this.width, Math.floor(x)));
          const y0 = Math.max(0, Math.min(this.height, Math.floor(y)));
          const x1 = Math.max(0, Math.min(this.width, Math.ceil(x + w)));
          const y1 = Math.max(0, Math.min(this.height, Math.ceil(y + h)));
          const rw = x1 - x0;
          const rh = y1 - y0;
          if (rw >= 1 && rh >= 1) {
            const tmp = document.createElement('canvas');
            tmp.width = rw;
            tmp.height = rh;
            const tCtx = tmp.getContext('2d', { willReadFrequently: true });
            tCtx.drawImage(this._getVisibleLayer0Canvas(), x0, y0, rw, rh, 0, 0, rw, rh);
            tCtx.drawImage(this.layer1, x0, y0, rw, rh, 0, 0, rw, rh);
            const region = tCtx.getImageData(0, 0, rw, rh);
            const pix = F.applyPixelate(region, 10);
            ctx.putImageData(pix, x0, y0);
          }
          ctx.strokeStyle = 'rgb(255, 162, 178)';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x, y, w, h);
        } else {
          ctx.fillStyle = 'rgb(8, 10, 14)';
          ctx.fillRect(x, y, w, h);
          ctx.strokeStyle = 'rgb(255, 162, 178)';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x, y, w, h);
          if (w >= 46 && h >= 14) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(x, y, w, h);
            ctx.clip();
            ctx.fillStyle = 'rgb(255, 162, 178)';
            ctx.font = '700 10px monospace';
            ctx.fillText('REDACTED', x + 4, y + Math.min(h - 3, 12));
            ctx.restore();
          }
        }
      }

      if (o.id && o.id === this.selectedObjectId && !this.peekOriginal) {
        ctx.globalAlpha = 1;
        const minX = Math.min(o.x1, o.x2) - 4;
        const minY = Math.min(o.y1, o.y2) - 4;
        const maxX = Math.max(o.x1, o.x2) + 4;
        const maxY = Math.max(o.y1, o.y2) + 4;
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = 'rgb(103, 232, 249)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(minX, minY, Math.max(12, maxX - minX), Math.max(12, maxY - minY));
        ctx.setLineDash([]);
        for (const h of this.getObjectHandles(o)) {
          ctx.fillStyle = 'rgb(14, 17, 23)';
          ctx.fillRect(h.x - 4, h.y - 4, 8, 8);
          ctx.strokeStyle = 'rgb(103, 232, 249)';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(h.x - 4, h.y - 4, 8, 8);
        }
      }
      ctx.restore();
    }

    render() {
      const ctx = this.ctx;
      ctx.clearRect(0, 0, this.width, this.height);
      const visibleL0 = this.peekOriginal ? this.layer0 : this._getVisibleLayer0Canvas();
      ctx.drawImage(visibleL0, 0, 0);

      if (!this.peekOriginal) {
        if (this.previewCanvas) {
          ctx.drawImage(this.previewCanvas, 0, 0);
        } else {
          ctx.drawImage(this.layer1, 0, 0);
        }
        for (const obj of this.objects) {
          this.drawObject(ctx, obj, visibleL0);
        }
        if (this.activeDraftObj) {
          this.drawObject(ctx, this.activeDraftObj, visibleL0);
        }
        if (this.polygonDraft.length > 0) {
          ctx.save();
          ctx.strokeStyle = this.strokeColor;
          ctx.lineWidth = Math.max(2, this.lineWidth);
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(this.polygonDraft[0].x, this.polygonDraft[0].y);
          for (let i = 1; i < this.polygonDraft.length; i += 1) {
            ctx.lineTo(this.polygonDraft[i].x, this.polygonDraft[i].y);
          }
          if (this.tool === 'polygon' && this.hoverPoint) {
            ctx.lineTo(this.hoverPoint.x, this.hoverPoint.y);
          }
          ctx.stroke();
          ctx.setLineDash([]);
          this.polygonDraft.forEach((p, idx) => {
            ctx.fillStyle = idx === 0 && this.polygonDraft.length >= 3 ? '#59d99b' : '#ffffff';
            ctx.strokeStyle = '#0e1117';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(p.x, p.y, idx === 0 && this.polygonDraft.length >= 3 ? 6 : 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          });
          ctx.restore();
        }
        if (this.magicOverlayCanvas) {
          ctx.drawImage(this.magicOverlayCanvas, 0, 0);
        }
      }

      if (this.tool === 'gradient' && this.pointerDown && this.activeMarquee && !this.peekOriginal) {
        const m = this.activeMarquee;
        ctx.save();
        ctx.strokeStyle = '#e5f2ff';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(m.x1, m.y1);
        ctx.lineTo(m.x2, m.y2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = this.strokeColor;
        ctx.beginPath();
        ctx.arc(m.x1, m.y1, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = this.fillColor;
        ctx.beginPath();
        ctx.arc(m.x2, m.y2, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      } else if (this.tool === 'crop' && this.activeMarquee && !this.peekOriginal) {
        const m = this.activeMarquee;
        ctx.save();
        ctx.fillStyle = 'rgba(4, 7, 12, 0.62)';
        ctx.fillRect(0, 0, this.width, m.y);
        ctx.fillRect(0, m.y + m.h, this.width, Math.max(0, this.height - (m.y + m.h)));
        ctx.fillRect(0, m.y, m.x, m.h);
        ctx.fillRect(m.x + m.w, m.y, Math.max(0, this.width - (m.x + m.w)), m.h);

        ctx.strokeStyle = 'rgba(229, 242, 255, 0.25)';
        ctx.lineWidth = 1;
        for (let k = 1; k <= 2; k += 1) {
          const rx = m.x + (m.w * k) / 3;
          const ry = m.y + (m.h * k) / 3;
          ctx.beginPath();
          ctx.moveTo(rx, m.y);
          ctx.lineTo(rx, m.y + m.h);
          ctx.moveTo(m.x, ry);
          ctx.lineTo(m.x + m.w, ry);
          ctx.stroke();
        }

        ctx.strokeStyle = '#67e8f9';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(m.x, m.y, m.w, m.h);
        ctx.setLineDash([]);
        for (const h of this.getCropHandles(m)) {
          ctx.fillStyle = '#0a0d12';
          ctx.fillRect(h.x - 5, h.y - 5, 10, 10);
          ctx.strokeStyle = '#67e8f9';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(h.x - 5, h.y - 5, 10, 10);
        }
        const pill = `${Math.round(m.w)} x ${Math.round(m.h)}`;
        ctx.font = "700 12px 'Oxygen Mono', monospace";
        const pw = ctx.measureText(pill).width + 14;
        const py = Math.max(4, m.y - 24);
        ctx.fillStyle = '#0a0d12';
        ctx.fillRect(m.x, py, pw, 20);
        ctx.strokeStyle = '#67e8f9';
        ctx.strokeRect(m.x, py, pw, 20);
        ctx.fillStyle = '#67e8f9';
        ctx.textBaseline = 'middle';
        ctx.fillText(pill, m.x + 7, py + 10);
        ctx.restore();
      } else if (this.activeMarquee && !this.peekOriginal && !this.magicOverlayCanvas) {
        ctx.save();
        ctx.strokeStyle = 'rgb(74, 232, 138)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(this.activeMarquee.x, this.activeMarquee.y, this.activeMarquee.w, this.activeMarquee.h);
        ctx.restore();
      }

      if (this.tool === 'clone' && this.cloneSource && !this.peekOriginal) {
        const sx =
          this.pointerDown && this.hoverPoint && this.cloneStrokeOffset
            ? this.hoverPoint.x + this.cloneStrokeOffset.dx
            : this.cloneSource.x;
        const sy =
          this.pointerDown && this.hoverPoint && this.cloneStrokeOffset
            ? this.hoverPoint.y + this.cloneStrokeOffset.dy
            : this.cloneSource.y;
        ctx.save();
        ctx.strokeStyle = '#ffd166';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(sx, sy, Math.max(6, this.lineWidth * 2), 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(sx - 8, sy);
        ctx.lineTo(sx + 8, sy);
        ctx.moveTo(sx, sy - 8);
        ctx.lineTo(sx, sy + 8);
        ctx.stroke();
        ctx.restore();
      }

      if (
        this.hoverPoint &&
        !this.peekOriginal &&
        ['brush', 'pencil', 'eraser', 'clone', 'retouch_blur', 'retouch_sharpen', 'retouch_desat'].includes(this.tool)
      ) {
        const radius =
          this.tool === 'pencil'
            ? 2
            : this.tool === 'eraser'
              ? Math.max(2, this.lineWidth * 1.5)
              : this.tool === 'clone'
                ? Math.max(4, this.lineWidth * 2)
                : this.tool.startsWith('retouch_')
                  ? Math.max(8, this.lineWidth * 3)
                  : Math.max(1.5, this.lineWidth / 2);
        ctx.save();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(this.hoverPoint.x, this.hoverPoint.y, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = '#67e8f9';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(this.hoverPoint.x, this.hoverPoint.y, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      if (this.showGrid) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.lineWidth = 1;
        for (let x = 25; x < this.width; x += 25) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, this.height);
          ctx.stroke();
        }
        for (let y = 25; y < this.height; y += 25) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(this.width, y);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    exportCompactDiffBundle() {
      const originalDataUrl = this.layer0.toDataURL('image/png');
      const visibleL0 = this._getVisibleLayer0Canvas();

      // Render flattened Layer 1 alone (raster + vectors) for non-destructive restore
      const l1Flat = document.createElement('canvas');
      l1Flat.width = this.width;
      l1Flat.height = this.height;
      const l1Ctx = l1Flat.getContext('2d');
      l1Ctx.drawImage(this.layer1, 0, 0);
      for (const obj of this.objects) {
        this.drawObject(l1Ctx, obj, visibleL0);
      }
      const layer1DataUrl = l1Flat.toDataURL('image/png');

      // Render final composite Edited PNG
      const edited = document.createElement('canvas');
      edited.width = this.width;
      edited.height = this.height;
      const eCtx = edited.getContext('2d');
      eCtx.drawImage(visibleL0, 0, 0);
      eCtx.drawImage(l1Flat, 0, 0);
      const editedDataUrl = edited.toDataURL('image/png');

      return {
        originalDataUrl,
        layer1DataUrl,
        editedDataUrl,
        width: this.width,
        height: this.height,
        hasCensorBlocks: this.hasCensorObjects()
      };
    }
  }

  window.BriskliTwoLayerEngine = TwoLayerCanvasEngine;
})();
