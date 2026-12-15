/**
 * Briskli 2.0 Full-Viewport Image Editing & Visual AgentMagick Branding Studio
 * Orchestrates 2-Layer MiniPaint + Pro Keyboard Shortcuts, Project Image Browser,
 * 4 Screenshot Modes, Offline AI Censoring, and Live Visual AgentMagick Branding Suite.
 */
(() => {
  const TOOL_SHORTCUTS = {
    v: 'select',
    a: 'arrow',
    l: 'line',
    r: 'rect',
    o: 'circle',
    p: 'polygon',
    b: 'brush',
    n: 'pencil',
    e: 'eraser',
    t: 'text',
    i: 'eyedropper',
    g: 'fill',
    c: 'crop',
    w: 'magic_wand',
    s: 'clone',
    x: 'censor',
    k: 'point_censor'
  };

  const BRAND_PALETTES = [
    { id: 'obsidian', label: 'Obsidian AAA', dark: '#0a0d12', surface: '#11161f', primary: '#e5f2ff', accent: '#59d99b', secondary: '#ffd166' },
    { id: 'cyber', label: 'Cyber AAA', dark: '#071018', surface: '#0f1b28', primary: '#e0f7ff', accent: '#67e8f9', secondary: '#4ade80' },
    { id: 'emerald', label: 'Emerald AAA', dark: '#07120d', surface: '#0e1d16', primary: '#ecfdf5', accent: '#4ae88a', secondary: '#7dd3fc' },
    { id: 'amber', label: 'Amber AAA', dark: '#120d06', surface: '#1d150a', primary: '#fffbeb', accent: '#fde047', secondary: '#fb923c' },
    { id: 'crimson', label: 'Crimson AAA', dark: '#14080b', surface: '#220e14', primary: '#fff1f2', accent: '#ffa2b2', secondary: '#fde047' },
    { id: 'indigo', label: 'Indigo AAA', dark: '#090d16', surface: '#121826', primary: '#eef2ff', accent: '#a5b4fc', secondary: '#67e8f9' }
  ];

  const TOOL_LABELS = {
    select: 'Select (V)',
    arrow: 'Arrow (A)',
    line: 'Line (L)',
    rect: 'Rect (R)',
    circle: 'Circle (O)',
    polygon: 'Polygon (P)',
    brush: 'Brush (B)',
    pencil: 'Pencil (N)',
    eraser: 'Eraser (E)',
    text: 'Text (T)',
    eyedropper: 'Eyedropper (I)',
    fill: 'Fill (G)',
    gradient: 'Gradient',
    crop: 'Crop (C)',
    magic_wand: 'Magic Wand (W)',
    clone: 'Clone Stamp (S)',
    change_color: 'Color Swap',
    retouch_blur: 'Blur Brush',
    retouch_sharpen: 'Sharpen Brush',
    retouch_desat: 'Desat Brush',
    censor: 'Censor Box (X)',
    point_censor: 'Point Censor (K)'
  };

  function hexToRgb(hex, fallback = '#6366f1') {
    let raw = String(hex || fallback).trim().replace(/^#/, '');
    if (raw.length === 3) raw = raw.replace(/(.)/g, '$1$1');
    if (raw.length !== 6) raw = fallback.replace(/^#/, '');
    const n = Number.parseInt(raw, 16);
    if (Number.isNaN(n)) return [99, 102, 241];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function mixHex(hexA, hexB, t) {
    const [r1, g1, b1] = hexToRgb(hexA);
    const [r2, g2, b2] = hexToRgb(hexB);
    const to2 = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    return `#${to2(r1 + (r2 - r1) * t)}${to2(g1 + (g2 - g1) * t)}${to2(b1 + (b2 - b1) * t)}`;
  }

  function relLum(hex) {
    const rgb = hexToRgb(hex).map((v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  }

  function contrastRatio(hexA, hexB) {
    const a = relLum(hexA);
    const b = relLum(hexB);
    return ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2);
  }

  function inferAssetSurface(relPath) {
    const r = String(relPath || '');
    if (/transparent|light|mono[-_]black/i.test(r) && !/dark|white/i.test(r)) return 'light';
    if (/dark|white/i.test(r)) return 'dark';
    return 'checker';
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function sanitizeSvgFragment(rawSvg) {
    const raw = String(rawSvg || '').trim();
    if (!raw || !/<svg\b/i.test(raw)) return '';
    const cleaned = raw
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
      .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    const m = /<svg\b[^>]*>([\s\S]*)<\/svg>/i.exec(cleaned);
    if (!m || !m[1].trim()) return '';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="440" height="440" x="80" y="80">${m[1]}</svg>`;
  }

  function initialsFromName(name) {
    const parts = String(name || 'Brand').trim().split(/[^A-Za-z0-9]+/).filter(Boolean);
    if (!parts.length) return 'AM';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  window.createBriskliStudio = function createBriskliStudio(ctx) {
    const $ = (id) => document.getElementById(id);
    const { apiGet, apiPost, showToast, openSendDrawer, loadDocument, getContextState } = ctx;

    const ui = {
      studioView: $('studio-view'),
      studioHeaderRight: document.querySelector('.studio-header-right'),
      btnStudioBack: $('btn-studio-back'),
      subtabPaint: $('studio-subtab-paint'),
      subtabBranding: $('studio-subtab-branding'),
      paintPane: $('studio-paint-pane'),
      brandingPane: $('studio-branding-pane'),
      canvasStage: $('studio-canvas-stage'),
      canvas: $('studio-canvas'),
      layerTitle: $('studio-source-title'),
      dimPill: $('studio-dim-pill'),
      peekBtn: $('btn-peek-original'),
      undoBtn: $('btn-studio-undo'),
      undoLabel: $('studio-undo-label'),
      redoBtn: $('btn-studio-redo'),
      redoLabel: $('studio-redo-label'),
      dupBtn: $('btn-studio-dup'),
      copyImgBtn: $('btn-studio-copy-img'),
      gridBtn: $('btn-studio-grid'),
      zoomSelect: $('studio-zoom'),
      clearLayer1Btn: $('btn-clear-layer1'),
      delObjBtn: $('btn-delete-selected'),
      shortcutsBtn: $('btn-studio-shortcuts'),
      shortcutsPopover: $('studio-shortcuts-popover'),
      colorPrimary: $('studio-color-primary'),
      colorFill: $('studio-color-fill'),
      swapColorsBtn: $('btn-swap-colors'),
      fillToggle: $('studio-fill-toggle'),
      strokeSize: $('studio-stroke-size'),
      strokeSizeVal: $('studio-stroke-size-val'),
      opacityInput: $('studio-opacity'),
      opacityVal: $('studio-opacity-val'),
      toleranceInput: $('studio-tolerance'),
      toleranceVal: $('studio-tolerance-val'),
      fontSizeInput: $('studio-font-size'),
      censorModeSelect: $('studio-censor-mode'),
      cropApplyBtn: $('btn-apply-crop'),
      cloneHint: $('studio-clone-hint'),
      // Context Bar controls
      contextBar: $('studio-context-bar'),
      ctxGroups: document.querySelectorAll('[data-ctx-group]'),
      ctxActiveBadge: $('ctx-active-tool-badge'),
      ctxColorPrimary: $('ctx-color-primary'),
      ctxColorFill: $('ctx-color-fill'),
      ctxFillToggle: $('ctx-fill-toggle'),
      ctxStrokeSize: $('ctx-stroke-size'),
      ctxStrokeSizeVal: $('ctx-stroke-size-val'),
      ctxOpacity: $('ctx-opacity'),
      ctxOpacityVal: $('ctx-opacity-val'),
      ctxSelectedBadge: $('ctx-selected-badge'),
      ctxEditTextBtn: $('btn-ctx-edit-text'),
      ctxDupBtn: $('btn-ctx-dup'),
      ctxDelBtn: $('btn-ctx-del'),
      ctxCropDim: $('ctx-crop-dim'),
      ctxCropApplyBtn: $('btn-ctx-crop-apply'),
      ctxCropCancelBtn: $('btn-ctx-crop-cancel'),
      ctxWandBounds: $('ctx-wand-bounds'),
      ctxTolerance: $('ctx-tolerance'),
      ctxToleranceVal: $('ctx-tolerance-val'),
      ctxWandFillBtn: $('btn-ctx-wand-fill'),
      ctxWandEraseBtn: $('btn-ctx-wand-erase'),
      ctxWandClearBtn: $('btn-ctx-wand-clear'),
      ctxCloneSource: $('ctx-clone-source'),
      ctxCloneResetBtn: $('btn-ctx-clone-reset'),
      ctxPolyCount: $('ctx-poly-count'),
      ctxPolyCloseBtn: $('btn-ctx-poly-close'),
      ctxPolyCancelBtn: $('btn-ctx-poly-cancel'),
      ctxCensorMode: $('ctx-censor-mode'),
      ctxCensorSensitivity: $('ctx-censor-sensitivity'),
      ctxAutoCensorBtn: $('btn-ctx-auto-censor'),
      ctxFontSize: $('ctx-font-size'),
      ctxFontSizeVal: $('ctx-font-size-val'),
      textInputWrap: $('studio-text-prompt-wrap'),
      textInput: $('studio-text-prompt-input'),
      textOkBtn: $('btn-text-prompt-ok'),
      textCancelBtn: $('btn-text-prompt-cancel'),
      autoCensorBtn: $('btn-auto-censor'),
      censorWarnBar: $('studio-censor-warn'),
      brandRedlinePill: $('studio-brand-redline-pill'),
      attachBrandRedlineBtn: $('btn-attach-brand-redline'),
      commentInput: $('studio-comment-input'),
      saveRevBtn: $('btn-save-revision'),
      sendImageBtn: $('btn-send-image-agent'),
      exportProjBtn: $('btn-export-project-img'),
      uploadImgInput: $('studio-upload-file'),
      uploadImgBtn: $('btn-studio-load-file'),
      histogram: $('studio-histogram'),
      brightInput: $('grade-brightness'),
      contrastInput: $('grade-contrast'),
      hueInput: $('grade-hue'),
      satInput: $('grade-saturation'),
      gammaInput: $('grade-gamma'),
      invertCheck: $('grade-invert'),
      applyGradeBtn: $('btn-apply-grading'),
      resetGradeBtn: $('btn-reset-grading'),
      resizeW: $('geom-width'),
      resizeH: $('geom-height'),
      resizeBtn: $('btn-geom-resize'),
      borderPx: $('geom-border-px'),
      borderBtn: $('btn-geom-border'),
      rotCwBtn: $('btn-geom-rot-cw'),
      rotCcwBtn: $('btn-geom-rot-ccw'),
      flipHBtn: $('btn-geom-flip-h'),
      flipVBtn: $('btn-geom-flip-v'),
      trimBtn: $('btn-geom-trim'),
      projTree: $('studio-project-images-list'),
      refreshProjBtn: $('btn-refresh-proj-images'),
      revList: $('studio-revisions-list'),
      pruneBlobsBtn: $('btn-prune-vault-blobs'),
      revFilterBtns: document.querySelectorAll('[data-rev-filter]'),
      inspTabs: document.querySelectorAll('[data-insp-tab]'),
      inspPanes: document.querySelectorAll('[data-insp-pane]'),
      // Comments-Style Brand Brief & Per-Asset Revision Composer controls
      brandDirLabel: $('brand-discovered-dir'),
      brandGeneratorPill: $('brand-generator-pill'),
      brandRefreshBtn: $('btn-brand-refresh'),
      brandSaveBriefBtn: $('btn-brand-save-brief'),
      brandNameInput: $('brand-name-input'),
      brandTaglineInput: $('brand-tagline-input'),
      brandBadgeInput: $('brand-badge-input'),
      brandDirectionInput: $('brand-direction-input'),
      brandPaletteGrid: $('brand-palette-presets'),
      brandCanvasInput: $('brand-canvas-color'),
      brandPrimaryInput: $('brand-primary-color'),
      brandAccentInput: $('brand-accent-color'),
      brandSecondaryInput: $('brand-secondary-color'),
      brandSurfaceInput: $('brand-surface-color'),
      brandAaaPill: $('brand-aaa-pill'),
      brandContrastList: $('brand-contrast-list'),
      brandSketchNewBtn: $('btn-brand-sketch-new'),
      brandEditSketchBtn: $('btn-brand-edit-sketch'),
      brandUploadRefBtn: $('btn-brand-upload-ref'),
      brandUploadRefFile: $('brand-upload-ref-file'),
      brandClearSketchBtn: $('btn-brand-clear-sketch'),
      brandSketchPreview: $('brand-sketch-preview'),
      // Lightbox Modal
      lightboxBg: $('asset-lightbox-bg'),
      lightboxTitle: $('lightbox-title'),
      lightboxMeta: $('lightbox-meta'),
      lightboxStage: $('lightbox-stage'),
      lightboxImg: $('lightbox-img'),
      lightboxCloseBtn: $('btn-lightbox-close'),
      lightboxPrevBtn: $('btn-lightbox-prev'),
      lightboxNextBtn: $('btn-lightbox-next'),
      lightboxBgBtns: document.querySelectorAll('[data-lb-bg]'),
      lightboxZoomBtns: document.querySelectorAll('[data-lb-zoom]'),
      lightboxCommentInput: $('lightbox-comment-input'),
      lightboxAddCommentBtn: $('btn-lightbox-add-comment'),
      lightboxRedlineBtn: $('btn-lightbox-redline'),
      lightboxDownloadLink: $('link-lightbox-download'),
      lightboxNotesThread: $('lightbox-notes-thread'),
      brandFallbackControls: $('brand-fallback-controls'),
      brandFallbackShape: $('brand-fallback-shape'),
      brandFallbackRadius: $('brand-fallback-radius'),
      brandFallbackRadiusVal: $('brand-fallback-radius-val'),
      brandSendPromptBtn: $('btn-brand-send-prompt'),
      brandCompileBtn: $('btn-brand-compile'),
      brandFreeVramBtn: $('btn-brand-free-vram'),
      brandOpenDossierBtn: $('btn-brand-open-dossier'),
      brandSendOpenBtn: $('btn-brand-send-open'),
      brandNoteFilterBtns: document.querySelectorAll('[data-brand-note-filter]'),
      brandNoteTargetLabel: $('brand-note-target-label'),
      brandCancelTargetBtn: $('btn-brand-cancel-target'),
      brandGeneralNoteInput: $('brand-general-note-input'),
      brandAddNoteBtn: $('btn-brand-add-note'),
      brandNotesList: $('brand-notes-list'),
      brandNoteCount: $('brand-note-count'),
      brandSvgPreview: $('brand-svg-preview'),
      brandScrollBody: $('branding-scroll-body'),
      brandSecBtns: document.querySelectorAll('[data-brand-sec]'),
      brandSecPanes: document.querySelectorAll('[data-brand-sec-pane]'),
      brandTabAssetCount: $('brand-tab-asset-count'),
      brandTabNoteCount: $('brand-tab-note-count'),
      brandAssetsGrid: $('brand-assets-grid'),
      brandAssetCount: $('brand-asset-count'),
      brandCatBtns: document.querySelectorAll('[data-brand-cat]')
    };

    const studioState = {
      isOpen: false,
      activeSubtab: 'paint',
      activeInspTab: 'grade',
      revFilter: 'open',
      sourceType: 'blank',
      sourceRel: '',
      title: 'Canvas Layer 0',
      parentId: '',
      pendingTextPos: null,
      editingTextId: '',
      projectImages: [],
      revisions: [],
      brandCat: 'all',
      brandSection: 'brief',
      brandNoteFilter: 'open',
      brandNoteTarget: { rel: '', label: 'Suite Overview' },
      brandRedlineMode: { active: false, kind: '', assetRel: '', assetLabel: '' },
      brandingOutDir: 'branding',
      brandingHasGeneratePy: false,
      brandingDossierDoc: '',
      brandingPreviewSvg: '',
      brandingAssets: [],
      brandingFilteredAssets: [],
      lightboxItems: [],
      lightboxIndex: 0,
      lightboxBg: 'checker',
      lightboxZoom: 'fit',
      activeLightboxBlobUrl: '',
      brandingNotes: [],
      brandFallbackShape: 'prism',
      brandFallbackRadius: 140,
      brandBrief: {
        brandName: 'Briskli',
        tagline: 'VECTOR-TO-RASTER WORKBENCH',
        badge: 'PRODUCTION SUITE',
        direction: '',
        backgroundHex: '#0A0D12',
        primaryHex: '#E5F2FF',
        accentHex: '#59D99B',
        secondaryHex: '#FFD166',
        surfaceHex: '#11161F',
        outDir: 'branding',
        sketchHash: '',
        sketchPath: ''
      }
    };

    let engine = null;

    function queryCtx() {
      const s = getContextState();
      const q = new URLSearchParams();
      if (s.workspaceUri || s.workspaceRoot) q.set('workspaceUri', s.workspaceUri || s.workspaceRoot);
      if (s.convId) q.set('conversationId', s.convId);
      if (s.port) q.set('port', s.port);
      return q;
    }

    function syncHistoryButtons() {
      if (!engine) return;
      const counts = engine.getHistoryCounts();
      if (ui.undoBtn) {
        if (ui.undoLabel) ui.undoLabel.textContent = `Undo (${counts.undo})`;
        ui.undoBtn.disabled = counts.undo === 0;
      }
      if (ui.redoBtn) {
        if (ui.redoLabel) ui.redoLabel.textContent = `Redo (${counts.redo})`;
        ui.redoBtn.disabled = counts.redo === 0;
      }
    }

    function syncZoomSelect(isFit = false) {
      if (!ui.zoomSelect || !engine) return;
      if (isFit) {
        ui.zoomSelect.value = 'fit';
        return;
      }
      const z = Number(engine.zoom) || 1;
      const opts = Array.from(ui.zoomSelect.options);
      const exact = opts.find((o) => o.value !== 'fit' && !o.dataset.customZoom && Math.abs(Number(o.value) - z) < 0.005);
      let customOpt = opts.find((o) => o.dataset.customZoom === '1');
      if (exact) {
        if (customOpt) customOpt.remove();
        ui.zoomSelect.value = exact.value;
      } else {
        if (!customOpt) {
          customOpt = document.createElement('option');
          customOpt.dataset.customZoom = '1';
          ui.zoomSelect.appendChild(customOpt);
        }
        customOpt.value = String(z);
        customOpt.textContent = `${Math.round(z * 100)}%`;
        ui.zoomSelect.value = customOpt.value;
      }
    }

    function syncPaintControlsFromState(selObj = null) {
      if (!engine) return;
      const useSel = engine.tool === 'select' && selObj ? selObj : null;
      const stroke = useSel?.color || engine.strokeColor || '#ff3b3b';
      const fill = useSel?.fillColor || engine.fillColor || '#22c55e';
      const fillOn = useSel ? Boolean(useSel.fillColor) : Boolean(engine.fillShape);
      const size = useSel?.lineWidth || engine.lineWidth || 4;
      const opPct = Math.round((useSel?.opacity ?? engine.opacity ?? 1) * 100);
      const fSize = useSel?.fontSize || engine.fontSize || 18;

      if (ui.colorPrimary) ui.colorPrimary.value = stroke;
      if (ui.ctxColorPrimary) ui.ctxColorPrimary.value = stroke;
      if (ui.colorFill) ui.colorFill.value = fill;
      if (ui.ctxColorFill) ui.ctxColorFill.value = fill;
      if (ui.fillToggle) ui.fillToggle.checked = fillOn;
      if (ui.ctxFillToggle) ui.ctxFillToggle.checked = fillOn;
      if (ui.strokeSize) ui.strokeSize.value = String(size);
      if (ui.ctxStrokeSize) ui.ctxStrokeSize.value = String(size);
      if (ui.strokeSizeVal) ui.strokeSizeVal.textContent = `${size}px`;
      if (ui.ctxStrokeSizeVal) ui.ctxStrokeSizeVal.textContent = `${size}px`;
      if (ui.opacityInput) ui.opacityInput.value = String(opPct);
      if (ui.ctxOpacity) ui.ctxOpacity.value = String(opPct);
      if (ui.opacityVal) ui.opacityVal.textContent = `${opPct}%`;
      if (ui.ctxOpacityVal) ui.ctxOpacityVal.textContent = `${opPct}%`;
      if (ui.toleranceInput) ui.toleranceInput.value = String(engine.tolerance);
      if (ui.ctxTolerance) ui.ctxTolerance.value = String(engine.tolerance);
      if (ui.toleranceVal) ui.toleranceVal.textContent = String(engine.tolerance);
      if (ui.ctxToleranceVal) ui.ctxToleranceVal.textContent = String(engine.tolerance);
      if (ui.fontSizeInput) ui.fontSizeInput.value = String(fSize);
      if (ui.ctxFontSize) ui.ctxFontSize.value = String(fSize);
      if (ui.ctxFontSizeVal) ui.ctxFontSizeVal.textContent = `${fSize}px`;
      if (ui.censorModeSelect) ui.censorModeSelect.value = engine.censorMode || 'solid';
      if (ui.ctxCensorMode) ui.ctxCensorMode.value = engine.censorMode || 'solid';
    }

    function syncContextBar() {
      if (!engine || !ui.contextBar) return;
      const tool = engine.tool;
      const selObj = engine.getSelectedObject?.() || null;
      if (ui.ctxActiveBadge) {
        ui.ctxActiveBadge.textContent = TOOL_LABELS[tool] || tool;
      }

      const showGroups = new Set(['always']);
      if (tool === 'select' || selObj) showGroups.add('select');
      if (tool === 'crop') showGroups.add('crop');
      if (tool === 'magic_wand' || engine.magicMask) showGroups.add('magic_wand');
      if (tool === 'clone') showGroups.add('clone');
      if (tool === 'polygon') showGroups.add('polygon');
      if (tool === 'censor' || tool === 'point_censor') showGroups.add('censor');
      if (tool === 'text' || selObj?.type === 'text') showGroups.add('text');

      ui.ctxGroups?.forEach((grp) => {
        const name = grp.dataset.ctxGroup;
        grp.classList.toggle('hidden', !showGroups.has(name));
      });

      if (ui.ctxSelectedBadge) {
        ui.ctxSelectedBadge.textContent = selObj
          ? `Selected: ${selObj.type.toUpperCase()}${selObj.type === 'text' ? ` "${String(selObj.text || '').slice(0, 14)}"` : ''}`
          : 'No object selected';
      }
      ui.ctxEditTextBtn?.classList.toggle('hidden', selObj?.type !== 'text');
      if (ui.ctxDupBtn) ui.ctxDupBtn.disabled = !selObj;
      if (ui.ctxDelBtn) ui.ctxDelBtn.disabled = !selObj;

      if (ui.ctxCropDim) {
        ui.ctxCropDim.textContent =
          engine.activeMarquee && tool === 'crop'
            ? `${Math.round(engine.activeMarquee.w)} x ${Math.round(engine.activeMarquee.h)} px`
            : 'Drag crop box on canvas';
      }
      if (ui.ctxWandBounds) {
        ui.ctxWandBounds.textContent = engine.magicMask?.bounds
          ? `Mask ${engine.magicMask.bounds.w}x${engine.magicMask.bounds.h}px`
          : 'Click canvas region';
      }
      if (ui.ctxCloneSource) {
        ui.ctxCloneSource.textContent = engine.cloneSource
          ? `Source (${engine.cloneSource.x}, ${engine.cloneSource.y})`
          : 'Click canvas to set source';
      }
      if (ui.ctxPolyCount) {
        ui.ctxPolyCount.textContent = `${engine.polygonDraft?.length || 0} pts`;
      }

      syncPaintControlsFromState(selObj);
    }

    function refreshMetaAndHistogram(reason) {
      if (!engine) return;
      ui.dimPill.textContent = `${engine.width}x${engine.height}px (${Math.round(engine.zoom * 100)}%)`;
      if (ui.resizeW) ui.resizeW.value = String(engine.width);
      if (ui.resizeH) ui.resizeH.value = String(engine.height);
      const hasCensor = engine.hasCensorObjects();
      ui.censorWarnBar?.classList.toggle('hidden', !hasCensor);
      if (window.BriskliStudioFilters?.drawHistogram && ui.histogram) {
        const comp = engine.getCompositeImageData();
        window.BriskliStudioFilters.drawHistogram(ui.histogram, comp);
      }
      const cropReady = engine.tool === 'crop' && engine.activeMarquee && engine.activeMarquee.w >= 8 && engine.activeMarquee.h >= 8;
      ui.cropApplyBtn?.classList.toggle('hidden', !cropReady);
      syncHistoryButtons();
      syncContextBar();
      if (reason === 'load' && ui.canvasStage) {
        const fitted = engine.fitToContainer(ui.canvasStage);
        ui.dimPill.textContent = `${engine.width}x${engine.height}px (${Math.round(fitted * 100)}%)`;
        syncZoomSelect(true);
      }
    }

    function openTextEditPrompt(obj) {
      if (!obj || obj.type !== 'text') return;
      studioState.editingTextId = obj.id;
      studioState.pendingTextPos = { x: obj.x1, y: obj.y1 };
      if (ui.textOkBtn) ui.textOkBtn.textContent = 'Update Text';
      ui.textInputWrap?.classList.remove('hidden');
      ui.textInput.value = obj.text || '';
      ui.textInput.focus();
      ui.textInput.select?.();
    }

    engine = new window.BriskliTwoLayerEngine(ui.canvas, (reason, detail) => {
      if (reason === 'eyedropper' && detail?.color) {
        showToast(`Sampled color ${detail.color}`);
      } else if (reason === 'clone_source') {
        showToast(`Clone source set (${detail.x}, ${detail.y})`);
      } else if (reason === 'text_prompt') {
        studioState.editingTextId = '';
        studioState.pendingTextPos = detail;
        if (ui.textOkBtn) ui.textOkBtn.textContent = 'Place Text';
        ui.textInputWrap?.classList.remove('hidden');
        ui.textInput.value = '';
        ui.textInput.focus();
      } else if (reason === 'text_edit' && detail?.object) {
        openTextEditPrompt(detail.object);
      } else if (reason === 'polygon_point') {
        showToast(`Polygon vertex #${detail.count} (click 1st vertex or Enter to close)`);
      } else if (reason === 'point_censor_click') {
        runPointCensor(detail.x, detail.y);
      } else if (reason === 'magic_wand') {
        showToast(`Magic Wand selected ${detail.bounds.w}x${detail.bounds.h}px mask`);
      }
      refreshMetaAndHistogram(reason);
    });

    function setActiveTool(toolName) {
      engine.tool = toolName;
      document.querySelectorAll('[data-studio-tool]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.studioTool === toolName);
      });
      ui.cloneHint?.classList.toggle('hidden', toolName !== 'clone');
      if (toolName !== 'polygon') engine.polygonDraft = [];
      refreshMetaAndHistogram();
    }

    document.querySelectorAll('[data-studio-tool]').forEach((btn) => {
      btn.addEventListener('click', () => setActiveTool(btn.dataset.studioTool));
    });

    function switchSubtab(tab) {
      studioState.activeSubtab = tab === 'branding' ? 'branding' : 'paint';
      const isBrand = studioState.activeSubtab === 'branding';
      ui.subtabPaint?.classList.toggle('active', !isBrand);
      ui.subtabBranding?.classList.toggle('active', isBrand);
      ui.paintPane?.classList.toggle('hidden', isBrand);
      ui.brandingPane?.classList.toggle('hidden', !isBrand);
      ui.studioHeaderRight?.classList.toggle('hidden', isBrand);
      ui.layerTitle?.classList.toggle('hidden', isBrand);
      ui.dimPill?.classList.toggle('hidden', isBrand);
      if (isBrand) {
        ui.shortcutsPopover?.classList.add('hidden');
        discoverBranding();
      } else {
        syncBrandRedlineBanner();
      }
    }

    function openStudio({ subtab = 'paint', inspectorTab = null } = {}) {
      studioState.isOpen = true;
      ui.studioView.classList.remove('hidden');
      $('doc-wrap')?.classList.add('hidden');
      switchSubtab(subtab);
      if (inspectorTab) switchInspectorTab(inspectorTab);
      refreshProjectImages();
      refreshRevisions();
      refreshMetaAndHistogram();
    }

    function closeStudio() {
      studioState.isOpen = false;
      engine.peekOriginal = false;
      engine.clearGradingPreview();
      ui.shortcutsPopover?.classList.add('hidden');
      ui.studioView.classList.add('hidden');
      $('doc-wrap')?.classList.remove('hidden');
    }

    function switchInspectorTab(tab) {
      studioState.activeInspTab = tab;
      ui.inspTabs.forEach((b) => b.classList.toggle('active', b.dataset.inspTab === tab));
      ui.inspPanes.forEach((p) => p.classList.toggle('hidden', p.dataset.inspPane !== tab));
      if (tab === 'images') refreshProjectImages();
      if (tab === 'revisions') refreshRevisions();
    }

    ui.inspTabs.forEach((b) => b.addEventListener('click', () => switchInspectorTab(b.dataset.inspTab)));
    ui.subtabPaint?.addEventListener('click', () => switchSubtab('paint'));
    ui.subtabBranding?.addEventListener('click', () => switchSubtab('branding'));
    ui.btnStudioBack?.addEventListener('click', closeStudio);

    // Peek Original
    const startPeek = () => {
      engine.peekOriginal = true;
      engine.render();
    };
    const endPeek = () => {
      if (!engine.peekOriginal) return;
      engine.peekOriginal = false;
      engine.render();
    };
    ui.peekBtn?.addEventListener('pointerdown', startPeek);
    ui.peekBtn?.addEventListener('pointerup', endPeek);
    ui.peekBtn?.addEventListener('pointerleave', endPeek);
    ui.peekBtn?.addEventListener('pointercancel', endPeek);

    ui.undoBtn?.addEventListener('click', () => {
      if (!engine.undo()) showToast('Nothing to undo', true);
    });
    ui.redoBtn?.addEventListener('click', () => {
      if (!engine.redo()) showToast('Nothing to redo', true);
    });
    ui.dupBtn?.addEventListener('click', () => {
      if (!engine.duplicateSelectedObject()) showToast('Select an annotation with Select (V) first', true);
      else showToast('Duplicated annotation (+16px)');
    });

    async function copyEditedPngToClipboard() {
      try {
        const bundle = engine.exportCompactDiffBundle();
        const blob = await (await fetch(bundle.editedDataUrl)).blob();
        if (navigator.clipboard?.write && window.ClipboardItem) {
          await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
          showToast('Copied edited PNG to clipboard');
          return;
        }
      } catch {
        // fallback below
      }
      showToast('Saved edited PNG ready via Save & Send Diff', true);
    }
    ui.copyImgBtn?.addEventListener('click', copyEditedPngToClipboard);

    ui.gridBtn?.addEventListener('click', () => {
      engine.showGrid = !engine.showGrid;
      ui.gridBtn.classList.toggle('active', engine.showGrid);
      engine.render();
    });

    ui.zoomSelect?.addEventListener('change', () => {
      const val = ui.zoomSelect.value;
      if (val === 'fit') {
        engine.fitToContainer(ui.canvasStage);
        syncZoomSelect(true);
      } else {
        engine.setZoom(Number(val));
        syncZoomSelect(false);
      }
      refreshMetaAndHistogram();
    });

    ui.canvasStage?.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.15 : -0.15;
        engine.setZoom(engine.zoom + delta);
        syncZoomSelect(false);
        refreshMetaAndHistogram();
      },
      { passive: false }
    );

    // Middle-mouse drag panning on #studio-canvas-stage
    let middlePan = null;
    ui.canvasStage?.addEventListener('pointerdown', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      middlePan = {
        x: e.clientX,
        y: e.clientY,
        scrollLeft: ui.canvasStage.scrollLeft,
        scrollTop: ui.canvasStage.scrollTop
      };
      ui.canvasStage.classList.add('panning');
    });
    window.addEventListener('pointermove', (e) => {
      if (!middlePan || !ui.canvasStage) return;
      ui.canvasStage.scrollLeft = middlePan.scrollLeft - (e.clientX - middlePan.x);
      ui.canvasStage.scrollTop = middlePan.scrollTop - (e.clientY - middlePan.y);
    });
    window.addEventListener('pointerup', () => {
      if (!middlePan) return;
      middlePan = null;
      ui.canvasStage?.classList.remove('panning');
    });
    ui.canvasStage?.addEventListener('auxclick', (e) => {
      if (e.button === 1) e.preventDefault();
    });

    ui.clearLayer1Btn?.addEventListener('click', () => {
      engine.clearLayer1();
      showToast('Cleared Layer 1 (Original Layer 0 preserved)');
    });
    function deleteSelectionOrMask() {
      if (engine.deleteSelectedObject()) {
        showToast('Deleted selected object');
        return true;
      }
      if (engine.eraseMagicSelection?.()) {
        showToast('Erased Magic Wand masked pixels');
        return true;
      }
      return false;
    }
    ui.delObjBtn?.addEventListener('click', () => {
      if (!deleteSelectionOrMask()) showToast('Select an annotation (V) or Magic Wand region (W) first', true);
    });

    ui.shortcutsBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const hidden = ui.shortcutsPopover?.classList.toggle('hidden');
      ui.shortcutsBtn.setAttribute('aria-expanded', hidden ? 'false' : 'true');
    });

    function applyStrokeColorChange(col) {
      engine.strokeColor = col;
      if (ui.colorPrimary) ui.colorPrimary.value = col;
      if (ui.ctxColorPrimary) ui.ctxColorPrimary.value = col;
      if (engine.getSelectedObject?.()) {
        engine.updateSelectedObjectProps({ color: col }, true);
      }
    }
    function applyFillColorChange(col) {
      engine.fillColor = col;
      if (ui.colorFill) ui.colorFill.value = col;
      if (ui.ctxColorFill) ui.ctxColorFill.value = col;
      if (engine.getSelectedObject?.() && engine.fillShape) {
        engine.updateSelectedObjectProps({ fillColor: col }, true);
      }
    }
    function applyFillToggleChange(checked) {
      engine.fillShape = Boolean(checked);
      if (ui.fillToggle) ui.fillToggle.checked = engine.fillShape;
      if (ui.ctxFillToggle) ui.ctxFillToggle.checked = engine.fillShape;
      if (engine.getSelectedObject?.()) {
        engine.updateSelectedObjectProps({ fillColor: engine.fillShape ? engine.fillColor : '' }, true);
      }
    }
    let sliderUndoArmed = false;
    function applyStrokeSizeChange(px, pushHistory = false) {
      const val = Math.max(1, Math.min(48, Number(px) || 4));
      engine.lineWidth = val;
      if (ui.strokeSize) ui.strokeSize.value = String(val);
      if (ui.ctxStrokeSize) ui.ctxStrokeSize.value = String(val);
      if (ui.strokeSizeVal) ui.strokeSizeVal.textContent = `${val}px`;
      if (ui.ctxStrokeSizeVal) ui.ctxStrokeSizeVal.textContent = `${val}px`;
      if (engine.getSelectedObject?.()) {
        engine.updateSelectedObjectProps({ lineWidth: val }, Boolean(pushHistory));
      }
    }
    function applyOpacityChange(pctRaw, pushHistory = false) {
      const pct = Math.max(10, Math.min(100, Number(pctRaw) || 100));
      engine.opacity = pct / 100;
      if (ui.opacityInput) ui.opacityInput.value = String(pct);
      if (ui.ctxOpacity) ui.ctxOpacity.value = String(pct);
      if (ui.opacityVal) ui.opacityVal.textContent = `${pct}%`;
      if (ui.ctxOpacityVal) ui.ctxOpacityVal.textContent = `${pct}%`;
      if (engine.getSelectedObject?.()) {
        engine.updateSelectedObjectProps({ opacity: pct / 100 }, Boolean(pushHistory));
      }
    }
    function applyToleranceChange(tolRaw) {
      const tol = Math.max(2, Math.min(120, Number(tolRaw) || 24));
      engine.tolerance = tol;
      if (ui.toleranceInput) ui.toleranceInput.value = String(tol);
      if (ui.ctxTolerance) ui.ctxTolerance.value = String(tol);
      if (ui.toleranceVal) ui.toleranceVal.textContent = String(tol);
      if (ui.ctxToleranceVal) ui.ctxToleranceVal.textContent = String(tol);
    }
    function applyFontSizeChange(pxRaw, pushHistory = false) {
      const fs = Math.max(10, Math.min(64, Number(pxRaw) || 18));
      engine.fontSize = fs;
      if (ui.fontSizeInput) ui.fontSizeInput.value = String(fs);
      if (ui.ctxFontSize) ui.ctxFontSize.value = String(fs);
      if (ui.ctxFontSizeVal) ui.ctxFontSizeVal.textContent = `${fs}px`;
      if (engine.getSelectedObject?.()?.type === 'text') {
        engine.updateSelectedObjectProps({ fontSize: fs }, Boolean(pushHistory));
      }
    }
    function applyCensorModeChange(mode) {
      engine.censorMode = mode || 'solid';
      if (ui.censorModeSelect) ui.censorModeSelect.value = engine.censorMode;
      if (ui.ctxCensorMode) ui.ctxCensorMode.value = engine.censorMode;
    }

    document.querySelectorAll('[data-studio-swatch]').forEach((btn) => {
      btn.addEventListener('click', () => applyStrokeColorChange(btn.dataset.studioSwatch));
    });

    ui.swapColorsBtn?.addEventListener('click', () => {
      const a = ui.colorPrimary.value;
      const b = ui.colorFill.value;
      applyStrokeColorChange(b);
      applyFillColorChange(a);
    });

    ui.colorPrimary?.addEventListener('input', () => applyStrokeColorChange(ui.colorPrimary.value));
    ui.ctxColorPrimary?.addEventListener('input', () => applyStrokeColorChange(ui.ctxColorPrimary.value));
    ui.colorFill?.addEventListener('input', () => applyFillColorChange(ui.colorFill.value));
    ui.ctxColorFill?.addEventListener('input', () => applyFillColorChange(ui.ctxColorFill.value));
    ui.fillToggle?.addEventListener('change', () => applyFillToggleChange(ui.fillToggle.checked));
    ui.ctxFillToggle?.addEventListener('change', () => applyFillToggleChange(ui.ctxFillToggle.checked));
    function bindSliderWithUndo(el, fn) {
      if (!el) return;
      el.addEventListener('input', () => {
        const shouldPush = Boolean(engine.getSelectedObject?.()) && !sliderUndoArmed;
        if (shouldPush) sliderUndoArmed = true;
        fn(el.value, shouldPush);
      });
      el.addEventListener('change', () => {
        const shouldPush = Boolean(engine.getSelectedObject?.()) && !sliderUndoArmed;
        sliderUndoArmed = false;
        fn(el.value, shouldPush);
      });
    }
    bindSliderWithUndo(ui.strokeSize, applyStrokeSizeChange);
    bindSliderWithUndo(ui.ctxStrokeSize, applyStrokeSizeChange);
    bindSliderWithUndo(ui.opacityInput, applyOpacityChange);
    bindSliderWithUndo(ui.ctxOpacity, applyOpacityChange);
    ui.toleranceInput?.addEventListener('input', () => applyToleranceChange(ui.toleranceInput.value));
    ui.ctxTolerance?.addEventListener('input', () => applyToleranceChange(ui.ctxTolerance.value));
    bindSliderWithUndo(ui.fontSizeInput, applyFontSizeChange);
    bindSliderWithUndo(ui.ctxFontSize, applyFontSizeChange);
    ui.censorModeSelect?.addEventListener('change', () => applyCensorModeChange(ui.censorModeSelect.value));
    ui.ctxCensorMode?.addEventListener('change', () => applyCensorModeChange(ui.ctxCensorMode.value));

    ui.ctxDupBtn?.addEventListener('click', () => ui.dupBtn?.click());
    ui.ctxDelBtn?.addEventListener('click', () => ui.delObjBtn?.click());
    ui.ctxEditTextBtn?.addEventListener('click', () => {
      const sel = engine.getSelectedObject?.();
      if (sel?.type === 'text') openTextEditPrompt(sel);
    });
    ui.ctxCropApplyBtn?.addEventListener('click', () => ui.cropApplyBtn?.click());
    ui.ctxCropCancelBtn?.addEventListener('click', () => {
      engine.clearCropSelection?.();
      showToast('Cleared crop selection');
    });
    ui.ctxWandFillBtn?.addEventListener('click', () => {
      if (!engine.magicMask?.mask) {
        showToast('Select a region with Magic Wand (W) first', true);
        return;
      }
      engine.pushUndo();
      const l1 = engine.layer1Ctx.getImageData(0, 0, engine.width, engine.height);
      const next = window.BriskliStudioFilters.applyMaskFill(
        l1,
        engine.magicMask.mask,
        engine.strokeColor,
        Math.round((engine.opacity ?? 1) * 255)
      );
      engine.layer1Ctx.putImageData(next, 0, 0);
      engine.render();
      engine.onStateChange('fill');
      showToast('Filled Magic Wand selection');
    });
    ui.ctxWandEraseBtn?.addEventListener('click', () => {
      if (!engine.eraseMagicSelection?.()) showToast('No Magic Wand mask active', true);
      else showToast('Erased Magic Wand selection');
    });
    ui.ctxWandClearBtn?.addEventListener('click', () => {
      engine.clearMagicMask?.();
      showToast('Cleared Magic Wand mask');
    });
    ui.ctxCloneResetBtn?.addEventListener('click', () => {
      engine.cloneSource = null;
      engine.render();
      syncContextBar();
      showToast('Clone source cleared — click canvas to pick new source');
    });
    ui.ctxPolyCloseBtn?.addEventListener('click', () => {
      if (engine.polygonDraft.length < 3) showToast('Place at least 3 polygon points first', true);
      else engine.commitPolygonDraft();
    });
    ui.ctxPolyCancelBtn?.addEventListener('click', () => {
      engine.polygonDraft = [];
      engine.render();
      syncContextBar();
    });
    ui.ctxAutoCensorBtn?.addEventListener('click', () => ui.autoCensorBtn?.click());

    ui.cropApplyBtn?.addEventListener('click', () => {
      const m = engine.activeMarquee;
      if (!m || m.w < 8 || m.h < 8) return;
      engine.cropToRect(m.x, m.y, m.w, m.h);
      showToast(`Cropped to ${m.w}x${m.h}px`);
    });

    ui.textOkBtn?.addEventListener('click', () => {
      if (studioState.editingTextId) {
        engine.selectedObjectId = studioState.editingTextId;
        engine.updateSelectedObjectProps({ text: ui.textInput.value }, true);
        studioState.editingTextId = '';
        if (ui.textOkBtn) ui.textOkBtn.textContent = 'Place Text';
        ui.textInputWrap?.classList.add('hidden');
        return;
      }
      const pos = studioState.pendingTextPos || { x: 40, y: 40 };
      engine.addTextObject(pos.x, pos.y, ui.textInput.value);
      studioState.pendingTextPos = null;
      ui.textInputWrap?.classList.add('hidden');
    });
    ui.textCancelBtn?.addEventListener('click', () => {
      studioState.editingTextId = '';
      studioState.pendingTextPos = null;
      if (ui.textOkBtn) ui.textOkBtn.textContent = 'Place Text';
      ui.textInputWrap?.classList.add('hidden');
    });
    ui.textInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        ui.textOkBtn?.click();
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        ui.textCancelBtn?.click();
      }
    });

    // Live Non-Destructive Grading Preview + Commit + Reset
    function currentGradingParams() {
      return {
        brightness: Number(ui.brightInput?.value || 0),
        contrast: Number(ui.contrastInput?.value || 0),
        hue: Number(ui.hueInput?.value || 0),
        saturation: Number(ui.satInput?.value || 0),
        gamma: Number(ui.gammaInput?.value || 1),
        invert: Boolean(ui.invertCheck?.checked)
      };
    }

    function updateGradingPreview() {
      engine.setGradingPreview(currentGradingParams());
      if (window.BriskliStudioFilters?.drawHistogram && ui.histogram) {
        const previewImg = engine.previewCanvas
          ? engine.previewCanvas.getContext('2d').getImageData(0, 0, engine.width, engine.height)
          : engine.getCompositeImageData();
        window.BriskliStudioFilters.drawHistogram(ui.histogram, previewImg);
      }
    }

    function resetGradingControls({ clearPreview = true } = {}) {
      if (ui.brightInput) ui.brightInput.value = '0';
      if (ui.contrastInput) ui.contrastInput.value = '0';
      if (ui.hueInput) ui.hueInput.value = '0';
      if (ui.satInput) ui.satInput.value = '0';
      if (ui.gammaInput) ui.gammaInput.value = '1';
      if (ui.invertCheck) ui.invertCheck.checked = false;
      if (clearPreview) {
        engine.clearGradingPreview();
        refreshMetaAndHistogram('grading_reset');
      }
    }

    [ui.brightInput, ui.contrastInput, ui.hueInput, ui.satInput, ui.gammaInput, ui.invertCheck].forEach((el) => {
      el?.addEventListener('input', updateGradingPreview);
      el?.addEventListener('change', updateGradingPreview);
    });

    ui.applyGradeBtn?.addEventListener('click', () => {
      engine.applyColorGrading(currentGradingParams());
      resetGradingControls({ clearPreview: false });
      showToast('Committed color grading to Layer 1');
    });

    ui.resetGradeBtn?.addEventListener('click', () => {
      resetGradingControls({ clearPreview: true });
      showToast('Reset color grading sliders');
    });

    document.querySelectorAll('[data-studio-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        engine.applyFilter(btn.dataset.studioFilter);
        showToast(`Applied ${btn.textContent.trim()} to Layer 1`);
      });
    });

    // Canvas Geometry (Group 4)
    ui.resizeBtn?.addEventListener('click', () => {
      engine.resizeCanvas(Number(ui.resizeW.value), Number(ui.resizeH.value));
      showToast(`Resized canvas to ${engine.width}x${engine.height}`);
    });
    ui.borderBtn?.addEventListener('click', () => {
      engine.addBorder(Number(ui.borderPx.value || 12), engine.strokeColor);
      showToast('Added canvas border');
    });
    ui.rotCwBtn?.addEventListener('click', () => engine.rotate90(true));
    ui.rotCcwBtn?.addEventListener('click', () => engine.rotate90(false));
    ui.flipHBtn?.addEventListener('click', () => engine.flip(true));
    ui.flipVBtn?.addEventListener('click', () => engine.flip(false));
    ui.trimBtn?.addEventListener('click', () => {
      engine.trimUniformEdges();
      showToast('Trimmed uniform edges');
    });

    // Local File Upload into Layer 0
    ui.uploadImgBtn?.addEventListener('click', () => ui.uploadImgInput?.click());
    ui.uploadImgInput?.addEventListener('change', () => {
      const f = ui.uploadImgInput.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = async () => {
        if (typeof reader.result === 'string') {
          await loadExternalImage(reader.result, { sourceType: 'upload', title: f.name });
        }
      };
      reader.readAsDataURL(f);
      ui.uploadImgInput.value = '';
    });

    async function loadExternalImage(dataUrl, { sourceType = 'paste', sourceRel = '', title = 'Pasted Image', focusComment = true } = {}) {
      openStudio({ subtab: 'paint' });
      studioState.sourceType = sourceType;
      studioState.sourceRel = sourceRel;
      studioState.title = title;
      studioState.parentId = '';
      ui.layerTitle.textContent = title;
      await engine.loadImageDataUrl(dataUrl);
      if (focusComment && ui.commentInput) {
        ui.commentInput.focus();
      }
      showToast(`Loaded "${title}" onto locked Layer 0`);
    }

    async function loadProjectImage(relPath) {
      const q = queryCtx();
      q.set('rel', relPath);
      const url = `/api/studio/project-image?${q.toString()}`;
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      const dataUrl = await new Promise((resolve, reject) => {
        const rd = new FileReader();
        rd.onload = () => resolve(rd.result);
        rd.onerror = () => reject(new Error('Failed reading image blob'));
        rd.readAsDataURL(blob);
      });
      await loadExternalImage(dataUrl, {
        sourceType: 'project-file',
        sourceRel: relPath,
        title: relPath,
        focusComment: true
      });
    }

    async function refreshProjectImages() {
      if (!ui.projTree) return;
      try {
        const q = queryCtx();
        const data = await apiGet(`/api/studio/project-images?${q.toString()}`);
        const list = Array.isArray(data.images) ? data.images : [];
        studioState.projectImages = list;
        if (!list.length) {
          ui.projTree.innerHTML = '<div class="notes-empty">No image files found in workspace folders yet.</div>';
          return;
        }
        const byFolder = new Map();
        for (const item of list) {
          const folder = item.folder || '.';
          if (!byFolder.has(folder)) byFolder.set(folder, []);
          byFolder.get(folder).push(item);
        }
        let html = '';
        for (const [folder, files] of byFolder.entries()) {
          html += `<div class="proj-folder-hdr">/${esc(folder)} (${files.length})</div>`;
          for (const f of files) {
            const kb = Math.max(1, Math.round((f.size || 0) / 1024));
            html += `<div class="proj-img-row" data-proj-img="${esc(f.rel)}"><span>${esc(f.name)}</span><span class="dropdown-hint">${kb} KB</span></div>`;
          }
        }
        ui.projTree.innerHTML = html;
        ui.projTree.querySelectorAll('[data-proj-img]').forEach((row) => {
          row.addEventListener('click', () => {
            loadProjectImage(row.dataset.projImg).catch((e) => showToast(`Load failed: ${e.message}`, true));
          });
        });
      } catch (err) {
        ui.projTree.innerHTML = `<div class="notes-empty">Image scan error: ${esc(err.message)}</div>`;
      }
    }
    ui.refreshProjBtn?.addEventListener('click', refreshProjectImages);

    async function saveCurrentRevision() {
      const q = queryCtx();
      const bundle = engine.exportCompactDiffBundle();
      const res = await apiPost(`/api/studio/revisions?${q.toString()}`, {
        ...bundle,
        parentId: studioState.parentId,
        sourceType: studioState.sourceType,
        sourceRel: studioState.sourceRel,
        title: studioState.title || 'Edited Image',
        comment: (ui.commentInput?.value || '').trim()
      });
      studioState.parentId = res.revision?.id || studioState.parentId;
      await refreshRevisions();
      return res.revision;
    }

    ui.saveRevBtn?.addEventListener('click', async () => {
      try {
        const rev = await saveCurrentRevision();
        showToast(`Saved revision ${rev.id} to SQLite CAS vault`);
      } catch (err) {
        showToast(`Save failed: ${err.message}`, true);
      }
    });

    function buildCompact2ImagePrompt(rev) {
      const lines = [
        `# Briskli 2.0 Image Diff Review (${rev.title || 'Image'})`,
        '',
        `- **Revision ID:** \`${rev.id}\` (${rev.width}x${rev.height}px · source: \`${rev.sourceType}${rev.sourceRel ? `:${rev.sourceRel}` : ''}\`)`,
        `- **Original Image (Layer 0):** \`${rev.originalPath}\``,
        `- **Edited Image (Layer 0 + Layer 1):** \`${rev.editedPath}\``
      ];
      if (rev.hasCensorBlocks) {
        lines.push(`- **Privacy Notice:** Layer 1 contains Censor redaction blocks (verify before external sharing).`);
      }
      if (rev.comment) {
        lines.push('', '## Reviewer Comment', rev.comment);
      }
      return lines.join('\n');
    }

    ui.sendImageBtn?.addEventListener('click', async () => {
      try {
        const rev = await saveCurrentRevision();
        openSendDrawer({
          text: buildCompact2ImagePrompt(rev),
          label: `Compact 2-Image Diff (${rev.id}) — review or edit before sending`,
          dispatchedIds: { revisionIds: [rev.id] }
        });
      } catch (err) {
        showToast(`Failed preparing diff: ${err.message}`, true);
      }
    });

    ui.exportProjBtn?.addEventListener('click', async () => {
      try {
        const rev = await saveCurrentRevision();
        const q = queryCtx();
        const res = await apiPost(`/api/studio/export-to-project?${q.toString()}`, {
          editedDataUrl: engine.exportCompactDiffBundle().editedDataUrl,
          targetRel: `exports/images/${rev.id}.png`
        });
        await refreshProjectImages();
        showToast(`Exported to ${res.relPath}`);
      } catch (err) {
        showToast(`Export failed: ${err.message}`, true);
      }
    });

    async function refreshRevisions() {
      if (!ui.revList) return;
      try {
        const q = queryCtx();
        if (studioState.revFilter && studioState.revFilter !== 'all') {
          q.set('status', studioState.revFilter);
        }
        const data = await apiGet(`/api/studio/revisions?${q.toString()}`);
        const list = Array.isArray(data.revisions) ? data.revisions : [];
        studioState.revisions = list;
        if (!list.length) {
          ui.revList.innerHTML = `<div class="notes-empty">No ${esc(studioState.revFilter)} image revisions yet.</div>`;
          return;
        }
        const ctxQ = queryCtx();
        ui.revList.innerHTML = list
          .map((r) => {
            const origUrl = `/api/studio/blob?hash=${encodeURIComponent(r.originalHash)}&${ctxQ.toString()}`;
            const editUrl = `/api/studio/blob?hash=${encodeURIComponent(r.editedHash)}&${ctxQ.toString()}`;
            return (
              `<div class="rev-card">` +
              `<div class="note-head"><strong>${esc(r.title)}</strong><span class="item-status-tag ${esc(r.status)}">${esc(r.status)}</span></div>` +
              `<div class="dropdown-hint">${esc(r.id)} · ${r.width}x${r.height}</div>` +
              `<div class="rev-thumbs"><img src="${origUrl}" alt="Original Layer 0"><img src="${editUrl}" alt="Edited Composite"></div>` +
              (r.comment ? `<div>${esc(r.comment)}</div>` : '') +
              `<div class="action-cluster">` +
              `<button type="button" class="btn btn-sm" data-rev-restore="${esc(r.id)}">Restore</button>` +
              `<button type="button" class="btn btn-sm btn-primary" data-rev-send="${esc(r.id)}">Send 2-Img</button>` +
              `<button type="button" class="btn btn-sm" data-rev-status="${esc(r.id)}" data-next-st="${r.status === 'resolved' ? 'open' : 'resolved'}">${r.status === 'resolved' ? 'Reopen' : 'Resolve'}</button>` +
              `</div></div>`
            );
          })
          .join('');

        ui.revList.querySelectorAll('[data-rev-restore]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const r = list.find((x) => x.id === btn.dataset.revRestore);
            if (!r) return;
            const cQ = queryCtx();
            const oUrl = `/api/studio/blob?hash=${encodeURIComponent(r.originalHash)}&${cQ.toString()}`;
            const l1Url = r.layer1Hash ? `/api/studio/blob?hash=${encodeURIComponent(r.layer1Hash)}&${cQ.toString()}` : '';
            studioState.parentId = r.id;
            studioState.title = r.title;
            ui.layerTitle.textContent = r.title;
            if (ui.commentInput) ui.commentInput.value = r.comment || '';
            await engine.loadRevisionPair(oUrl, l1Url);
            showToast(`Restored Layer 0 + Layer 1 from ${r.id}`);
          });
        });

        ui.revList.querySelectorAll('[data-rev-send]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const r = list.find((x) => x.id === btn.dataset.revSend);
            if (!r) return;
            openSendDrawer({
              text: buildCompact2ImagePrompt(r),
              label: `Compact 2-Image Diff (${r.id}) — review or edit before sending`,
              dispatchedIds: { revisionIds: [r.id] }
            });
          });
        });

        ui.revList.querySelectorAll('[data-rev-status]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const cQ = queryCtx();
            await apiPost(`/api/studio/status?${cQ.toString()}`, {
              revisionIds: [btn.dataset.revStatus],
              status: btn.dataset.nextSt
            });
            await refreshRevisions();
          });
        });
      } catch (err) {
        ui.revList.innerHTML = `<div class="notes-empty">Revisions error: ${esc(err.message)}</div>`;
      }
    }

    ui.revFilterBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        studioState.revFilter = btn.dataset.revFilter;
        ui.revFilterBtns.forEach((b) => b.classList.toggle('active', b.dataset.revFilter === studioState.revFilter));
        refreshRevisions();
      });
    });

    ui.pruneBlobsBtn?.addEventListener('click', async () => {
      try {
        const q = queryCtx();
        const res = await apiPost(`/api/studio/prune-blobs?${q.toString()}`, {});
        const count = Number(res.prunedCount || 0);
        const kb = Math.round(Number(res.reclaimedBytes || 0) / 1024);
        showToast(count ? `Pruned ${count} orphan blob(s) (${kb} KB reclaimed)` : 'No orphan blobs to prune');
      } catch (err) {
        showToast(`Prune failed: ${err.message}`, true);
      }
    });

    // AI Censoring
    async function runAutoCensor() {
      try {
        showToast('Running offline PII & vision auto-censoring...');
        const q = queryCtx();
        const bundle = engine.exportCompactDiffBundle();
        const sensitivity = ui.ctxCensorSensitivity?.value || 'standard';
        const res = await apiPost(`/api/studio/censor/auto?${q.toString()}`, {
          imageDataUrl: bundle.editedDataUrl,
          sensitivity
        });
        const boxes = Array.isArray(res.boxes) ? res.boxes : [];
        if (!boxes.length) {
          showToast('No PII/secrets/faces detected on canvas');
          return;
        }
        engine.addCensorBoxes(boxes);
        showToast(`Added ${boxes.length} censor block(s) on Layer 1`);
      } catch (err) {
        showToast(`Auto-Censor failed: ${err.message}`, true);
      }
    }

    async function runPointCensor(x, y) {
      try {
        const q = queryCtx();
        const bundle = engine.exportCompactDiffBundle();
        const res = await apiPost(`/api/studio/censor/point?${q.toString()}`, {
          imageDataUrl: bundle.editedDataUrl,
          x,
          y
        });
        if (res.box) {
          engine.addCensorBoxes([res.box]);
          showToast(`Censored "${res.box.label || 'region'}" (${res.box.w}x${res.box.h}px)`);
        }
      } catch (err) {
        engine.addCensorBoxes([{ x: Math.max(0, x - 45), y: Math.max(0, y - 14), w: 90, h: 28, label: 'MANUAL_CENSOR' }]);
        showToast(`Fallback censor placed (${err.message})`, true);
      }
    }
    ui.autoCensorBtn?.addEventListener('click', runAutoCensor);

    // =========================================================================
    // Pro Keyboard Shortcuts (Image Editing Studio)
    // =========================================================================
    document.addEventListener(
      'keydown',
      (e) => {
        if (ui.lightboxBg && !ui.lightboxBg.classList.contains('hidden')) {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopImmediatePropagation();
            closeAssetLightbox();
            return;
          }
          const aeLb = document.activeElement;
          const typingLb = aeLb && (aeLb.tagName === 'INPUT' || aeLb.tagName === 'TEXTAREA');
          if (!typingLb && e.key === 'ArrowLeft') {
            e.preventDefault();
            stepAssetLightbox(-1);
            return;
          }
          if (!typingLb && e.key === 'ArrowRight') {
            e.preventDefault();
            stepAssetLightbox(1);
            return;
          }
          return;
        }

        if (!studioState.isOpen) return;

        if (!ui.shortcutsPopover?.classList.contains('hidden') && e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          ui.shortcutsPopover.classList.add('hidden');
          return;
        }

        if (studioState.activeSubtab !== 'paint') return;

        const ae = document.activeElement;
        const aeTag = ae?.tagName || '';
        const aeType = (ae?.type || '').toLowerCase();
        const inCommentOrInput =
          Boolean(ae) &&
          (aeTag === 'TEXTAREA' ||
            ae.isContentEditable ||
            (aeTag === 'INPUT' && ['text', 'number', 'search', 'url', 'email', 'password'].includes(aeType)));

        const mod = e.ctrlKey || e.metaKey;
        const keyLow = e.key.toLowerCase();

        // Allow Ctrl+S anywhere in Paint Studio
        if (mod && keyLow === 's') {
          e.preventDefault();
          e.stopImmediatePropagation();
          saveCurrentRevision()
            .then((rev) => showToast(`Saved revision ${rev.id}`))
            .catch((err) => showToast(`Save failed: ${err.message}`, true));
          return;
        }

        // Handle Escape inside Studio gracefully (clear active text/marquee/selection before closing Studio)
        if (e.key === 'Escape') {
          if (ui.textInputWrap && !ui.textInputWrap.classList.contains('hidden')) {
            e.preventDefault();
            e.stopImmediatePropagation();
            ui.textCancelBtn?.click();
            return;
          }
          if (engine.polygonDraft.length > 0) {
            e.preventDefault();
            e.stopImmediatePropagation();
            engine.polygonDraft = [];
            engine.render();
            syncContextBar();
            return;
          }
          if (engine.magicMask) {
            e.preventDefault();
            e.stopImmediatePropagation();
            engine.clearMagicMask?.();
            refreshMetaAndHistogram();
            return;
          }
          if (engine.activeMarquee) {
            e.preventDefault();
            e.stopImmediatePropagation();
            engine.clearCropSelection?.();
            refreshMetaAndHistogram();
            return;
          }
          if (engine.selectedObjectId) {
            e.preventDefault();
            e.stopImmediatePropagation();
            engine.selectedObjectId = '';
            engine.render();
            syncContextBar();
            return;
          }
          return;
        }

        if (inCommentOrInput) return;

        if (mod && keyLow === 'z' && !e.shiftKey) {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (!engine.undo()) showToast('Nothing to undo', true);
          return;
        }
        if ((mod && keyLow === 'y') || (mod && keyLow === 'z' && e.shiftKey)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (!engine.redo()) showToast('Nothing to redo', true);
          return;
        }
        if (mod && keyLow === 'd') {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (!engine.duplicateSelectedObject()) showToast('Select an annotation first (V)', true);
          else showToast('Duplicated annotation');
          return;
        }
        if (mod && keyLow === 'c') {
          e.preventDefault();
          copyEditedPngToClipboard();
          return;
        }
        if (mod && (e.key === '=' || e.key === '+')) {
          e.preventDefault();
          engine.setZoom(engine.zoom + 0.25);
          syncZoomSelect(false);
          refreshMetaAndHistogram();
          return;
        }
        if (mod && e.key === '-') {
          e.preventDefault();
          engine.setZoom(engine.zoom - 0.25);
          syncZoomSelect(false);
          refreshMetaAndHistogram();
          return;
        }
        if (mod && e.key === '0') {
          e.preventDefault();
          engine.fitToContainer(ui.canvasStage);
          syncZoomSelect(true);
          refreshMetaAndHistogram();
          return;
        }
        if (!mod && e.key === '1') {
          e.preventDefault();
          engine.setZoom(1);
          syncZoomSelect(false);
          refreshMetaAndHistogram();
          return;
        }
        if (e.key === ' ' && !e.repeat) {
          e.preventDefault();
          startPeek();
          return;
        }
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          deleteSelectionOrMask();
          return;
        }
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
          const step = e.shiftKey ? 10 : 1;
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          if (engine.nudgeSelectedObject(dx, dy)) {
            e.preventDefault();
          }
          return;
        }
        if (e.key === '[' || e.key === ']') {
          e.preventDefault();
          const nextW = Math.max(1, Math.min(48, (engine.lineWidth || 4) + (e.key === ']' ? 2 : -2)));
          applyStrokeSizeChange(nextW, true);
          showToast(`Brush size ${nextW}px`);
          return;
        }
        if (e.key === 'Enter') {
          if (engine.tool === 'crop' && engine.activeMarquee && engine.activeMarquee.w >= 8 && engine.activeMarquee.h >= 8) {
            e.preventDefault();
            engine.cropToRect(engine.activeMarquee.x, engine.activeMarquee.y, engine.activeMarquee.w, engine.activeMarquee.h);
            showToast('Applied crop');
            return;
          }
          if (engine.polygonDraft.length >= 3) {
            e.preventDefault();
            engine.commitPolygonDraft();
            return;
          }
        }
        if (!mod && !e.altKey && TOOL_SHORTCUTS[keyLow]) {
          e.preventDefault();
          setActiveTool(TOOL_SHORTCUTS[keyLow]);
          showToast(`Tool: ${TOOL_SHORTCUTS[keyLow]}`);
        }
      },
      true
    );

    document.addEventListener('keyup', (e) => {
      if (studioState.isOpen && studioState.activeSubtab === 'paint' && e.key === ' ') {
        endPeek();
      }
    });

    document.addEventListener('pointerdown', (e) => {
      if (ui.shortcutsPopover && !ui.shortcutsPopover.classList.contains('hidden')) {
        if (!e.target.closest('#studio-shortcuts-popover') && !e.target.closest('#btn-studio-shortcuts')) {
          ui.shortcutsPopover.classList.add('hidden');
          ui.shortcutsBtn?.setAttribute('aria-expanded', 'false');
        }
      }
    });

    // =========================================================================
    // Comments-Style AgentMagick Brand Brief & Per-Asset Revision Composer
    // =========================================================================
    function switchBrandSection(sec) {
      const next = ['brief', 'gallery', 'revisions', 'all'].includes(sec) ? sec : 'brief';
      studioState.brandSection = next;
      ui.brandSecBtns.forEach((b) => {
        b.classList.toggle('active', b.dataset.brandSec === next);
      });
      ui.brandSecPanes.forEach((pane) => {
        const hide = next !== 'all' && pane.dataset.brandSecPane !== next;
        pane.classList.toggle('hidden', hide);
      });
      if (ui.brandScrollBody) {
        ui.brandScrollBody.scrollTop = 0;
      }
    }

    ui.brandSecBtns.forEach((b) => {
      b.addEventListener('click', () => switchBrandSection(b.dataset.brandSec));
    });

    function syncBrandRedlineBanner() {
      const rm = studioState.brandRedlineMode;
      const active = Boolean(rm && rm.active);
      ui.attachBrandRedlineBtn?.classList.toggle('hidden', !active);
      ui.brandRedlinePill?.classList.toggle('hidden', !active);
      if (active) {
        if (ui.attachBrandRedlineBtn) {
          ui.attachBrandRedlineBtn.textContent = rm.kind === 'sketch' ? 'Use Sketch in Brand Brief' : 'Save to Brand Revisions';
        }
        if (ui.brandRedlinePill) {
          const text = rm.kind === 'sketch' ? 'Reference Sketch Draft' : `Redlining: ${rm.assetLabel}`;
          ui.brandRedlinePill.innerHTML =
            `<span>${esc(text)}</span>` +
            `<button type="button" class="redline-cancel-btn" title="Cancel Redline / Sketch Mode" aria-label="Cancel Redline or Sketch Mode">&times;</button>`;
          ui.brandRedlinePill.querySelector('.redline-cancel-btn')?.addEventListener('click', () => {
            studioState.brandRedlineMode = { active: false, kind: '', assetRel: '', assetLabel: '' };
            syncBrandRedlineBanner();
            showToast('Exited Brand Redline / Sketch mode');
          });
        }
      }
    }

    async function loadProjectAssetIntoMiniPaintForRedline(relPath, label) {
      studioState.brandRedlineMode = { active: true, kind: 'redline', assetRel: relPath, assetLabel: label || relPath };
      syncBrandRedlineBanner();
      const q = queryCtx();
      const imgUrl = `/api/studio/project-image?rel=${encodeURIComponent(relPath)}&${q.toString()}`;
      if (relPath.toLowerCase().endsWith('.svg')) {
        const resp = await fetch(imgUrl);
        const svgText = await resp.text();
        const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
        const blobUrl = URL.createObjectURL(blob);
        const img = new Image();
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = () => reject(new Error('Failed loading SVG for redline'));
          img.src = blobUrl;
        });
        let natW = img.naturalWidth || 0;
        let natH = img.naturalHeight || 0;
        if (!natW || !natH) {
          const vbMatch = /viewBox\s*=\s*["']\s*[-0-9.]+\s+[-0-9.]+\s+([0-9.]+)\s+([0-9.]+)\s*["']/i.exec(svgText);
          if (vbMatch) {
            natW = Number(vbMatch[1]) || 768;
            natH = Number(vbMatch[2]) || 768;
          } else {
            natW = 768;
            natH = 768;
          }
        }
        const longSide = Math.max(natW, natH, 1);
        const targetLong = Math.max(960, Math.min(1400, longSide));
        const scale = targetLong / longSide;
        const cW = Math.max(64, Math.round(natW * scale));
        const cH = Math.max(64, Math.round(natH * scale));
        const c = document.createElement('canvas');
        c.width = cW;
        c.height = cH;
        c.getContext('2d').drawImage(img, 0, 0, cW, cH);
        URL.revokeObjectURL(blobUrl);
        await loadExternalImage(c.toDataURL('image/png'), {
          sourceType: 'brand-redline',
          sourceRel: relPath,
          title: `Brand Redline: ${label || relPath}`,
          focusComment: true
        });
      } else {
        await loadProjectImage(relPath);
        ui.commentInput?.focus();
      }
      showToast(`Redlining ${label || relPath} — mark up & click Save to Brand Revisions`);
    }

    ui.attachBrandRedlineBtn?.addEventListener('click', async () => {
      const rm = studioState.brandRedlineMode;
      if (!rm?.active) return;
      try {
        const bundle = engine.exportCompactDiffBundle();
        const q = queryCtx();
        if (rm.kind === 'sketch') {
          const res = await apiPost(`/api/branding/brief?${q.toString()}`, {
            ...pullBrandBriefFromInputs(),
            sketchDataUrl: bundle.editedDataUrl
          });
          applyBrandingVaultPayload(res);
          studioState.brandRedlineMode = { active: false, kind: '', assetRel: '', assetLabel: '' };
          syncBrandRedlineBanner();
          switchSubtab('branding');
          showToast('Saved MiniPaint concept sketch to Brand Brief');
        } else {
          const comment = (ui.commentInput?.value || '').trim() || `Visual redline requested on ${rm.assetLabel}`;
          const res = await apiPost(`/api/branding/notes?${q.toString()}`, {
            assetRel: rm.assetRel,
            assetLabel: rm.assetLabel,
            comment,
            redlineDataUrl: bundle.editedDataUrl
          });
          studioState.brandingNotes = Array.isArray(res.brandingNotes) ? res.brandingNotes : [];
          studioState.brandRedlineMode = { active: false, kind: '', assetRel: '', assetLabel: '' };
          syncBrandRedlineBanner();
          if (ui.commentInput) ui.commentInput.value = '';
          switchSubtab('branding');
          if (studioState.brandSection !== 'all') {
            switchBrandSection('revisions');
          }
          renderBrandNotesQueue();
          showToast(`Saved redline note for ${rm.assetLabel}`);
        }
      } catch (err) {
        showToast(`Failed saving brand annotation: ${err.message}`, true);
      }
    });

    function computeBrandContrasts(b = studioState.brandBrief) {
      const bg = b.backgroundHex || '#0A0D12';
      const sf = b.surfaceHex || '#11161F';
      const pri = b.primaryHex || '#E5F2FF';
      const acc = b.accentHex || '#59D99B';
      const sec = b.secondaryHex || '#FFD166';
      return [
        { pair: 'Primary / Background', ratio: Number(contrastRatio(pri, bg)), fg: pri, bg },
        { pair: 'Accent / Background', ratio: Number(contrastRatio(acc, bg)), fg: acc, bg },
        { pair: 'Secondary / Background', ratio: Number(contrastRatio(sec, bg)), fg: sec, bg },
        { pair: 'Primary / Surface', ratio: Number(contrastRatio(pri, sf)), fg: pri, bg: sf },
        { pair: 'Accent / Surface', ratio: Number(contrastRatio(acc, sf)), fg: acc, bg: sf },
        { pair: 'Secondary / Surface', ratio: Number(contrastRatio(sec, sf)), fg: sec, bg: sf }
      ];
    }

    function renderBrandContrastMatrix() {
      const checks = computeBrandContrasts();
      const allPass = checks.every((c) => c.ratio >= 7.0);
      if (ui.brandAaaPill) {
        ui.brandAaaPill.textContent = allPass ? 'AAA 7:1+ PASS' : 'AAA FAIL < 7:1';
        ui.brandAaaPill.className = `item-status-tag ${allPass ? 'open' : 'contrast-fail'}`;
      }
      if (ui.brandContrastList) {
        ui.brandContrastList.innerHTML = checks
          .map(
            (c) =>
              `<div class="brand-contrast-row"><span>${esc(c.pair)}</span>` +
              `<span class="brand-contrast-ratio ${c.ratio >= 7.0 ? 'pass' : 'warn'}">${c.ratio.toFixed(2)}:1 ${c.ratio >= 7.0 ? 'AAA' : 'FAIL'}</span></div>`
          )
          .join('');
      }
    }

    function syncBrandPaletteActive() {
      if (!ui.brandPaletteGrid) return;
      const b = studioState.brandBrief;
      const bg = String(b.backgroundHex || '').toUpperCase();
      const sf = String(b.surfaceHex || '').toUpperCase();
      const pri = String(b.primaryHex || '').toUpperCase();
      const acc = String(b.accentHex || '').toUpperCase();
      const sec = String(b.secondaryHex || '').toUpperCase();
      ui.brandPaletteGrid.querySelectorAll('[data-brand-pal]').forEach((btn) => {
        const pal = BRAND_PALETTES.find((x) => x.id === btn.dataset.brandPal);
        const match =
          Boolean(pal) &&
          pal.dark.toUpperCase() === bg &&
          pal.surface.toUpperCase() === sf &&
          pal.primary.toUpperCase() === pri &&
          pal.accent.toUpperCase() === acc &&
          pal.secondary.toUpperCase() === sec;
        btn.classList.toggle('active', match);
      });
    }

    function renderBrandPalettePresets() {
      if (!ui.brandPaletteGrid) return;
      ui.brandPaletteGrid.innerHTML = BRAND_PALETTES.map(
        (p) =>
          `<button type="button" class="brand-palette-btn" data-brand-pal="${p.id}">` +
          `<span class="brand-pal-swatches"><i style="background:${p.dark}"></i><i style="background:${p.primary}"></i><i style="background:${p.accent}"></i></span>` +
          `<span>${p.label}</span></button>`
      ).join('');
      ui.brandPaletteGrid.querySelectorAll('[data-brand-pal]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const pal = BRAND_PALETTES.find((x) => x.id === btn.dataset.brandPal);
          if (!pal) return;
          studioState.brandBrief = {
            ...studioState.brandBrief,
            backgroundHex: pal.dark.toUpperCase(),
            surfaceHex: pal.surface.toUpperCase(),
            primaryHex: pal.primary.toUpperCase(),
            accentHex: pal.accent.toUpperCase(),
            secondaryHex: pal.secondary.toUpperCase()
          };
          syncBrandBriefToInputs();
          renderBrandContrastMatrix();
          scheduleBriefSave();
        });
      });
      syncBrandPaletteActive();
    }

    function renderBrandSketchPreview() {
      if (!ui.brandSketchPreview) return;
      const b = studioState.brandBrief;
      const hasSketch = Boolean(b.sketchHash);
      ui.brandClearSketchBtn?.classList.toggle('hidden', !hasSketch);
      ui.brandEditSketchBtn?.classList.toggle('hidden', !hasSketch);
      if (hasSketch) {
        const q = queryCtx();
        const url = `/api/studio/blob?hash=${encodeURIComponent(b.sketchHash)}&${q.toString()}`;
        ui.brandSketchPreview.innerHTML = `<img id="brand-sketch-thumb-img" src="${url}" alt="Reference Image or Sketch" title="Click to expand preview">`;
        const img = ui.brandSketchPreview.querySelector('img');
        img?.addEventListener('click', () => {
          openAssetLightbox(
            [{ name: 'Reference Image / Sketch', rel: b.sketchPath || 'brand-brief-sketch.png', url, assetRel: '' }],
            0
          );
        });
      } else {
        ui.brandSketchPreview.innerHTML = '<div class="notes-empty">None attached &mdash; AI will design from your text brief &amp; palette.</div>';
      }
    }

    function syncBrandBriefToInputs() {
      const b = studioState.brandBrief;
      if (ui.brandNameInput) ui.brandNameInput.value = b.brandName || '';
      if (ui.brandTaglineInput) ui.brandTaglineInput.value = b.tagline || '';
      if (ui.brandBadgeInput) ui.brandBadgeInput.value = b.badge || '';
      if (ui.brandDirectionInput) ui.brandDirectionInput.value = b.direction || '';
      if (ui.brandCanvasInput && /^#[0-9a-f]{6}$/i.test(b.backgroundHex || '')) ui.brandCanvasInput.value = b.backgroundHex;
      if (ui.brandPrimaryInput && /^#[0-9a-f]{6}$/i.test(b.primaryHex || '')) ui.brandPrimaryInput.value = b.primaryHex;
      if (ui.brandAccentInput && /^#[0-9a-f]{6}$/i.test(b.accentHex || '')) ui.brandAccentInput.value = b.accentHex;
      if (ui.brandSecondaryInput && /^#[0-9a-f]{6}$/i.test(b.secondaryHex || '')) ui.brandSecondaryInput.value = b.secondaryHex;
      if (ui.brandSurfaceInput && /^#[0-9a-f]{6}$/i.test(b.surfaceHex || '')) ui.brandSurfaceInput.value = b.surfaceHex;
      renderBrandContrastMatrix();
      renderBrandSketchPreview();
      syncBrandPaletteActive();
    }

    function pullBrandBriefFromInputs() {
      studioState.brandBrief = {
        ...studioState.brandBrief,
        brandName: ui.brandNameInput?.value || 'Briskli',
        tagline: ui.brandTaglineInput?.value || '',
        badge: ui.brandBadgeInput?.value || '',
        direction: ui.brandDirectionInput?.value || '',
        backgroundHex: (ui.brandCanvasInput?.value || '#0A0D12').toUpperCase(),
        primaryHex: (ui.brandPrimaryInput?.value || '#E5F2FF').toUpperCase(),
        accentHex: (ui.brandAccentInput?.value || '#59D99B').toUpperCase(),
        secondaryHex: (ui.brandSecondaryInput?.value || '#FFD166').toUpperCase(),
        surfaceHex: (ui.brandSurfaceInput?.value || '#11161F').toUpperCase(),
        outDir: studioState.brandingOutDir || 'branding'
      };
      renderBrandContrastMatrix();
      syncBrandPaletteActive();
      return studioState.brandBrief;
    }

    function applyBrandingVaultPayload(res) {
      const cfgBrand = res?.config?.brand || {};
      const cfgColors = res?.config?.colors || {};
      const hasSavedBrief = Boolean(res?.brief?.updatedAt);
      if (res?.brief) {
        const b = res.brief;
        const pickHex = (briefVal, cfgVal, prevVal) => {
          const candidate = hasSavedBrief ? (briefVal || cfgVal || prevVal) : (cfgVal || briefVal || prevVal);
          return String(candidate || '').toUpperCase();
        };
        studioState.brandBrief = {
          ...studioState.brandBrief,
          ...b,
          brandName: b.brandName || cfgBrand.name || studioState.brandBrief.brandName || 'Briskli',
          tagline: hasSavedBrief ? (b.tagline ?? cfgBrand.tagline ?? '') : (b.tagline || cfgBrand.tagline || studioState.brandBrief.tagline || ''),
          badge: hasSavedBrief ? (b.badge ?? cfgBrand.badge_label ?? '') : (b.badge || cfgBrand.badge_label || ''),
          direction: b.direction || studioState.brandBrief.direction || '',
          backgroundHex: pickHex(b.backgroundHex, cfgColors.canvas_dark || cfgColors.dark, studioState.brandBrief.backgroundHex),
          surfaceHex: pickHex(b.surfaceHex, cfgColors.canvas_dark_secondary, studioState.brandBrief.surfaceHex),
          primaryHex: pickHex(b.primaryHex, cfgColors.primary, studioState.brandBrief.primaryHex),
          accentHex: pickHex(b.accentHex, cfgColors.accent, studioState.brandBrief.accentHex),
          secondaryHex: pickHex(b.secondaryHex, cfgColors.secondary, studioState.brandBrief.secondaryHex)
        };
      }
      if (res?.config?.shape && ui.brandFallbackShape) {
        const sh = String(res.config.shape).toLowerCase();
        if (['prism', 'hex', 'ring', 'shield', 'diamond'].includes(sh)) {
          studioState.brandFallbackShape = sh;
          ui.brandFallbackShape.value = sh;
        }
      }
      if (Number.isFinite(Number(res?.config?.geometry?.cornerRadius)) && ui.brandFallbackRadius) {
        const cr = Math.max(0, Math.min(240, Number(res.config.geometry.cornerRadius)));
        studioState.brandFallbackRadius = cr;
        ui.brandFallbackRadius.value = String(cr);
        if (ui.brandFallbackRadiusVal) ui.brandFallbackRadiusVal.textContent = `${cr}px`;
      }
      if (Array.isArray(res?.brandingNotes)) {
        studioState.brandingNotes = res.brandingNotes;
      }
      syncBrandBriefToInputs();
      renderBrandNotesQueue();
      if (ui.lightboxBg && !ui.lightboxBg.classList.contains('hidden')) {
        const curItem = studioState.lightboxItems[studioState.lightboxIndex];
        if (curItem) renderLightboxNotesThread(curItem);
      }
    }

    let briefSaveTimer = null;
    async function saveBrandBriefNow() {
      if (briefSaveTimer) {
        clearTimeout(briefSaveTimer);
        briefSaveTimer = null;
      }
      const q = queryCtx();
      const res = await apiPost(`/api/branding/brief?${q.toString()}`, pullBrandBriefFromInputs());
      applyBrandingVaultPayload(res);
      return res;
    }

    function scheduleBriefSave() {
      pullBrandBriefFromInputs();
      if (briefSaveTimer) clearTimeout(briefSaveTimer);
      briefSaveTimer = setTimeout(() => {
        saveBrandBriefNow().catch(() => {});
      }, 450);
    }

    [
      ui.brandNameInput,
      ui.brandTaglineInput,
      ui.brandBadgeInput,
      ui.brandDirectionInput,
      ui.brandCanvasInput,
      ui.brandPrimaryInput,
      ui.brandAccentInput,
      ui.brandSecondaryInput,
      ui.brandSurfaceInput
    ].forEach((el) => {
      el?.addEventListener('input', scheduleBriefSave);
      el?.addEventListener('change', () => saveBrandBriefNow().catch(() => {}));
    });

    ui.brandSaveBriefBtn?.addEventListener('click', () => {
      saveBrandBriefNow()
        .then(() => showToast('Saved Brand Brief to SQLite vault'))
        .catch((e) => showToast(e.message, true));
    });

    function applyLightboxClasses() {
      if (!ui.lightboxStage) return;
      ui.lightboxStage.classList.remove('bg-dark', 'bg-checker', 'bg-light', 'zoom-fit', 'zoom-1', 'zoom-2');
      ui.lightboxStage.classList.add(`bg-${studioState.lightboxBg}`, `zoom-${studioState.lightboxZoom}`);
      ui.lightboxBgBtns.forEach((b) => b.classList.toggle('active', b.dataset.lbBg === studioState.lightboxBg));
      ui.lightboxZoomBtns.forEach((b) => b.classList.toggle('active', b.dataset.lbZoom === studioState.lightboxZoom));
    }

    function renderLightboxNotesThread(item) {
      if (!ui.lightboxNotesThread) return;
      const all = Array.isArray(studioState.brandingNotes) ? studioState.brandingNotes : [];
      const targetRel = item?.assetRel || '';
      const matches = targetRel ? all.filter((n) => n.assetRel === targetRel) : all.filter((n) => !n.assetRel);
      if (!matches.length) {
        ui.lightboxNotesThread.classList.add('hidden');
        ui.lightboxNotesThread.innerHTML = '';
        return;
      }
      ui.lightboxNotesThread.classList.remove('hidden');
      ui.lightboxNotesThread.innerHTML = matches
        .map(
          (n) =>
            `<div class="lightbox-note-item">` +
            `<span class="lightbox-note-text">${esc(n.comment || '(Redline image)')}</span>` +
            `<span class="item-status-tag ${esc(n.status)}">${esc(n.status)}</span>` +
            `</div>`
        )
        .join('');
    }

    function renderAssetLightbox() {
      const items = studioState.lightboxItems;
      if (!items.length || !ui.lightboxImg) return;
      const idx = Math.max(0, Math.min(items.length - 1, studioState.lightboxIndex));
      studioState.lightboxIndex = idx;
      const item = items[idx];
      studioState.lightboxBg = inferAssetSurface(item.rel);
      if (ui.lightboxTitle) ui.lightboxTitle.textContent = item.name || 'Asset Preview';
      const countText = items.length > 1 ? ` · ${idx + 1} / ${items.length}` : '';
      if (ui.lightboxMeta) ui.lightboxMeta.textContent = `${item.rel || ''}${countText}`;
      if (ui.lightboxPrevBtn) ui.lightboxPrevBtn.classList.toggle('hidden', items.length <= 1);
      if (ui.lightboxNextBtn) ui.lightboxNextBtn.classList.toggle('hidden', items.length <= 1);
      if (ui.lightboxRedlineBtn) ui.lightboxRedlineBtn.disabled = !item.assetRel;
      if (ui.lightboxAddCommentBtn) ui.lightboxAddCommentBtn.disabled = false;
      if (ui.lightboxDownloadLink) {
        ui.lightboxDownloadLink.href = item.url;
        ui.lightboxDownloadLink.setAttribute('download', item.name || 'asset.png');
      }
      applyLightboxClasses();
      renderLightboxNotesThread(item);
      ui.lightboxImg.onload = () => {
        if (!ui.lightboxMeta) return;
        const dims =
          ui.lightboxImg.naturalWidth && ui.lightboxImg.naturalHeight
            ? ` · ${ui.lightboxImg.naturalWidth}×${ui.lightboxImg.naturalHeight} px`
            : '';
        ui.lightboxMeta.textContent = `${item.rel || ''}${dims}${countText}`;
      };
      ui.lightboxImg.src = item.url;
    }

    function openAssetLightbox(items, startIndex = 0) {
      if (!Array.isArray(items) || !items.length || !ui.lightboxBg) return;
      studioState.lightboxItems = items;
      studioState.lightboxIndex = startIndex;
      if (ui.lightboxCommentInput) ui.lightboxCommentInput.value = '';
      ui.lightboxBg.classList.remove('hidden');
      renderAssetLightbox();
      ui.lightboxCloseBtn?.focus();
    }

    function closeAssetLightbox() {
      ui.lightboxBg?.classList.add('hidden');
      if (ui.lightboxImg) ui.lightboxImg.src = '';
      if (studioState.activeLightboxBlobUrl) {
        URL.revokeObjectURL(studioState.activeLightboxBlobUrl);
        studioState.activeLightboxBlobUrl = '';
      }
    }

    function stepAssetLightbox(delta) {
      const len = studioState.lightboxItems.length;
      if (len <= 1) return;
      studioState.lightboxIndex = (studioState.lightboxIndex + delta + len) % len;
      renderAssetLightbox();
    }

    ui.lightboxCloseBtn?.addEventListener('click', closeAssetLightbox);
    ui.lightboxBg?.addEventListener('click', (e) => {
      if (e.target === ui.lightboxBg) closeAssetLightbox();
    });
    ui.lightboxPrevBtn?.addEventListener('click', () => stepAssetLightbox(-1));
    ui.lightboxNextBtn?.addEventListener('click', () => stepAssetLightbox(1));
    ui.lightboxBgBtns.forEach((b) => {
      b.addEventListener('click', () => {
        studioState.lightboxBg = b.dataset.lbBg || 'checker';
        applyLightboxClasses();
      });
    });
    ui.lightboxZoomBtns.forEach((b) => {
      b.addEventListener('click', () => {
        studioState.lightboxZoom = b.dataset.lbZoom || 'fit';
        applyLightboxClasses();
      });
    });
    ui.lightboxRedlineBtn?.addEventListener('click', () => {
      const item = studioState.lightboxItems[studioState.lightboxIndex];
      if (!item?.assetRel) return;
      closeAssetLightbox();
      loadProjectAssetIntoMiniPaintForRedline(item.assetRel, item.name).catch((e) => showToast(e.message, true));
    });
    ui.lightboxAddCommentBtn?.addEventListener('click', async () => {
      const item = studioState.lightboxItems[studioState.lightboxIndex];
      const comment = (ui.lightboxCommentInput?.value || '').trim();
      if (!comment) {
        showToast('Enter a revision comment first', true);
        ui.lightboxCommentInput?.focus();
        return;
      }
      try {
        const q = queryCtx();
        const res = await apiPost(`/api/branding/notes?${q.toString()}`, {
          assetRel: item?.assetRel || '',
          assetLabel: item?.name || 'Suite Overview',
          comment
        });
        if (ui.lightboxCommentInput) ui.lightboxCommentInput.value = '';
        applyBrandingVaultPayload(res);
        renderLightboxNotesThread(item);
        showToast(`Added revision comment for ${item?.name || 'Suite'}`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
    ui.lightboxCommentInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        ui.lightboxAddCommentBtn?.click();
      }
    });

    function hasUnsavedMiniPaintEdits() {
      if (!engine) return false;
      const counts = engine.getHistoryCounts();
      if (counts.undo > 0 || (Array.isArray(engine.objects) && engine.objects.length > 0)) return true;
      const d = engine.layer1Ctx.getImageData(0, 0, engine.width, engine.height).data;
      for (let i = 3; i < d.length; i += 40) {
        if (d[i] > 0) return true;
      }
      return false;
    }

    ui.brandSketchNewBtn?.addEventListener('click', () => {
      if (hasUnsavedMiniPaintEdits()) {
        if (!window.confirm('Layer 1 has unsaved edits in MiniPaint. Replace canvas with a new Reference Sketch?')) {
          return;
        }
      }
      engine.initBlank(800, 800);
      engine.layer0Ctx.fillStyle = studioState.brandBrief.backgroundHex || '#071018';
      engine.layer0Ctx.fillRect(0, 0, 800, 800);
      engine.render();
      studioState.sourceType = 'brand-sketch';
      studioState.sourceRel = '';
      studioState.title = `${studioState.brandBrief.brandName || 'Brand'} Reference Sketch`;
      studioState.brandRedlineMode = { active: true, kind: 'sketch', assetRel: '', assetLabel: 'Reference Sketch' };
      syncBrandRedlineBanner();
      switchSubtab('paint');
      setActiveTool('brush');
      refreshMetaAndHistogram('load');
      showToast('Draw your rough idea, then click Use Sketch in Brand Brief');
    });

    ui.brandEditSketchBtn?.addEventListener('click', async () => {
      const b = studioState.brandBrief;
      if (!b.sketchHash) return;
      const q = queryCtx();
      const url = `/api/studio/blob?hash=${encodeURIComponent(b.sketchHash)}&${q.toString()}`;
      studioState.brandRedlineMode = { active: true, kind: 'sketch', assetRel: '', assetLabel: 'Reference Sketch' };
      syncBrandRedlineBanner();
      switchSubtab('paint');
      await loadExternalImage(url, {
        sourceType: 'brand-sketch',
        title: `${b.brandName || 'Brand'} Reference Sketch`,
        focusComment: false
      });
      showToast('Edit your sketch, then click Use Sketch in Brand Brief');
    });

    ui.brandUploadRefBtn?.addEventListener('click', () => ui.brandUploadRefFile?.click());
    ui.brandUploadRefFile?.addEventListener('change', () => {
      const file = ui.brandUploadRefFile.files?.[0];
      if (!file) return;
      const rd = new FileReader();
      rd.onload = () => {
        const img = new Image();
        img.onload = async () => {
          try {
            const maxSide = 1600;
            const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
            const w = Math.max(16, Math.round((img.width || 512) * scale));
            const h = Math.max(16, Math.round((img.height || 512) * scale));
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            c.getContext('2d').drawImage(img, 0, 0, w, h);
            const pngUrl = c.toDataURL('image/png');
            const q = queryCtx();
            const res = await apiPost(`/api/branding/brief?${q.toString()}`, {
              ...pullBrandBriefFromInputs(),
              sketchDataUrl: pngUrl
            });
            applyBrandingVaultPayload(res);
            showToast(`Uploaded reference image ${file.name}`);
          } catch (err) {
            showToast(`Upload failed: ${err.message}`, true);
          }
        };
        img.onerror = () => showToast('Unsupported image file', true);
        img.src = String(rd.result || '');
      };
      rd.readAsDataURL(file);
      ui.brandUploadRefFile.value = '';
    });

    ui.brandClearSketchBtn?.addEventListener('click', async () => {
      try {
        const q = queryCtx();
        const res = await apiPost(`/api/branding/brief?${q.toString()}`, {
          ...pullBrandBriefFromInputs(),
          clearSketch: true
        });
        applyBrandingVaultPayload(res);
        showToast('Cleared reference sketch');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    function setBrandNoteTarget(rel = '', label = 'Suite Overview') {
      studioState.brandNoteTarget = { rel: String(rel || ''), label: String(label || 'Suite Overview') };
      if (ui.brandNoteTargetLabel) ui.brandNoteTargetLabel.textContent = studioState.brandNoteTarget.label;
      ui.brandCancelTargetBtn?.classList.toggle('hidden', !studioState.brandNoteTarget.rel);
    }

    ui.brandCancelTargetBtn?.addEventListener('click', () => setBrandNoteTarget('', 'Suite Overview'));

    ui.brandAddNoteBtn?.addEventListener('click', async () => {
      const comment = (ui.brandGeneralNoteInput?.value || '').trim();
      if (!comment) {
        showToast('Enter a revision comment first', true);
        ui.brandGeneralNoteInput?.focus();
        return;
      }
      try {
        const q = queryCtx();
        const res = await apiPost(`/api/branding/notes?${q.toString()}`, {
          assetRel: studioState.brandNoteTarget.rel,
          assetLabel: studioState.brandNoteTarget.label,
          comment
        });
        if (ui.brandGeneralNoteInput) ui.brandGeneralNoteInput.value = '';
        setBrandNoteTarget('', 'Suite Overview');
        applyBrandingVaultPayload(res);
        showToast('Added branding revision note');
      } catch (err) {
        showToast(`Failed adding note: ${err.message}`, true);
      }
    });

    ui.brandNoteFilterBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        studioState.brandNoteFilter = btn.dataset.brandNoteFilter || 'open';
        ui.brandNoteFilterBtns.forEach((b) => b.classList.toggle('active', b.dataset.brandNoteFilter === studioState.brandNoteFilter));
        renderBrandNotesQueue();
      });
    });

    function renderBrandNotesQueue() {
      const all = Array.isArray(studioState.brandingNotes) ? studioState.brandingNotes : [];
      const openNotes = all.filter((n) => n.status === 'open');
      if (ui.brandTabNoteCount) ui.brandTabNoteCount.textContent = String(openNotes.length);
      if (ui.brandSendOpenBtn) {
        ui.brandSendOpenBtn.textContent = `Send Open Revisions (${openNotes.length})...`;
        ui.brandSendOpenBtn.disabled = openNotes.length === 0;
      }
      const filtered =
        studioState.brandNoteFilter === 'all' ? all : all.filter((n) => n.status === studioState.brandNoteFilter);
      if (ui.brandNoteCount) ui.brandNoteCount.textContent = String(filtered.length);
      if (!ui.brandNotesList) return;
      if (!filtered.length) {
        ui.brandNotesList.innerHTML = `<div class="notes-empty">No ${esc(studioState.brandNoteFilter)} branding revisions yet. Use <b>+ Comment</b> or <b>Redline in MiniPaint</b> on any asset below.</div>`;
        return;
      }
      const q = queryCtx();
      ui.brandNotesList.innerHTML = filtered
        .map((n) => {
          const thumbHtml = n.redlineHash
            ? `<div class="rev-thumb-grid"><figure><figcaption>Redline Markup</figcaption><img src="/api/studio/blob?hash=${encodeURIComponent(n.redlineHash)}&${q.toString()}" alt="Redline"></figure></div>`
            : '';
          const toggleNext = n.status === 'open' ? 'resolved' : 'open';
          const toggleLabel = n.status === 'open' ? 'Mark Resolved' : 'Reopen';
          return (
            `<div class="note-card" data-brand-note-id="${esc(n.id)}">` +
            `<div class="note-head"><strong>${esc(n.assetLabel || 'Suite Overview')}</strong><span class="item-status-tag ${esc(n.status)}">${esc(n.status)}</span></div>` +
            (n.assetRel ? `<div class="dropdown-hint">${esc(n.assetRel)}</div>` : '') +
            `<div class="note-text">${esc(n.comment)}</div>` +
            thumbHtml +
            `<div class="action-cluster">` +
            (n.assetRel ? `<button type="button" class="btn btn-sm" data-bn-redline="${esc(n.assetRel)}" data-bn-label="${esc(n.assetLabel)}">Redline</button>` : '') +
            `<button type="button" class="btn btn-sm" data-bn-status="${esc(n.id)}" data-next="${toggleNext}">${toggleLabel}</button>` +
            `<button type="button" class="btn btn-danger btn-sm" data-bn-del="${esc(n.id)}">Delete</button>` +
            `</div></div>`
          );
        })
        .join('');

      ui.brandNotesList.querySelectorAll('[data-bn-redline]').forEach((b) => {
        b.addEventListener('click', () => {
          loadProjectAssetIntoMiniPaintForRedline(b.dataset.bnRedline, b.dataset.bnLabel).catch((e) => showToast(e.message, true));
        });
      });
      ui.brandNotesList.querySelectorAll('[data-bn-status]').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            await apiPost(`/api/studio/status?${queryCtx().toString()}`, {
              brandingNoteIds: [b.dataset.bnStatus],
              status: b.dataset.next
            });
            await discoverBranding();
          } catch (err) {
            showToast(err.message, true);
          }
        });
      });
      ui.brandNotesList.querySelectorAll('[data-bn-del]').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            const res = await apiPost(`/api/branding/notes-delete?${queryCtx().toString()}`, { id: b.dataset.bnDel });
            applyBrandingVaultPayload(res);
          } catch (err) {
            showToast(err.message, true);
          }
        });
      });
    }

    function buildBrandAgentPrompt({ openNotesOnly = false } = {}) {
      const b = pullBrandBriefFromInputs();
      const allNotes = Array.isArray(studioState.brandingNotes) ? studioState.brandingNotes : [];
      const openNotes = allNotes.filter((n) => n.status === 'open');
      const notesToInclude = openNotesOnly ? openNotes : allNotes.filter((n) => n.status !== 'resolved');
      const contrasts = computeBrandContrasts(b);
      const cleanBadge = String(b.badge || '').trim();

      const lines = [
        `# AgentMagick Bespoke Brand Suite Request — ${b.brandName || 'Project'}`,
        '',
        'Please author or refine `./branding/generate.py` (AgentMagick `BaseVectorBuilder` bespoke SVG mark + typography + ImageMagick/Resvg rasterizer) using the tokens and revision feedback below, then execute `python generate.py --config brand_tokens.json --output .` inside `./branding/`.',
        '',
        '## 1. Brand Identity & Tokens (`./branding/brand_tokens.json`)',
        `- **Brand Name:** ${b.brandName || 'Briskli'}`,
        `- **Tagline:** ${b.tagline || '(none)'}`,
        `- **Badge Pill:** ${cleanBadge || '(none)'}`,
        `- **Output Directory:** \`./${studioState.brandingOutDir || 'branding'}/\``,
        `- **Existing \`generate.py\`:** ${studioState.brandingHasGeneratePy ? 'YES (update existing builder)' : 'NO (create bespoke ./branding/generate.py)'}`,
        '',
        '```json',
        JSON.stringify(
          {
            brand: { name: b.brandName, tagline: b.tagline, ...(cleanBadge ? { badge_label: cleanBadge } : {}) },
            colors: {
              primary: b.primaryHex,
              accent: b.accentHex,
              secondary: b.secondaryHex,
              canvas_dark: b.backgroundHex,
              canvas_dark_secondary: b.surfaceHex,
              light: '#FFFFFF'
            }
          },
          null,
          2
        ),
        '```',
        '',
        '## 2. WCAG 2.2 AAA Contrast Gate',
        ...contrasts.map((c) => `- ${c.pair}: **${c.ratio.toFixed(2)}:1** (${c.ratio >= 7.0 ? 'AAA PASS' : 'FAIL < 7:1'})`),
        '',
        '## 3. Creative Direction & Motif Brief',
        b.direction?.trim() || '_No custom direction entered — derive bespoke domain mark from project context and palette above._'
      ];

      if (b.sketchPath) {
        lines.push('', '## 4. MiniPaint Concept Sketch Reference', `- Inspect attached sketch PNG: \`${b.sketchPath}\``);
      }

      if (notesToInclude.length) {
        lines.push('', `## 5. Open Per-Asset Revision Comments (${notesToInclude.length})`);
        notesToInclude.forEach((n, idx) => {
          const target = n.assetRel ? `\`${n.assetRel}\`` : n.assetLabel || 'Suite Overview';
          lines.push(`${idx + 1}. **${target}**: ${n.comment}`);
          if (n.redlinePath) {
            lines.push(`   - Redline PNG: \`${n.redlinePath}\``);
          }
        });
      }

      return {
        text: lines.join('\n'),
        brandingNoteIds: notesToInclude.map((n) => n.id)
      };
    }

    function renderBrandHeroPreview(svgMarkup) {
      if (!ui.brandSvgPreview) return;
      const b = studioState.brandBrief;
      if (svgMarkup) {
        ui.brandSvgPreview.innerHTML =
          `<div class="note-head"><h4>Active Suite Vector Specimen</h4><button id="btn-expand-specimen" type="button" class="btn btn-sm">Expand Specimen</button></div>` +
          `<div class="brand-spec-tile"><div class="brand-spec-canvas">${svgMarkup}</div></div>`;
        const btn = document.getElementById('btn-expand-specimen');
        const openHero = () => {
          const allAssets = Array.isArray(studioState.brandingAssets) ? studioState.brandingAssets : [];
          if (allAssets.length) {
            const q = queryCtx();
            const fullList = allAssets.map((a) => ({
              name: a.name,
              rel: a.rel,
              assetRel: a.rel,
              url: `/api/studio/project-image?rel=${encodeURIComponent(a.rel)}&${q.toString()}`
            }));
            let idx = fullList.findIndex((x) => x.rel.endsWith('master_variants/variant_badge_container.svg'));
            if (idx < 0) idx = fullList.findIndex((x) => x.rel.endsWith('master_variants/variant_standalone_transparent.svg'));
            if (idx < 0) idx = fullList.findIndex((x) => x.rel.toLowerCase().endsWith('.svg'));
            if (idx >= 0) {
              openAssetLightbox(fullList, idx);
              return;
            }
          }
          if (studioState.activeLightboxBlobUrl) {
            URL.revokeObjectURL(studioState.activeLightboxBlobUrl);
            studioState.activeLightboxBlobUrl = '';
          }
          const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
          const blobUrl = URL.createObjectURL(blob);
          studioState.activeLightboxBlobUrl = blobUrl;
          openAssetLightbox(
            [{ name: `${b.brandName || 'Briskli'} — Vector Specimen`, rel: 'master_variants/variant_badge_container.svg', url: blobUrl, assetRel: '' }],
            0
          );
        };
        btn?.addEventListener('click', openHero);
      } else {
        ui.brandSvgPreview.innerHTML =
          `<div class="notes-empty">No bespoke vector mark compiled yet. Fill out the Brand Brief, attach an optional reference image if desired, and click <b>Send Brand Prompt...</b> (or click <b>Re-Compile Rasters (ImageMagick)</b>).</div>`;
      }
    }

    ui.brandCatBtns.forEach((b) => {
      b.addEventListener('click', () => {
        studioState.brandCat = b.dataset.brandCat || 'all';
        ui.brandCatBtns.forEach((x) => x.classList.toggle('active', x.dataset.brandCat === studioState.brandCat));
        renderBrandGallery(studioState.brandingAssets);
      });
    });

    function renderBrandGallery(assets) {
      if (!ui.brandAssetsGrid) return;
      studioState.brandingAssets = Array.isArray(assets) ? assets : [];
      const filtered =
        studioState.brandCat === 'all'
          ? studioState.brandingAssets
          : studioState.brandingAssets.filter((a) => a.category === studioState.brandCat || (a.rel && a.rel.includes(studioState.brandCat)));
      const sliced = filtered.slice(0, 60);
      studioState.brandingFilteredAssets = sliced;
      if (ui.brandAssetCount) ui.brandAssetCount.textContent = String(studioState.brandingAssets.length);
      if (ui.brandTabAssetCount) ui.brandTabAssetCount.textContent = String(studioState.brandingAssets.length);
      if (!sliced.length) {
        ui.brandAssetsGrid.innerHTML =
          '<div class="notes-empty">No compiled assets match this filter yet. Send Brand Prompt to the main chat model or click <b>Re-Compile Rasters (ImageMagick)</b>.</div>';
        return;
      }
      const q = queryCtx();
      const lightboxList = sliced.map((a) => ({
        name: a.name,
        rel: a.rel,
        assetRel: a.rel,
        url: `/api/studio/project-image?rel=${encodeURIComponent(a.rel)}&${q.toString()}`
      }));
      ui.brandAssetsGrid.innerHTML = sliced
        .map((a, idx) => {
          const imgUrl = lightboxList[idx].url;
          const surf = inferAssetSurface(a.rel);
          const surfClass = surf === 'light' ? ' surface-light' : surf === 'dark' ? ' surface-dark' : '';
          return (
            `<div class="brand-asset-card">` +
            `<button type="button" class="brand-asset-thumb${surfClass}" data-brand-expand="${idx}" title="Click to expand full-size preview"><img src="${imgUrl}" alt="${esc(a.rel)}"><span class="expand-pill">Expand</span></button>` +
            `<div class="brand-asset-meta"><strong>${esc(a.name)}</strong><div class="dropdown-hint">${esc(a.rel)}</div></div>` +
            `<div class="brand-asset-actions">` +
            `<button type="button" class="btn btn-sm" data-brand-comment="${esc(a.rel)}" data-brand-label="${esc(a.name)}">+ Comment</button>` +
            `<button type="button" class="btn btn-sm" data-brand-redline="${esc(a.rel)}" data-brand-label="${esc(a.name)}">Redline in MiniPaint</button>` +
            `</div></div>`
          );
        })
        .join('');

      ui.brandAssetsGrid.querySelectorAll('[data-brand-expand]').forEach((b) => {
        b.addEventListener('click', () => {
          const idx = Number.parseInt(b.dataset.brandExpand || '0', 10) || 0;
          openAssetLightbox(lightboxList, idx);
        });
      });
      ui.brandAssetsGrid.querySelectorAll('[data-brand-comment]').forEach((b) => {
        b.addEventListener('click', () => {
          setBrandNoteTarget(b.dataset.brandComment, b.dataset.brandLabel);
          if (studioState.brandSection !== 'all') {
            switchBrandSection('revisions');
          }
          ui.brandGeneralNoteInput?.focus();
          ui.brandGeneralNoteInput?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      });
      ui.brandAssetsGrid.querySelectorAll('[data-brand-redline]').forEach((b) => {
        b.addEventListener('click', () => {
          loadProjectAssetIntoMiniPaintForRedline(b.dataset.brandRedline, b.dataset.brandLabel).catch((e) => showToast(e.message, true));
        });
      });
    }

    async function discoverBranding() {
      renderBrandPalettePresets();
      try {
        const q = queryCtx();
        const res = await apiGet(`/api/branding/discover?${q.toString()}`);
        studioState.brandingOutDir = res.brandRelDir || 'branding';
        studioState.brandingHasGeneratePy = Boolean(res.hasGeneratePy);
        studioState.brandingDossierDoc = res.dossierRel || '';
        studioState.brandingPreviewSvg = res.found && res.assets?.length ? res.previewSvg || '' : '';
        if (ui.brandDirLabel) {
          ui.brandDirLabel.textContent = `./${studioState.brandingOutDir}/`;
        }
        if (ui.brandGeneratorPill) {
          ui.brandGeneratorPill.textContent = studioState.brandingHasGeneratePy ? 'generate.py active' : 'Prompt Composer';
          ui.brandGeneratorPill.className = `item-status-tag ${studioState.brandingHasGeneratePy ? 'open' : 'sent'}`;
        }
        ui.brandFallbackControls?.classList.toggle('hidden', studioState.brandingHasGeneratePy);
        studioState.brandingAssets = Array.isArray(res.assets) ? res.assets : [];
        applyBrandingVaultPayload(res);
        renderBrandHeroPreview(studioState.brandingPreviewSvg);
        if (ui.brandOpenDossierBtn) ui.brandOpenDossierBtn.disabled = !studioState.brandingDossierDoc;
        renderBrandGallery(res.assets || []);
      } catch (err) {
        if (ui.brandDirLabel) ui.brandDirLabel.textContent = `Offline (${err.message})`;
        renderBrandContrastMatrix();
      }
    }

    ui.brandRefreshBtn?.addEventListener('click', () => {
      discoverBranding().then(() => showToast('Refreshed branding suite'));
    });

    ui.brandSendPromptBtn?.addEventListener('click', async () => {
      try {
        await saveBrandBriefNow();
        const compiled = buildBrandAgentPrompt({ openNotesOnly: false });
        openSendDrawer({
          text: compiled.text,
          label: 'AgentMagick Brand Prompt — review or edit before sending to Agent',
          dispatchedIds: { brandingNoteIds: compiled.brandingNoteIds }
        });
      } catch (err) {
        showToast(err.message, true);
      }
    });

    ui.brandSendOpenBtn?.addEventListener('click', async () => {
      try {
        await saveBrandBriefNow();
        const compiled = buildBrandAgentPrompt({ openNotesOnly: true });
        openSendDrawer({
          text: compiled.text,
          label: `Open Branding Revisions (${compiled.brandingNoteIds.length}) — review before sending`,
          dispatchedIds: { brandingNoteIds: compiled.brandingNoteIds }
        });
      } catch (err) {
        showToast(err.message, true);
      }
    });

    ui.brandFallbackShape?.addEventListener('change', () => {
      studioState.brandFallbackShape = ui.brandFallbackShape.value || 'prism';
    });
    ui.brandFallbackRadius?.addEventListener('input', () => {
      const r = Math.max(0, Math.min(240, Number(ui.brandFallbackRadius.value) || 0));
      studioState.brandFallbackRadius = r;
      if (ui.brandFallbackRadiusVal) ui.brandFallbackRadiusVal.textContent = `${r}px`;
    });

    ui.brandCompileBtn?.addEventListener('click', async () => {
      try {
        await saveBrandBriefNow();
        showToast('Re-compiling rasters with ImageMagick...');
        const q = queryCtx();
        const b = studioState.brandBrief;
        const fallbackShape = ui.brandFallbackShape?.value || studioState.brandFallbackShape || 'prism';
        const fallbackRadius = Number(ui.brandFallbackRadius?.value ?? studioState.brandFallbackRadius ?? 140);
        const res = await apiPost(`/api/branding/compile?${q.toString()}`, {
          brandDir: studioState.brandingOutDir,
          config: {
            brand: { name: b.brandName, tagline: b.tagline, badge_label: b.badge },
            ...(!studioState.brandingHasGeneratePy
              ? { shape: fallbackShape, geometry: { cornerRadius: fallbackRadius } }
              : {}),
            colors: {
              primary: b.primaryHex,
              accent: b.accentHex,
              secondary: b.secondaryHex,
              canvas_dark: b.backgroundHex,
              canvas_dark_secondary: b.surfaceHex,
              light: '#FFFFFF'
            }
          }
        });
        studioState.brandingDossierDoc = res.dossierRel || '';
        studioState.brandingAssets = Array.isArray(res.assets) ? res.assets : [];
        if (ui.brandOpenDossierBtn) ui.brandOpenDossierBtn.disabled = !studioState.brandingDossierDoc;
        renderBrandHeroPreview(res.previewSvg || '');
        renderBrandGallery(res.assets || []);
        await discoverBranding();
        if (studioState.brandSection === 'brief') {
          switchBrandSection('gallery');
        }
        if (res.magickUsed === false) {
          showToast(
            res.magickWarning || `Compiled ${res.assetCount} assets without ImageMagick (fallback preview rasters used)`,
            true
          );
        } else {
          showToast(`Compiled ${res.assetCount} assets (${res.generatorMode || 'ok'})`);
        }
      } catch (err) {
        showToast(`Branding compile failed: ${err.message}`, true);
      }
    });

    ui.brandOpenDossierBtn?.addEventListener('click', () => {
      if (!studioState.brandingDossierDoc) return;
      closeStudio();
      loadDocument(studioState.brandingDossierDoc, '', true);
    });

    ui.brandFreeVramBtn?.addEventListener('click', async () => {
      try {
        await apiPost('/api/studio/worker-stop', {});
        showToast('Stopped Python AI/Magick worker (freed RAM/VRAM)');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    return {
      isOpen: () => studioState.isOpen,
      openStudio,
      closeStudio,
      loadExternalImage,
      loadProjectImage,
      refreshProjectImages,
      refreshRevisions,
      refreshBranding: discoverBranding,
      setActiveTool
    };
  };
})();
