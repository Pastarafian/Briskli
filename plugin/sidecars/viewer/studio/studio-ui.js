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

  const BRAND_TEMPLATES = [
    { id: 'prism', label: 'Prism' },
    { id: 'shield', label: 'Shield' },
    { id: 'hex', label: 'Hex' },
    { id: 'monogram', label: 'Monogram' },
    { id: 'orbit', label: 'Orbit' },
    { id: 'diamond', label: 'Diamond' },
    { id: 'ring', label: 'Ring' },
    { id: 'custom', label: 'Custom SVG' }
  ];

  const BRAND_PALETTES = [
    { id: 'indigo', label: 'Indigo', dark: '#090d16', primary: '#6366f1', accent: '#06b6d4' },
    { id: 'cyber', label: 'Cyber', dark: '#071018', primary: '#38e2f8', accent: '#4ade80' },
    { id: 'emerald', label: 'Emerald', dark: '#07130e', primary: '#22c55e', accent: '#38bdf8' },
    { id: 'amber', label: 'Solar', dark: '#140e06', primary: '#f59e0b', accent: '#fef08a' },
    { id: 'crimson', label: 'Crimson', dark: '#16080c', primary: '#f43f5e', accent: '#fb923c' },
    { id: 'mono', label: 'Mono Ink', dark: '#0c1017', primary: '#f8fafc', accent: '#94a3b8' }
  ];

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
    return ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(1);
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
      redoBtn: $('btn-studio-redo'),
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
      textInputWrap: $('studio-text-prompt-wrap'),
      textInput: $('studio-text-prompt-input'),
      textOkBtn: $('btn-text-prompt-ok'),
      textCancelBtn: $('btn-text-prompt-cancel'),
      autoCensorBtn: $('btn-auto-censor'),
      censorWarnBar: $('studio-censor-warn'),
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
      revFilterBtns: document.querySelectorAll('[data-rev-filter]'),
      inspTabs: document.querySelectorAll('[data-insp-tab]'),
      inspPanes: document.querySelectorAll('[data-insp-pane]'),
      // Visual Branding Suite controls
      brandDirLabel: $('brand-discovered-dir'),
      brandNameInput: $('brand-name-input'),
      brandTaglineInput: $('brand-tagline-input'),
      brandBadgeInput: $('brand-badge-input'),
      brandTemplateGrid: $('brand-template-grid'),
      brandCustomBox: $('brand-custom-svg-box'),
      brandCustomInput: $('brand-custom-svg-input'),
      brandUploadSvgBtn: $('btn-brand-upload-svg'),
      brandUploadSvgFile: $('brand-upload-svg-file'),
      brandPaletteGrid: $('brand-palette-presets'),
      brandPrimaryInput: $('brand-primary-color'),
      brandAccentInput: $('brand-accent-color'),
      brandCanvasInput: $('brand-canvas-color'),
      brandRadiusInput: $('brand-radius-input'),
      brandRadiusVal: $('brand-radius-val'),
      brandGlowToggle: $('brand-glow-toggle'),
      brandAaaPill: $('brand-aaa-pill'),
      brandSlmInput: $('brand-slm-input'),
      brandSlmRunBtn: $('btn-brand-slm-run'),
      brandToPaintBtn: $('btn-brand-to-paint'),
      brandDownloadSvgBtn: $('btn-brand-download-svg'),
      brandCompileBtn: $('btn-brand-compile'),
      brandFreeVramBtn: $('btn-brand-free-vram'),
      brandOpenDossierBtn: $('btn-brand-open-dossier'),
      brandSlmLog: $('brand-slm-log'),
      brandSvgPreview: $('brand-svg-preview'),
      brandAssetsGrid: $('brand-assets-grid'),
      brandAssetCount: $('brand-asset-count'),
      brandStageBtns: document.querySelectorAll('[data-brand-stage]'),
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
      projectImages: [],
      revisions: [],
      brandStage: 'board',
      brandCat: 'all',
      brandingDirty: false,
      brandingOutDir: 'branding',
      brandingDossierDoc: '',
      brandingAssets: [],
      brandSpec: {
        brand: { name: 'Briskli', tagline: 'VECTOR-TO-RASTER ASSET ENGINE', badge_label: 'PRODUCTION SUITE' },
        shape: 'prism',
        customSvg: '',
        colors: { primary: '#6366f1', accent: '#06b6d4', canvas_dark: '#090d16', light: '#ffffff' },
        geometry: { strokeWidth: 6, cornerRadius: 140, glow: true }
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
        ui.undoBtn.textContent = `Undo (${counts.undo})`;
        ui.undoBtn.disabled = counts.undo === 0;
      }
      if (ui.redoBtn) {
        ui.redoBtn.textContent = `Redo (${counts.redo})`;
        ui.redoBtn.disabled = counts.redo === 0;
      }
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
      ui.cropApplyBtn?.classList.toggle('hidden', !(engine.activeMarquee && engine.activeMarquee.w >= 8 && engine.activeMarquee.h >= 8));
      syncHistoryButtons();
      if (reason === 'load' && ui.canvasStage) {
        const fitted = engine.fitToContainer(ui.canvasStage);
        ui.dimPill.textContent = `${engine.width}x${engine.height}px (${Math.round(fitted * 100)}%)`;
        if (ui.zoomSelect) ui.zoomSelect.value = 'fit';
      }
    }

    engine = new window.BriskliTwoLayerEngine(ui.canvas, (reason, detail) => {
      if (reason === 'eyedropper' && detail?.color) {
        ui.colorPrimary.value = detail.color;
        showToast(`Sampled color ${detail.color}`);
      } else if (reason === 'clone_source') {
        showToast(`Clone source set (${detail.x}, ${detail.y})`);
      } else if (reason === 'text_prompt') {
        studioState.pendingTextPos = detail;
        ui.textInputWrap?.classList.remove('hidden');
        ui.textInput.value = '';
        ui.textInput.focus();
      } else if (reason === 'polygon_point') {
        showToast(`Polygon vertex #${detail.count} (press Enter or double-click to close)`);
      } else if (reason === 'point_censor_click') {
        runPointCensor(detail.x, detail.y);
      } else if (reason === 'magic_wand') {
        showToast(`Magic Wand selected ${detail.bounds.w}x${detail.bounds.h}px`);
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
      ui.subtabPaint?.classList.toggle('active', studioState.activeSubtab === 'paint');
      ui.subtabBranding?.classList.toggle('active', studioState.activeSubtab === 'branding');
      ui.paintPane?.classList.toggle('hidden', studioState.activeSubtab !== 'paint');
      ui.brandingPane?.classList.toggle('hidden', studioState.activeSubtab !== 'branding');
      if (studioState.activeSubtab === 'branding') {
        discoverBranding();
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
      } else {
        engine.setZoom(Number(val));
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
        refreshMetaAndHistogram();
      },
      { passive: false }
    );

    ui.clearLayer1Btn?.addEventListener('click', () => {
      engine.clearLayer1();
      showToast('Cleared Layer 1 (Original Layer 0 preserved)');
    });
    ui.delObjBtn?.addEventListener('click', () => {
      if (!engine.deleteSelectedObject()) showToast('Select an annotation with Select (V) first', true);
    });

    ui.shortcutsBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const hidden = ui.shortcutsPopover?.classList.toggle('hidden');
      ui.shortcutsBtn.setAttribute('aria-expanded', hidden ? 'false' : 'true');
    });

    document.querySelectorAll('[data-studio-swatch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const col = btn.dataset.studioSwatch;
        engine.strokeColor = col;
        if (ui.colorPrimary) ui.colorPrimary.value = col;
      });
    });

    ui.swapColorsBtn?.addEventListener('click', () => {
      const a = ui.colorPrimary.value;
      const b = ui.colorFill.value;
      ui.colorPrimary.value = b;
      ui.colorFill.value = a;
      engine.strokeColor = b;
      engine.fillColor = a;
    });

    ui.colorPrimary?.addEventListener('input', () => {
      engine.strokeColor = ui.colorPrimary.value;
    });
    ui.colorFill?.addEventListener('input', () => {
      engine.fillColor = ui.colorFill.value;
    });
    ui.fillToggle?.addEventListener('change', () => {
      engine.fillShape = Boolean(ui.fillToggle.checked);
    });
    ui.strokeSize?.addEventListener('input', () => {
      engine.lineWidth = Number(ui.strokeSize.value) || 4;
      if (ui.strokeSizeVal) ui.strokeSizeVal.textContent = `${engine.lineWidth}px`;
    });
    ui.opacityInput?.addEventListener('input', () => {
      const pct = Number(ui.opacityInput.value) || 100;
      engine.opacity = pct / 100;
      if (ui.opacityVal) ui.opacityVal.textContent = `${pct}%`;
    });
    ui.toleranceInput?.addEventListener('input', () => {
      engine.tolerance = Number(ui.toleranceInput.value) || 24;
      if (ui.toleranceVal) ui.toleranceVal.textContent = String(engine.tolerance);
    });
    ui.fontSizeInput?.addEventListener('input', () => {
      engine.fontSize = Number(ui.fontSizeInput.value) || 18;
    });
    ui.censorModeSelect?.addEventListener('change', () => {
      engine.censorMode = ui.censorModeSelect.value || 'solid';
    });

    ui.cropApplyBtn?.addEventListener('click', () => {
      const m = engine.activeMarquee;
      if (!m || m.w < 8 || m.h < 8) return;
      engine.cropToRect(m.x, m.y, m.w, m.h);
      showToast(`Cropped to ${m.w}x${m.h}px`);
    });

    ui.textOkBtn?.addEventListener('click', () => {
      const pos = studioState.pendingTextPos || { x: 40, y: 40 };
      engine.addTextObject(pos.x, pos.y, ui.textInput.value);
      studioState.pendingTextPos = null;
      ui.textInputWrap?.classList.add('hidden');
    });
    ui.textCancelBtn?.addEventListener('click', () => {
      studioState.pendingTextPos = null;
      ui.textInputWrap?.classList.add('hidden');
    });
    ui.textInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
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

    function resetGradingControls({ clearPreview = true } = {}) {
      if (ui.brightInput) ui.brightInput.value = '0';
      if (ui.contrastInput) ui.contrastInput.value = '0';
      if (ui.hueInput) ui.hueInput.value = '0';
      if (ui.satInput) ui.satInput.value = '0';
      if (ui.gammaInput) ui.gammaInput.value = '1';
      if (ui.invertCheck) ui.invertCheck.checked = false;
      if (clearPreview) engine.clearGradingPreview();
    }

    [ui.brightInput, ui.contrastInput, ui.hueInput, ui.satInput, ui.gammaInput, ui.invertCheck].forEach((el) => {
      el?.addEventListener('input', () => engine.setGradingPreview(currentGradingParams()));
      el?.addEventListener('change', () => engine.setGradingPreview(currentGradingParams()));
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

    // AI Censoring
    async function runAutoCensor() {
      try {
        showToast('Running offline PII & vision auto-censoring...');
        const q = queryCtx();
        const bundle = engine.exportCompactDiffBundle();
        const res = await apiPost(`/api/studio/censor/auto?${q.toString()}`, { imageDataUrl: bundle.editedDataUrl });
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
        if (!studioState.isOpen) return;

        if (!ui.shortcutsPopover?.classList.contains('hidden') && e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          ui.shortcutsPopover.classList.add('hidden');
          return;
        }

        if (studioState.activeSubtab !== 'paint') return;

        const ae = document.activeElement;
        const inCommentOrInput =
          ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.isContentEditable);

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
            return;
          }
          if (engine.activeMarquee) {
            e.preventDefault();
            e.stopImmediatePropagation();
            engine.activeMarquee = null;
            engine.render();
            refreshMetaAndHistogram();
            return;
          }
          if (engine.selectedObjectId) {
            e.preventDefault();
            e.stopImmediatePropagation();
            engine.selectedObjectId = '';
            engine.render();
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
          refreshMetaAndHistogram();
          return;
        }
        if (mod && e.key === '-') {
          e.preventDefault();
          engine.setZoom(engine.zoom - 0.25);
          refreshMetaAndHistogram();
          return;
        }
        if (mod && e.key === '0') {
          e.preventDefault();
          engine.fitToContainer(ui.canvasStage);
          if (ui.zoomSelect) ui.zoomSelect.value = 'fit';
          refreshMetaAndHistogram();
          return;
        }
        if (!mod && e.key === '1') {
          e.preventDefault();
          engine.setZoom(1);
          if (ui.zoomSelect) ui.zoomSelect.value = '1';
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
          engine.deleteSelectedObject();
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
          engine.lineWidth = nextW;
          if (ui.strokeSize) ui.strokeSize.value = String(nextW);
          if (ui.strokeSizeVal) ui.strokeSizeVal.textContent = `${nextW}px`;
          showToast(`Brush size ${nextW}px`);
          return;
        }
        if (e.key === 'Enter') {
          if (engine.activeMarquee && engine.activeMarquee.w >= 8 && engine.activeMarquee.h >= 8) {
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
    // Visual AgentMagick Branding Suite (Instant Client-Side SVG + 39-Asset Compile)
    // =========================================================================
    function enrichedSpec(rawSpec = studioState.brandSpec) {
      const c = rawSpec.colors || {};
      const pri = c.primary || '#6366f1';
      const acc = c.accent || '#06b6d4';
      const dark = c.canvas_dark || c.dark || '#090d16';
      return {
        brand: {
          name: (rawSpec.brand?.name || 'Briskli').trim() || 'Briskli',
          tagline: (rawSpec.brand?.tagline || 'VECTOR-TO-RASTER ASSET ENGINE').trim(),
          badge_label: (rawSpec.brand?.badge_label || 'PRODUCTION SUITE').trim()
        },
        shape: rawSpec.shape || 'prism',
        customSvg: rawSpec.customSvg || '',
        colors: {
          primary: pri,
          primary_light: c.primary_light || mixHex(pri, '#ffffff', 0.32),
          primary_dark: c.primary_dark || mixHex(pri, '#000000', 0.32),
          accent: acc,
          accent_light: c.accent_light || mixHex(acc, '#ffffff', 0.32),
          accent_dark: c.accent_dark || mixHex(acc, '#000000', 0.32),
          highlight: '#ffffff',
          canvas_dark: dark,
          canvas_dark_secondary: mixHex(dark, '#000000', 0.35),
          light: '#ffffff'
        },
        geometry: {
          strokeWidth: Number(rawSpec.geometry?.strokeWidth || 6),
          cornerRadius: Number(rawSpec.geometry?.cornerRadius ?? 140),
          glow: rawSpec.geometry?.glow !== false
        }
      };
    }

    let svgSeq = 0;
    function clientSvgDefs(spec, pfx) {
      const c = spec.colors;
      const glowFilter = spec.geometry.glow
        ? `<filter id="${pfx}-glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="10" result="blur"/><feComposite in="SourceGraphic" in2="blur" operator="over"/></filter>`
        : '';
      return (
        `<linearGradient id="${pfx}-pri" x1="0%" y1="100%" x2="100%" y2="0%">` +
        `<stop offset="0%" stop-color="${c.primary_dark}"/><stop offset="50%" stop-color="${c.primary}"/><stop offset="100%" stop-color="${c.primary_light}"/></linearGradient>` +
        `<linearGradient id="${pfx}-acc" x1="0%" y1="0%" x2="100%" y2="100%">` +
        `<stop offset="0%" stop-color="${c.accent_light}"/><stop offset="50%" stop-color="${c.accent}"/><stop offset="100%" stop-color="${c.accent_dark}"/></linearGradient>` +
        `<linearGradient id="${pfx}-bg" x1="0%" y1="0%" x2="100%" y2="100%">` +
        `<stop offset="0%" stop-color="${c.canvas_dark}"/><stop offset="100%" stop-color="${c.canvas_dark_secondary}"/></linearGradient>` +
        glowFilter
      );
    }

    function clientMarkElements(spec, pfx, monoColor = null, shapeOverride = null) {
      const shape = shapeOverride || spec.shape;
      const c = spec.colors;
      const st = spec.geometry.strokeWidth;
      const priF = monoColor || `url(#${pfx}-pri)`;
      const accF = monoColor || `url(#${pfx}-acc)`;
      const hi = monoColor || c.highlight;

      if (shape === 'custom' && spec.customSvg) {
        return spec.customSvg;
      }
      if (shape === 'shield') {
        return (
          `<circle cx="300" cy="300" r="228" fill="${priF}" opacity="0.08"/>` +
          `<path d="M300 84 L484 156 V306 C484 416 400 486 300 524 C200 486 116 416 116 306 V156 Z" fill="none" stroke="${priF}" stroke-width="${st * 2.8}" stroke-linejoin="round"/>` +
          `<polygon points="300,176 404,296 300,418 196,296" fill="${accF}" opacity="0.92"/>`
        );
      }
      if (shape === 'hex') {
        return (
          `<polygon points="300,76 494,188 494,412 300,524 106,412 106,188" fill="none" stroke="${priF}" stroke-width="${st * 2.8}" stroke-linejoin="round"/>` +
          `<polygon points="300,152 428,226 428,374 300,448 172,374 172,226" fill="${accF}" opacity="0.88"/>`
        );
      }
      if (shape === 'monogram') {
        const init = esc(initialsFromName(spec.brand.name));
        return (
          `<rect x="96" y="96" width="408" height="408" rx="92" fill="none" stroke="${priF}" stroke-width="${st * 2.6}"/>` +
          `<text x="300" y="346" fill="${accF}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="196" font-weight="800" text-anchor="middle">${init}</text>` +
          `<line x1="176" y1="422" x2="424" y2="422" stroke="${hi}" stroke-width="${st * 1.4}" stroke-linecap="round"/>`
        );
      }
      if (shape === 'orbit') {
        return (
          `<circle cx="300" cy="300" r="168" fill="none" stroke="${priF}" stroke-width="${st * 2.4}"/>` +
          `<ellipse cx="300" cy="300" rx="236" ry="88" transform="rotate(-26 300 300)" fill="none" stroke="${accF}" stroke-width="${st * 2.4}"/>` +
          `<circle cx="300" cy="300" r="56" fill="${priF}"/><circle cx="484" cy="212" r="24" fill="${hi}"/>`
        );
      }
      if (shape === 'diamond') {
        return (
          `<polygon points="300,72 528,300 300,528 72,300" fill="none" stroke="${priF}" stroke-width="${st * 2.8}" stroke-linejoin="round"/>` +
          `<polygon points="300,154 446,300 300,446 154,300" fill="${accF}" opacity="0.9"/>`
        );
      }
      if (shape === 'ring') {
        return (
          `<circle cx="300" cy="300" r="204" fill="none" stroke="${priF}" stroke-width="${st * 3.4}"/>` +
          `<circle cx="300" cy="300" r="118" fill="none" stroke="${accF}" stroke-width="${st * 2.4}"/>` +
          `<circle cx="300" cy="300" r="38" fill="${hi}"/>`
        );
      }
      const glowA = !monoColor && spec.geometry.glow ? ` filter="url(#${pfx}-glow)"` : '';
      return (
        `<circle cx="300" cy="300" r="220" fill="${priF}" opacity="0.09"/>` +
        `<circle cx="300" cy="300" r="212.5" fill="none" stroke="${monoColor || c.primary}" stroke-width="2" opacity="0.4"/>` +
        `<g${glowA}>` +
        `<polygon points="172.5,130 242.5,130 512.5,300 442.5,300" fill="${priF}"/>` +
        `<polygon points="172.5,470 242.5,470 512.5,300 442.5,300" fill="${priF}" opacity="0.82"/>` +
        `<polygon points="172.5,130 242.5,130 302.5,210 232.5,210" fill="${accF}" opacity="0.92"/>` +
        `<polygon points="172.5,470 242.5,470 302.5,390 232.5,390" fill="${priF}" opacity="0.72"/>` +
        `<polygon points="232.5,210 302.5,210 432.5,300 372.5,300" fill="${accF}"/>` +
        `<polygon points="232.5,390 302.5,390 432.5,300 372.5,300" fill="${accF}" opacity="0.76"/>` +
        `</g>` +
        `<line x1="442.5" y1="300" x2="512.5" y2="300" stroke="${hi}" stroke-width="4" stroke-linecap="round"/>` +
        `<line x1="372.5" y1="300" x2="432.5" y2="300" stroke="${hi}" stroke-width="3" stroke-linecap="round" opacity="0.95"/>`
      );
    }

    function clientBadgeSvg(spec, size = 240, shapeOverride = null) {
      const pfx = `am${++svgSeq}`;
      return (
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="${size}" height="${size}">` +
        `<defs>${clientSvgDefs(spec, pfx)}</defs>` +
        `<rect x="20" y="20" width="560" height="560" rx="${spec.geometry.cornerRadius}" fill="url(#${pfx}-bg)" stroke="${spec.colors.primary_light}" stroke-opacity="0.55" stroke-width="4"/>` +
        `${clientMarkElements(spec, pfx, null, shapeOverride)}</svg>`
      );
    }

    function clientStandaloneSvg(spec, size = 240, monoColor = null) {
      const pfx = `am${++svgSeq}`;
      return (
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="${size}" height="${size}">` +
        `<defs>${clientSvgDefs(spec, pfx)}</defs>` +
        `${clientMarkElements(spec, pfx, monoColor)}</svg>`
      );
    }

    function clientLockupSvg(spec, dark = true) {
      const pfx = `am${++svgSeq}`;
      const c = spec.colors;
      const bg = dark ? `<rect width="1200" height="300" rx="16" fill="${c.canvas_dark_secondary}"/>` : '';
      const tCol = dark ? c.highlight : '#0f172a';
      const sCol = dark ? c.primary_light : c.primary_dark;
      const aCol = dark ? c.accent : c.accent_dark;
      return (
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 300" width="1200" height="300">` +
        `<defs>${clientSvgDefs(spec, pfx)}</defs>${bg}` +
        `<g transform="translate(45, 25) scale(0.42)">${clientMarkElements(spec, pfx)}</g>` +
        `<g transform="translate(320, 125)">` +
        `<text x="0" y="0" fill="${tCol}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="68" font-weight="800" letter-spacing="3">${esc(spec.brand.name)}</text>` +
        `<text x="4" y="42" fill="${sCol}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="20" font-weight="700" letter-spacing="5">${esc(spec.brand.tagline)}</text>` +
        `<g transform="translate(4, 68)"><rect width="276" height="28" rx="14" fill="${aCol}" fill-opacity="0.14" stroke="${aCol}" stroke-opacity="0.5" stroke-width="1.5"/>` +
        `<circle cx="16" cy="14" r="4" fill="${aCol}"/><text x="28" y="19" fill="${aCol}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="12.5" font-weight="700" letter-spacing="2">${esc(spec.brand.badge_label)}</text></g>` +
        `</g></svg>`
      );
    }

    function clientSpecSvg(spec) {
      const pfx = `am${++svgSeq}`;
      const callouts = [
        ['M1', 56, 56], ['M2', 300, 56], ['M3', 484, 156], ['M4', 300, 300],
        ['M5', 172, 210], ['M6', 442, 300], ['M7', 300, 524], ['M8', 528, 528]
      ];
      let grid = '';
      for (let p = 75; p < 600; p += 75) {
        grid += `<line x1="${p}" y1="0" x2="${p}" y2="600" stroke="#334155" stroke-width="1" stroke-dasharray="4 4"/>`;
        grid += `<line x1="0" y1="${p}" x2="600" y2="${p}" stroke="#334155" stroke-width="1" stroke-dasharray="4 4"/>`;
      }
      const marks = callouts
        .map(([k, x, y]) => `<circle cx="${x}" cy="${y}" r="15" fill="#090d16" stroke="#facc15" stroke-width="2"/><text x="${x}" y="${y + 4}" fill="#facc15" font-family="monospace" font-size="11" font-weight="700" text-anchor="middle">${k}</text>`)
        .join('');
      return (
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="420" height="420">` +
        `<defs>${clientSvgDefs(spec, pfx)}</defs><rect width="600" height="600" fill="#0b0f17"/>${grid}` +
        `<rect x="52" y="52" width="496" height="496" fill="none" stroke="#38bdf8" stroke-width="1.5" stroke-dasharray="6 4"/>` +
        `${clientMarkElements(spec, pfx)}${marks}</svg>`
      );
    }

    function renderBrandTemplateGallery() {
      if (!ui.brandTemplateGrid) return;
      const spec = enrichedSpec();
      ui.brandTemplateGrid.innerHTML = BRAND_TEMPLATES.map(
        (t) =>
          `<button type="button" class="brand-tpl-card${studioState.brandSpec.shape === t.id ? ' active' : ''}" data-brand-tpl="${t.id}">` +
          clientBadgeSvg(spec, 34, t.id === 'custom' ? 'prism' : t.id) +
          `<span>${t.label}</span></button>`
      ).join('');
      ui.brandTemplateGrid.querySelectorAll('[data-brand-tpl]').forEach((btn) => {
        btn.addEventListener('click', () => {
          studioState.brandSpec.shape = btn.dataset.brandTpl;
          studioState.brandingDirty = true;
          ui.brandCustomBox?.classList.toggle('hidden', studioState.brandSpec.shape !== 'custom');
          syncBrandingControlsFromState();
          renderLiveBrandingBoard();
        });
      });
      ui.brandCustomBox?.classList.toggle('hidden', studioState.brandSpec.shape !== 'custom');
    }

    function renderBrandPaletteGallery() {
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
          studioState.brandSpec.colors = {
            ...studioState.brandSpec.colors,
            primary: pal.primary,
            accent: pal.accent,
            canvas_dark: pal.dark,
            dark: pal.dark
          };
          studioState.brandingDirty = true;
          syncBrandingControlsFromState();
          renderLiveBrandingBoard();
        });
      });
    }

    function renderLiveBrandingBoard() {
      const spec = enrichedSpec();
      const cRatio = Number(contrastRatio(spec.colors.primary, spec.colors.canvas_dark));
      if (ui.brandAaaPill) {
        ui.brandAaaPill.textContent = `${cRatio >= 7 ? 'AAA' : 'AA'} ${cRatio}:1`;
        ui.brandAaaPill.className = `item-status-tag ${cRatio >= 7 ? 'open' : 'sent'}`;
      }
      renderBrandTemplateGallery();

      if (!ui.brandSvgPreview) return;
      if (studioState.brandStage === 'lockups') {
        ui.brandSvgPreview.innerHTML =
          `<div class="brand-board-grid">` +
          `<div class="brand-spec-tile"><div class="brand-spec-label">Dark Header Lockup (1200x300)</div><div class="brand-spec-canvas">${clientLockupSvg(spec, true)}</div></div>` +
          `<div class="brand-spec-tile light-surface"><div class="brand-spec-label">Light / Document Lockup (1200x300)</div><div class="brand-spec-canvas">${clientLockupSvg(spec, false)}</div></div>` +
          `</div>`;
        return;
      }
      if (studioState.brandStage === 'favicons') {
        ui.brandSvgPreview.innerHTML =
          `<div class="brand-spec-tile"><div class="brand-spec-label">Favicon, Tab Bar &amp; Maskable PWA Preview</div>` +
          `<div class="brand-favicon-strip">` +
          `<div class="brand-fav-tab">${clientStandaloneSvg(spec, 18)}<span>${esc(spec.brand.name)} — Portal Tab</span></div>` +
          `<div>${clientBadgeSvg(spec, 64)}<div class="dropdown-hint">64px Tile</div></div>` +
          `<div style="padding:14px;border-radius:999px;background:${spec.colors.canvas_dark_secondary};border:1px solid var(--brk-border)">${clientStandaloneSvg(spec, 56)}</div>` +
          `<div>${clientStandaloneSvg(spec, 32)}<div class="dropdown-hint">32px</div></div>` +
          `</div></div>`;
        return;
      }
      if (studioState.brandStage === 'spec') {
        ui.brandSvgPreview.innerHTML =
          `<div class="brand-spec-tile"><div class="brand-spec-label">Geometric Construction Spec ([M1]&ndash;[M8] Anchors)</div>` +
          `<div class="brand-spec-canvas">${clientSpecSvg(spec)}</div></div>`;
        return;
      }

      ui.brandSvgPreview.innerHTML =
        `<div class="brand-board-grid">` +
        `<div class="brand-spec-tile"><div class="brand-spec-label">Squircle App Badge &amp; Standalone Mark</div>` +
        `<div class="brand-spec-canvas" style="gap:16px">${clientBadgeSvg(spec, 128)}${clientStandaloneSvg(spec, 120)}</div></div>` +
        `<div class="brand-spec-tile"><div class="brand-spec-label">Horizontal Dark Lockup</div>` +
        `<div class="brand-spec-canvas">${clientLockupSvg(spec, true)}</div></div>` +
        `<div class="brand-spec-tile light-surface"><div class="brand-spec-label">Light Paper Lockup &amp; Negative Notan</div>` +
        `<div class="brand-spec-canvas">${clientLockupSvg(spec, false)}</div></div>` +
        `<div class="brand-spec-tile checker-surface"><div class="brand-spec-label">Monochrome Accessibility Silhouettes</div>` +
        `<div class="brand-mono-strip">${clientStandaloneSvg(spec, 74, '#ffffff')}${clientStandaloneSvg(spec, 74, spec.colors.primary)}${clientStandaloneSvg(spec, 74, '#000000')}</div></div>` +
        `</div>`;
    }

    function syncBrandingControlsFromState() {
      const sp = studioState.brandSpec;
      if (ui.brandNameInput) ui.brandNameInput.value = sp.brand?.name || 'Briskli';
      if (ui.brandTaglineInput) ui.brandTaglineInput.value = sp.brand?.tagline || '';
      if (ui.brandBadgeInput) ui.brandBadgeInput.value = sp.brand?.badge_label || 'PRODUCTION SUITE';
      if (ui.brandPrimaryInput && /^#[0-9a-f]{6}$/i.test(sp.colors?.primary || '')) ui.brandPrimaryInput.value = sp.colors.primary;
      if (ui.brandAccentInput && /^#[0-9a-f]{6}$/i.test(sp.colors?.accent || '')) ui.brandAccentInput.value = sp.colors.accent;
      if (ui.brandCanvasInput && /^#[0-9a-f]{6}$/i.test(sp.colors?.canvas_dark || '')) ui.brandCanvasInput.value = sp.colors.canvas_dark;
      if (ui.brandRadiusInput) ui.brandRadiusInput.value = String(sp.geometry?.cornerRadius ?? 140);
      if (ui.brandRadiusVal) ui.brandRadiusVal.textContent = String(sp.geometry?.cornerRadius ?? 140);
      if (ui.brandGlowToggle) ui.brandGlowToggle.checked = sp.geometry?.glow !== false;
    }

    function pullBrandingStateFromInputs() {
      studioState.brandingDirty = true;
      studioState.brandSpec = {
        ...studioState.brandSpec,
        brand: {
          name: ui.brandNameInput?.value || 'Briskli',
          tagline: ui.brandTaglineInput?.value || 'VECTOR-TO-RASTER ASSET ENGINE',
          badge_label: ui.brandBadgeInput?.value || 'PRODUCTION SUITE'
        },
        customSvg: sanitizeSvgFragment(ui.brandCustomInput?.value || ''),
        colors: {
          primary: ui.brandPrimaryInput?.value || '#6366f1',
          accent: ui.brandAccentInput?.value || '#06b6d4',
          canvas_dark: ui.brandCanvasInput?.value || '#090d16',
          dark: ui.brandCanvasInput?.value || '#090d16',
          light: '#ffffff'
        },
        geometry: {
          ...studioState.brandSpec.geometry,
          cornerRadius: Number(ui.brandRadiusInput?.value ?? 140),
          glow: Boolean(ui.brandGlowToggle?.checked)
        }
      };
      if (ui.brandRadiusVal) ui.brandRadiusVal.textContent = String(studioState.brandSpec.geometry.cornerRadius);
      renderLiveBrandingBoard();
    }

    [
      ui.brandNameInput,
      ui.brandTaglineInput,
      ui.brandBadgeInput,
      ui.brandCustomInput,
      ui.brandPrimaryInput,
      ui.brandAccentInput,
      ui.brandCanvasInput,
      ui.brandRadiusInput,
      ui.brandGlowToggle
    ].forEach((el) => {
      el?.addEventListener('input', pullBrandingStateFromInputs);
      el?.addEventListener('change', pullBrandingStateFromInputs);
    });

    ui.brandUploadSvgBtn?.addEventListener('click', () => ui.brandUploadSvgFile?.click());
    ui.brandUploadSvgFile?.addEventListener('change', () => {
      const f = ui.brandUploadSvgFile.files?.[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        if (typeof rd.result === 'string' && ui.brandCustomInput) {
          ui.brandCustomInput.value = rd.result;
          studioState.brandSpec.shape = 'custom';
          pullBrandingStateFromInputs();
          showToast(`Loaded custom vector ${f.name}`);
        }
      };
      rd.readAsText(f);
      ui.brandUploadSvgFile.value = '';
    });

    ui.brandStageBtns.forEach((b) => {
      b.addEventListener('click', () => {
        studioState.brandStage = b.dataset.brandStage || 'board';
        ui.brandStageBtns.forEach((x) => x.classList.toggle('active', x.dataset.brandStage === studioState.brandStage));
        renderLiveBrandingBoard();
      });
    });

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
      if (ui.brandAssetCount) ui.brandAssetCount.textContent = String(studioState.brandingAssets.length);
      if (!filtered.length) {
        ui.brandAssetsGrid.innerHTML = '<div class="notes-empty">Click <b>Compile 39-Asset Suite</b> to generate SVGs, 300-DPI PNGs, ICO &amp; Trademark Dossier.</div>';
        return;
      }
      const q = queryCtx();
      ui.brandAssetsGrid.innerHTML = filtered
        .slice(0, 60)
        .map((a) => {
          const imgUrl = `/api/studio/project-image?rel=${encodeURIComponent(a.rel)}&${q.toString()}`;
          return (
            `<div class="brand-asset-card">` +
            `<img src="${imgUrl}" alt="${esc(a.rel)}">` +
            `<div><strong>${esc(a.name)}</strong></div>` +
            `<div class="dropdown-hint">${esc(a.rel)}</div>` +
            `<button type="button" class="btn btn-sm" data-brand-edit="${esc(a.rel)}">Edit in Image Studio</button>` +
            `</div>`
          );
        })
        .join('');
      ui.brandAssetsGrid.querySelectorAll('[data-brand-edit]').forEach((b) => {
        b.addEventListener('click', () => {
          loadProjectImage(b.dataset.brandEdit).catch((e) => showToast(e.message, true));
        });
      });
    }

    async function discoverBranding() {
      renderBrandPaletteGallery();
      renderLiveBrandingBoard();
      try {
        const q = queryCtx();
        const res = await apiGet(`/api/branding/discover?${q.toString()}`);
        studioState.brandingOutDir = res.brandRelDir || 'branding';
        if (res.config && !studioState.brandingDirty) {
          studioState.brandSpec = enrichedSpec(res.config);
        }
        studioState.brandingDossierDoc = res.dossierRel || '';
        if (ui.brandDirLabel) {
          ui.brandDirLabel.textContent = res.found ? `./${studioState.brandingOutDir}/` : `./${studioState.brandingOutDir}/ (Ready)`;
        }
        syncBrandingControlsFromState();
        renderLiveBrandingBoard();
        if (ui.brandOpenDossierBtn) ui.brandOpenDossierBtn.disabled = !studioState.brandingDossierDoc;
        renderBrandGallery(res.assets || []);
      } catch (err) {
        if (ui.brandDirLabel) ui.brandDirLabel.textContent = `Ready (offline): ${err.message}`;
      }
    }

    async function runBrandPrompt(cmd) {
      if (!cmd) return;
      try {
        const q = queryCtx();
        const res = await apiPost(`/api/branding/slm-command?${q.toString()}`, {
          command: cmd,
          config: enrichedSpec()
        });
        if (res.config) {
          studioState.brandSpec = enrichedSpec(res.config);
          studioState.brandingDirty = true;
          syncBrandingControlsFromState();
          renderLiveBrandingBoard();
        }
        if (ui.brandSlmLog) {
          ui.brandSlmLog.textContent += `\n> ${cmd}\n[${res.engine}] ${res.summary || 'Applied'}\n`;
          ui.brandSlmLog.scrollTop = ui.brandSlmLog.scrollHeight;
        }
        if (ui.brandSlmInput) ui.brandSlmInput.value = '';
        showToast('Updated brand design');
      } catch (err) {
        showToast(`CLI error: ${err.message}`, true);
      }
    }

    ui.brandSlmRunBtn?.addEventListener('click', () => runBrandPrompt((ui.brandSlmInput?.value || '').trim()));
    ui.brandSlmInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runBrandPrompt((ui.brandSlmInput?.value || '').trim());
      }
    });
    document.querySelectorAll('[data-brand-chip]').forEach((b) => {
      b.addEventListener('click', () => runBrandPrompt(b.dataset.brandChip));
    });

    ui.brandToPaintBtn?.addEventListener('click', () => {
      const svgMarkup = clientBadgeSvg(enrichedSpec(), 1024);
      const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = async () => {
        const c = document.createElement('canvas');
        c.width = 1024;
        c.height = 1024;
        c.getContext('2d').drawImage(img, 0, 0, 1024, 1024);
        URL.revokeObjectURL(url);
        await loadExternalImage(c.toDataURL('image/png'), {
          sourceType: 'branding-mark',
          title: `${studioState.brandSpec.brand.name} (${studioState.brandSpec.shape})`,
          focusComment: true
        });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        showToast('Failed rasterizing SVG into Image Studio', true);
      };
      img.src = url;
    });

    ui.brandDownloadSvgBtn?.addEventListener('click', () => {
      const spec = enrichedSpec();
      const svgMarkup = clientBadgeSvg(spec, 600);
      const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${spec.brand.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_badge.svg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 500);
      showToast('Downloaded SVG vector badge');
    });

    ui.brandCompileBtn?.addEventListener('click', async () => {
      try {
        showToast('Compiling 39-asset AgentMagick suite...');
        const q = queryCtx();
        const res = await apiPost(`/api/branding/compile?${q.toString()}`, {
          brandDir: studioState.brandingOutDir,
          config: enrichedSpec()
        });
        studioState.brandingDossierDoc = res.dossierRel || '';
        if (ui.brandOpenDossierBtn) ui.brandOpenDossierBtn.disabled = !studioState.brandingDossierDoc;
        renderBrandGallery(res.assets || []);
        if (ui.brandSlmLog) {
          ui.brandSlmLog.textContent += `\n[COMPILED] ${res.assetCount} assets -> ./${res.brandDir}/ (magick=${res.magickUsed})\n`;
        }
        showToast(`Compiled ${res.assetCount} AgentMagick assets`);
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
      setActiveTool
    };
  };
})();
