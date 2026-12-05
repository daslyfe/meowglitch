'use strict';

/* ------------------------------------------------------------------
   Right-click menu. On a layer row or on a layer in the canvas it
   selects that layer and offers its actions; elsewhere it offers the
   canvas and project actions. Text fields keep the system menu.
   Shares globals with app.js, browser.js, text.js and project.js.
------------------------------------------------------------------ */

const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? 'CMD+' : 'CTRL+';
const ctxMenu = el('div', 'ctx-menu');
ctxMenu.setAttribute('role', 'menu');
ctxMenu.hidden = true;
document.body.append(ctxMenu);
let menuReturn = null; // focus goes back here when the menu closes

function closeMenu() {
  if (ctxMenu.hidden) return;
  ctxMenu.hidden = true;
  ctxMenu.textContent = '';
  menuReturn?.focus?.({ preventScroll: true });
  menuReturn = null;
}

// items: { label, act, keys?, disabled? } or '-' for a divider
function openMenu(x, y, items) {
  menuReturn = document.activeElement;
  ctxMenu.textContent = '';
  let lastSep = true;
  for (const it of items) {
    if (it === '-') {
      if (!lastSep) ctxMenu.append(el('div', 'ctx-sep'));
      lastSep = true;
      continue;
    }
    const b = el('button', 'ctx-item');
    b.setAttribute('role', 'menuitem');
    b.append(el('span', null, '>>' + it.label));
    if (it.keys) b.append(el('span', 'ctx-keys', it.keys));
    b.disabled = !!it.disabled;
    b.addEventListener('click', () => { closeMenu(); it.act(); });
    ctxMenu.append(b);
    lastSep = false;
  }
  if (lastSep && ctxMenu.lastChild) ctxMenu.lastChild.remove();
  ctxMenu.hidden = false;
  // keep it on screen
  const r = ctxMenu.getBoundingClientRect();
  ctxMenu.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px';
  ctxMenu.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
  ctxMenu.querySelector('.ctx-item:not(:disabled)')?.focus({ preventScroll: true });
}

ctxMenu.addEventListener('keydown', (e) => {
  const items = [...ctxMenu.querySelectorAll('.ctx-item:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') items[(i + 1) % items.length]?.focus();
  else if (e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length]?.focus();
  else if (e.key === 'Home') items[0]?.focus();
  else if (e.key === 'End') items[items.length - 1]?.focus();
  else if (e.key === 'Escape' || e.key === 'Tab') closeMenu();
  else return;
  e.preventDefault();
  e.stopPropagation();
});
document.addEventListener('pointerdown', (e) => { if (!ctxMenu.contains(e.target)) closeMenu(); }, true);
window.addEventListener('blur', closeMenu);
window.addEventListener('resize', closeMenu);
document.addEventListener('scroll', closeMenu, true);

/* ---------------- what the menu offers ---------------- */

const withLayer = (fn) => () => { const l = selLayer(); if (l) { fn(l); syncLayerProps(); requestRender(); } };

function layerItems() {
  const l = selLayer();
  if (!l) return [];
  const i = state.layers.indexOf(l);
  return [
    { label: 'DUPLICATE', keys: MOD + 'D', act: () => duplicateLayer() },
    { label: l.visible ? 'HIDE' : 'SHOW', act: withLayer((l) => { l.visible = !l.visible; renderLayerList(); }) },
    { label: 'MOVE UP', act: () => moveLayer(1), disabled: i >= state.layers.length - 1 },
    { label: 'MOVE DOWN', act: () => moveLayer(-1), disabled: i <= 0 },
    '-',
    { label: 'CENTER', act: withLayer(centerLayer) },
    { label: 'COVER', act: withLayer(coverLayer) },
    { label: 'CANVAS TO LAYER', act: canvasToLayer },
    { label: 'RESET LAYER FX', act: withLayer((l) => { l.fx = defaultFx(); syncFx(); renderLayerList(); }), disabled: !fxActive(l.fx) },
    '-',
    { label: 'DELETE', act: deleteLayer },
  ];
}

function canvasItems() {
  const has = !!state.doc;
  return [
    { label: has ? 'RESIZE CANVAS' : 'NEW BLANK CANVAS', act: editCanvasSize },
    { label: 'ADD LAYER', act: () => $('fileAdd').click() },
    { label: 'ADD TEXT', act: addTextLayer },
    { label: 'ADD SKETCH', act: addSketchLayer },
    { label: 'ADD VECTOR', act: addVectorLayer },
    '-',
    { label: 'OPEN IMAGE', act: () => $('fileOpen').click() },
    { label: 'OPEN PROJECT', keys: MOD + 'O', act: openProject },
    { label: 'SAVE PROJECT', keys: MOD + 'S', act: () => saveProject(false), disabled: !has },
    { label: 'SAVE PROJECT AS', keys: MOD + 'SHIFT+S', act: () => saveProject(true), disabled: !has },
    { label: 'EXPORT', act: exportImage, disabled: !has },
  ];
}

// Topmost visible layer with an opaque pixel at a doc point.
function layerAt(px, py) {
  for (let i = state.layers.length - 1; i >= 0; i--) {
    const l = state.layers[i];
    if (!l.visible || l.opacity <= 0) continue;
    const [bx, by] = docToLayer(l, px, py);
    const [sx, sy, sw, sh] = trimRect(l);
    if (bx < sx || by < sy || bx >= sx + sw || by >= sy + sh) continue;
    const r = l.res || 1;
    pickCtx.clearRect(0, 0, 1, 1);
    pickCtx.drawImage(l.bmp, Math.floor(bx * r), Math.floor(by * r), 1, 1, 0, 0, 1, 1);
    if (pickCtx.getImageData(0, 0, 1, 1).data[3] > 8) return l;
  }
  return null;
}

document.addEventListener('contextmenu', (e) => {
  if (e.target.closest?.('input, textarea, select, .ctx-menu')) return; // keep copy/paste
  e.preventDefault();
  if (picking) setPicking(false);
  let items;
  const row = e.target.closest?.('#layers li');
  if (row) {
    const id = state.layers[state.layers.length - 1 - [...row.parentNode.children].indexOf(row)]?.id;
    if (id != null && id !== state.sel) selectLayer(id);
    items = layerItems();
  } else if (e.target === view && state.doc) {
    const rect = view.getBoundingClientRect();
    const hit = layerAt(((e.clientX - rect.left) / rect.width) * state.doc.w, ((e.clientY - rect.top) / rect.height) * state.doc.h);
    if (hit && hit.id !== state.sel) selectLayer(hit.id);
    items = [...layerItems(), '-', ...canvasItems()];
  } else {
    items = canvasItems();
  }
  openMenu(e.clientX, e.clientY, items);
});
