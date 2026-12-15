/**
 * Briskli 2.0 Full-Viewport Image Editing & Branding Studio Controller
 * Orchestrates 2-Layer MiniPaint, Project Image Browser, 4 Screenshot Modes,
 * Python AI Censoring, AgentMagick Branding Dossier & Local Offline SLM CLI.
 */
(() => {
  window.createBriskliStudio = function createBriskliStudio(ctx) {
    const $ = (id) => document.getElementById(id);
    const {
      apiGet,
      apiPost,
      showToast,
      openSendDrawer,
      loadDocument,
      getContextState
    } = ctx;

    const ui = {
      studioView: $('studio-view'),
      btnStudioBack: $('btn-studio-back'),
      subtabPaint: $('studio-subtab-paint'),
      subtabBranding: $('studio-subtab-branding'),
      paintPane: $('studio-paint-pane'),
      brandingPane: $('studio-branding-pane'),
      canvas: $('studio-canvas'),
      layerTitle: $('studio-source-title'),
      dimPill: $('studio-dim-pill'),
      peekBtn: $('btn-peek-original'),
      undoBtn: $('btn-studio-undo'),
      redoBtn: $('btn-studio-redo'),
      gridBtn: $('btn-studio-grid'),
      zoomSelect: $('studio-zoom'),
      clearLayer1Btn: $('btn-clear-layer1'),
      delObjBtn: $('btn-delete-selected'),
      colorPrimary: $('studio-color-primary'),
      colorFill: $('studio-color-fill'),
      fillToggle: $('studio-fill-toggle'),
      strokeSize: $('studio-stroke-size'),
      strokeSizeVal: $('studio-stroke-size-val'),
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
      brandDirLabel: $('brand-discovered-dir'),
      brandNameInput: $('brand-name-input'),
      brandTaglineInput: $('brand-tagline-input'),
      brandPrimaryInput: $('brand-primary-color'),
      brandAccentInput: $('brand-accent-color'),
      brandSlmInput: $('brand-slm-input'),
      brandSlmRunBtn: $('btn-brand-slm-run'),
      brandCompileBtn: $('btn-brand-compile'),
      brandFreeVramBtn: $('btn-brand-free-vram'),
      brandOpenDossierBtn: $('btn-brand-open-dossier'),
      brandSlmLog: $('brand-slm-log'),
      brandSvgPreview: $('brand-svg-preview'),
      brandAssetsGrid: $('brand-assets-grid')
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
      brandingConfig: null,
      brandingOutDir: 'branding',
      brandingDossierDoc: ''
    };

    function queryCtx() {
      const s = getContextState();
      const q = new URLSearchParams();
      if (s.workspaceUri || s.workspaceRoot) q.set('workspaceUri', s.workspaceUri || s.workspaceRoot);
      if (s.convId) q.set('conversationId', s.convId);
      if (s.port) q.set('port', s.port);
      return q;
    }

    function esc(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    let engine = null;

    function refreshMetaAndHistogram() {
      if (!engine) return;
      ui.dimPill.textContent = `${engine.width}x${engine.height}px`;
      ui.resizeW.value = String(engine.width);
      ui.resizeH.value = String(engine.height);
      const hasCensor = engine.hasCensorObjects();
      ui.censorWarnBar?.classList.toggle('hidden', !hasCensor);
      if (window.BriskliStudioFilters?.drawHistogram && ui.histogram) {
        const comp = engine.getCompositeImageData();
        window.BriskliStudioFilters.drawHistogram(ui.histogram, comp);
      }
      ui.cropApplyBtn?.classList.toggle('hidden', !(engine.activeMarquee && engine.activeMarquee.w >= 8 && engine.activeMarquee.h >= 8));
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
        showToast(`Polygon vertex #${detail.count} (double-click to close shape)`);
      } else if (reason === 'point_censor_click') {
        runPointCensor(detail.x, detail.y);
      } else if (reason === 'magic_wand') {
        showToast(`Magic Wand selected ${detail.bounds.w}x${detail.bounds.h}px`);
      }
      refreshMetaAndHistogram();
    });

    function setActiveTool(toolName) {
      engine.tool = toolName;
      document.querySelectorAll('[data-studio-tool]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.studioTool === toolName);
      });
      ui.cloneHint?.classList.toggle('hidden', toolName !== 'clone');
      if (toolName !== 'polygon') engine.polygonDraft = [];
      showToast(`Tool: ${toolName}`);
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
      if (inspectorTab) {
        switchInspectorTab(inspectorTab);
      }
      refreshProjectImages();
      refreshRevisions();
      refreshMetaAndHistogram();
    }

    function closeStudio() {
      studioState.isOpen = false;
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

    // Layer 0 Hold-to-Peek Original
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
    ui.gridBtn?.addEventListener('click', () => {
      engine.showGrid = !engine.showGrid;
      ui.gridBtn.classList.toggle('active', engine.showGrid);
      engine.render();
    });
    ui.zoomSelect?.addEventListener('change', () => engine.setZoom(Number(ui.zoomSelect.value)));
    ui.clearLayer1Btn?.addEventListener('click', () => {
      engine.clearLayer1();
      showToast('Cleared Layer 1 (Original Layer 0 preserved)');
    });
    ui.delObjBtn?.addEventListener('click', () => {
      if (!engine.deleteSelectedObject()) showToast('Select an annotation with Select/Move first', true);
    });

    ui.colorPrimary?.addEventListener('input', () => { engine.strokeColor = ui.colorPrimary.value; });
    ui.colorFill?.addEventListener('input', () => { engine.fillColor = ui.colorFill.value; });
    ui.fillToggle?.addEventListener('change', () => { engine.fillShape = Boolean(ui.fillToggle.checked); });
    ui.strokeSize?.addEventListener('input', () => {
      engine.lineWidth = Number(ui.strokeSize.value) || 4;
      if (ui.strokeSizeVal) ui.strokeSizeVal.textContent = `${engine.lineWidth}px`;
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
        ui.textCancelBtn?.click();
      }
    });

    // Color Grading & Filters (Groups 6 & 7)
    ui.applyGradeBtn?.addEventListener('click', () => {
      engine.applyColorGrading({
        brightness: Number(ui.brightInput?.value || 0),
        contrast: Number(ui.contrastInput?.value || 0),
        hue: Number(ui.hueInput?.value || 0),
        saturation: Number(ui.satInput?.value || 0),
        gamma: Number(ui.gammaInput?.value || 1),
        invert: Boolean(ui.invertCheck?.checked)
      });
      showToast('Applied color grading to Layer 1');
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

    // AI Censoring (Auto-Censor + Point-and-Censor Dropper via Python Worker)
    async function runAutoCensor() {
      try {
        showToast('Running offline PII & vision auto-censoring...');
        const q = queryCtx();
        const bundle = engine.exportCompactDiffBundle();
        const res = await apiPost(`/api/studio/censor/auto?${q.toString()}`, {
          imageDataUrl: bundle.editedDataUrl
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
        // Fallback single-click 90x28 redaction box if worker is unavailable
        engine.addCensorBoxes([{ x: Math.max(0, x - 45), y: Math.max(0, y - 14), w: 90, h: 28, label: 'MANUAL_CENSOR' }]);
        showToast(`Fallback censor placed (${err.message})`, true);
      }
    }

    ui.autoCensorBtn?.addEventListener('click', runAutoCensor);

    // Branding Suite + Local Offline SLM CLI
    function currentBrandTokensPayload() {
      const base = studioState.brandingConfig && typeof studioState.brandingConfig === 'object' ? studioState.brandingConfig : {};
      return {
        ...base,
        brand: {
          ...(base.brand || {}),
          name: ui.brandNameInput?.value.trim() || 'Briskli Brand',
          tagline: ui.brandTaglineInput?.value.trim() || 'TRADEMARK SPECIMEN'
        },
        colors: {
          ...(base.colors || {}),
          primary: ui.brandPrimaryInput?.value || '#38e2f8',
          accent: ui.brandAccentInput?.value || '#4ade80'
        }
      };
    }

    async function discoverBranding() {
      try {
        const q = queryCtx();
        const res = await apiGet(`/api/branding/discover?${q.toString()}`);
        studioState.brandingOutDir = res.brandRelDir || 'branding';
        studioState.brandingConfig = res.config || {};
        studioState.brandingDossierDoc = res.dossierRel || '';
        ui.brandDirLabel.textContent = res.found ? `./${studioState.brandingOutDir}/ (Auto-Discovered)` : `./${studioState.brandingOutDir}/ (Ready to Initialize)`;
        if (ui.brandNameInput && res.config?.brand?.name) ui.brandNameInput.value = res.config.brand.name;
        if (ui.brandTaglineInput && res.config?.brand?.tagline) ui.brandTaglineInput.value = res.config.brand.tagline;
        if (ui.brandPrimaryInput && res.config?.colors?.primary) ui.brandPrimaryInput.value = res.config.colors.primary;
        if (ui.brandAccentInput && res.config?.colors?.accent) ui.brandAccentInput.value = res.config.colors.accent;
        if (ui.brandOpenDossierBtn) ui.brandOpenDossierBtn.disabled = !studioState.brandingDossierDoc;
        if (res.previewSvg && ui.brandSvgPreview) ui.brandSvgPreview.innerHTML = res.previewSvg;
        renderBrandGallery(res.assets || []);
      } catch (err) {
        if (ui.brandDirLabel) ui.brandDirLabel.textContent = `Discovery error: ${err.message}`;
      }
    }

    function renderBrandGallery(assets) {
      if (!ui.brandAssetsGrid) return;
      if (!assets.length) {
        ui.brandAssetsGrid.innerHTML = '<div class="notes-empty">Run Compile Trademark Dossier to generate SVG, 300-DPI PNG, ICO &amp; [M#] specimens.</div>';
        return;
      }
      const q = queryCtx();
      ui.brandAssetsGrid.innerHTML = assets
        .map((a) => {
          const imgUrl = `/api/studio/project-image?rel=${encodeURIComponent(a.rel)}&${q.toString()}`;
          return (
            `<div class="brand-asset-card">` +
            `<img src="${imgUrl}" alt="${esc(a.rel)}">` +
            `<div><strong>${esc(a.name)}</strong></div>` +
            `<div class="dropdown-hint">${esc(a.rel)}</div>` +
            `<button type="button" class="btn btn-sm" data-brand-edit="${esc(a.rel)}">Edit in MiniPaint</button>` +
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

    ui.brandSlmRunBtn?.addEventListener('click', async () => {
      const cmd = (ui.brandSlmInput?.value || '').trim();
      if (!cmd) return;
      try {
        const q = queryCtx();
        const res = await apiPost(`/api/branding/slm-command?${q.toString()}`, {
          command: cmd,
          config: currentBrandTokensPayload()
        });
        studioState.brandingConfig = res.config || studioState.brandingConfig;
        if (res.config?.brand?.name) ui.brandNameInput.value = res.config.brand.name;
        if (res.config?.brand?.tagline) ui.brandTaglineInput.value = res.config.brand.tagline;
        if (res.config?.colors?.primary) ui.brandPrimaryInput.value = res.config.colors.primary;
        if (res.config?.colors?.accent) ui.brandAccentInput.value = res.config.colors.accent;
        if (res.previewSvg && ui.brandSvgPreview) ui.brandSvgPreview.innerHTML = res.previewSvg;
        if (ui.brandSlmLog) {
          ui.brandSlmLog.textContent += `\n> ${cmd}\n[${res.engine}] ${res.summary || 'Applied tokens'}\n`;
          ui.brandSlmLog.scrollTop = ui.brandSlmLog.scrollHeight;
        }
        ui.brandSlmInput.value = '';
        showToast('Applied local SLM / AgentMagick command');
      } catch (err) {
        showToast(`SLM CLI failed: ${err.message}`, true);
      }
    });

    ui.brandCompileBtn?.addEventListener('click', async () => {
      try {
        showToast('Compiling 39-asset Trademark Dossier via AgentMagick...');
        const q = queryCtx();
        const res = await apiPost(`/api/branding/compile?${q.toString()}`, {
          brandDir: studioState.brandingOutDir,
          config: currentBrandTokensPayload()
        });
        studioState.brandingDossierDoc = res.dossierRel || '';
        if (ui.brandOpenDossierBtn) ui.brandOpenDossierBtn.disabled = !studioState.brandingDossierDoc;
        if (res.previewSvg && ui.brandSvgPreview) ui.brandSvgPreview.innerHTML = res.previewSvg;
        renderBrandGallery(res.assets || []);
        if (ui.brandSlmLog) {
          ui.brandSlmLog.textContent += `\n[COMPILED] ${res.assetCount} assets -> ./${res.brandDir}/ | SLH-DSA=${res.slhDsaSigned ? 'SIGNED' : 'SHA-384'}\n`;
        }
        showToast(`Compiled ${res.assetCount} branding assets + Trademark Dossier`);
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
