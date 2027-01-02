'use strict';

/* ------------------------------------------------------------------
   Text layers. A text layer is an ordinary layer whose bitmap is a
   canvas redrawn from its `text` settings, so blend, opacity, trim,
   rotate, colour key and every FX apply to it unchanged.
   Shares globals with app.js and browser.js.
------------------------------------------------------------------ */

// Bundled fonts (fonts/text, declared in app.css) plus any the user loads.
// Each keeps its family name on the layer, so the list order can change.
const FONTS = [
  { label: 'BIGBLUE TERMINAL', family: 'MG BigBlue Terminal' },
  { label: 'IBM 3270 (X3270)', family: '3270' },
  { label: 'FIRA CODE', family: 'MG Fira Code' },
  { label: 'VT323', family: 'MG VT323' },
  { label: 'SHARE TECH MONO', family: 'MG Share Tech Mono' },
  { label: 'SPACE MONO', family: 'MG Space Mono' },
  { label: 'PRESS START 2P', family: 'MG Press Start 2P' },
  { label: 'SILKSCREEN', family: 'MG Silkscreen' },
  { label: 'PIXELIFY SANS', family: 'MG Pixelify Sans' },
  { label: 'MAJOR MONO DISPLAY', family: 'MG Major Mono Display' },
  { label: 'CHERRY BOMB ONE (CUTE)', family: 'MG Cherry Bomb One' },
  { label: 'DYNAPUFF (CUTE)', family: 'MG DynaPuff' },
  { label: 'HACHI MARU POP (CUTE)', family: 'MG Hachi Maru Pop' },
  { label: 'MOCHIY POP ONE (CUTE)', family: 'MG Mochiy Pop One' },
  { label: 'SNIGLET (CUTE)', family: 'MG Sniglet' },
  { label: 'PACIFICO (CUTE)', family: 'MG Pacifico' },
];
const ALIGNS = ['left', 'center', 'right'];
const TEXT_MAX_PX = 16e6; // keep the text bitmap inside canvas limits

const measureCtx = document.createElement('canvas').getContext('2d');
const fontCss = (t, size) => `${size}px "${t.font}", monospace`;

// The rows a textarea shows its value as: typed line breaks plus the places
// where it wraps long lines. Laid out in a hidden copy with the same metrics.
function boxRows(ta) {
  const paras = ta.value.split('\n');
  if (!ta.clientWidth) return paras;
  const cs = getComputedStyle(ta);
  const box = el('div');
  for (const k of ['font', 'letterSpacing', 'wordSpacing', 'tabSize', 'padding', 'wordBreak', 'lineBreak']) box.style[k] = cs[k];
  Object.assign(box.style, {
    position: 'fixed', left: '0', top: '0', visibility: 'hidden', border: '0', boxSizing: 'border-box',
    width: ta.clientWidth + 'px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word',
  });
  document.body.append(box);
  const range = document.createRange();
  const rows = [];
  for (const para of paras) {
    const node = document.createTextNode(para);
    box.replaceChildren(node);
    let start = 0, i = 0, top = null;
    for (const ch of para) {
      range.setStart(node, i);
      range.setEnd(node, i + ch.length);
      const rc = [...range.getClientRects()].pop();
      if (rc && top !== null && rc.top > top + 2) {
        rows.push(para.slice(start, i).trimEnd()); // the space it wrapped at
        start = i;
      }
      if (rc) top = rc.top;
      i += ch.length;
    }
    rows.push(para.slice(start));
  }
  box.remove();
  return rows;
}

// Caption bars: a box behind each line, joined into one rounded shape where
// lines touch. Rows are { l, r, t, b }; empty lines (null) break the shape.
function drawBars(x, rows, radius) {
  const groups = [];
  let prev = null;
  for (const row of rows) {
    if (row && prev && prev.b >= row.t) {
      prev.b = row.t = (prev.b + row.t) / 2;
      groups[groups.length - 1].push(row);
    } else if (row) groups.push([row]);
    prev = row;
  }
  x.beginPath();
  for (const g of groups) {
    const rad = Math.min(radius, ...g.map((q) => (q.b - q.t) / 2));
    // steps too small to round are evened out to the wider line
    for (let moved = true; moved;) {
      moved = false;
      for (let i = 1; i < g.length; i++) {
        const a = g[i - 1], b = g[i];
        if (a.l !== b.l && Math.abs(a.l - b.l) < rad * 2) { a.l = b.l = Math.min(a.l, b.l); moved = true; }
        if (a.r !== b.r && Math.abs(a.r - b.r) < rad * 2) { a.r = b.r = Math.max(a.r, b.r); moved = true; }
      }
    }
    // clockwise outline: down the right side, back up the left
    const pts = [
      ...g.flatMap((q) => [[q.r, q.t], [q.r, q.b]]),
      ...[...g].reverse().flatMap((q) => [[q.l, q.b], [q.l, q.t]]),
    ].filter((p, i, all) => {
      const a = all[(i + all.length - 1) % all.length], b = all[(i + 1) % all.length];
      return !(a[0] === p[0] && p[0] === b[0]); // drop points along a straight side
    });
    const last = pts[pts.length - 1];
    x.moveTo((last[0] + pts[0][0]) / 2, (last[1] + pts[0][1]) / 2);
    pts.forEach((p, i) => {
      const n = pts[(i + 1) % pts.length];
      x.arcTo(p[0], p[1], n[0], n[1], rad);
    });
    x.closePath();
  }
  x.fill();
}

// Draws the text into a fresh canvas at up to 2x, and keeps the layer's
// centre where it was.
function drawText(l) {
  const t = l.text;
  const lines = (t.wrap && t.rows) || t.content.split('\n');
  measureCtx.font = fontCss(t, t.size);
  measureCtx.letterSpacing = t.spacing + 'px';
  const widths = lines.map((s) => measureCtx.measureText(s).width);
  const m = measureCtx.measureText('Mgjy');
  const asc = m.fontBoundingBoxAscent ?? t.size * 0.8;
  const desc = m.fontBoundingBoxDescent ?? t.size * 0.25;
  const lineH = (t.size * t.lineHeight) / 100;
  const barPad = t.bar ? (t.size * (t.barPad ?? 25)) / 100 : 0; // sides; half that above and below
  const pad = Math.ceil(t.size * 0.3 + t.outline + barPad);
  const w = Math.max(1, Math.ceil(Math.max(0, ...widths) + pad * 2));
  const h = Math.max(1, Math.ceil(asc + desc + lineH * (lines.length - 1) + pad * 2));
  const r = Math.max(0.25, Math.min(2, Math.sqrt(TEXT_MAX_PX / (w * h)), 8192 / Math.max(w, h)));

  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * r));
  c.height = Math.max(1, Math.round(h * r));
  const x = c.getContext('2d');
  x.scale(c.width / w, c.height / h);
  x.font = fontCss(t, t.size);
  x.letterSpacing = t.spacing + 'px';
  x.textBaseline = 'alphabetic';
  x.textAlign = t.align;
  const ax = t.align === 'left' ? pad : t.align === 'right' ? w - pad : w / 2;
  if (t.bar) {
    x.fillStyle = t.barColor || '#000000';
    drawBars(x, lines.map((s, i) => {
      if (!s.trim()) return null;
      const left = t.align === 'left' ? pad : t.align === 'right' ? w - pad - widths[i] : (w - widths[i]) / 2;
      const y = pad + asc + i * lineH;
      return { l: left - barPad, r: left + widths[i] + barPad, t: y - asc - barPad / 2, b: y + desc + barPad / 2 };
    }), (t.size * (t.barRound ?? 25)) / 100);
  }
  lines.forEach((s, i) => {
    const y = pad + asc + i * lineH;
    if (t.outline > 0) {
      x.lineJoin = 'round';
      x.lineWidth = t.outline * 2;
      x.strokeStyle = t.outlineColor;
      x.strokeText(s, ax, y);
    }
    x.fillStyle = t.color;
    x.fillText(s, ax, y);
  });

  const cx = l.x + (l.w * l.scale) / 2, cy = l.y + (l.h * l.scale) / 2;
  l.bmp = c;
  l.res = c.width / w;
  l.w = w;
  l.h = h;
  l.x = cx - (w * l.scale) / 2;
  l.y = cy - (h * l.scale) / 2;
  l.name = '"' + (lines[0].trim().slice(0, 24) || ' ') + (lines.length > 1 || lines[0].length > 24 ? '...' : '') + '"';
}

// Redraw now, then again once the font has actually loaded.
function updateText(l) {
  drawText(l);
  const tok = (l.textTok = (l.textTok || 0) + 1);
  document.fonts.load(fontCss(l.text, 32), l.text.content || 'A').then(() => {
    if (l.textTok !== tok) return;
    drawText(l);
    requestRender();
  }).catch(() => {});
  renderLayerList();
  syncLayerProps();
  requestRender();
}

function addTextLayer() {
  const fresh = !state.doc;
  if (fresh) state.doc = { w: 1920, h: 1080, name: 'text' };
  const l = makeLayer(document.createElement('canvas'), 'TEXT');
  l.type = 'text';
  l.w = l.h = 1;
  l.text = {
    content: 'MEOW', font: FONTS[0].family, size: Math.round(Math.min(state.doc.w, state.doc.h) / 5),
    color: '#ffffff', align: 'center', lineHeight: 110, spacing: 0, outline: 0, outlineColor: '#000000',
    wrap: true, bar: false, barColor: '#000000', barPad: 25, barRound: 25,
  };
  drawText(l);
  centerLayer(l);
  state.layers.push(l);
  state.sel = l.id;
  if (fresh) refreshAll();
  updateText(l);
  syncFx();
  setStatus('> ADDED A TEXT LAYER. EDIT IT UNDER // TEXT');
  const ta = $('textContent');
  ta.focus();
  ta.select();
}

/* ---------------- user fonts (kept in IndexedDB) ---------------- */

async function registerUserFont(name, buf) {
  const family = 'MG User ' + name;
  if (FONTS.some((f) => f.family === family)) return family;
  const face = new FontFace(family, buf);
  await face.load();
  document.fonts.add(face);
  FONTS.push({ label: name.toUpperCase() + ' (LOADED)', family });
  return family;
}

async function loadUserFont(file) {
  const name = file.name.replace(/\.(ttf|otf|woff2?)$/i, '');
  try {
    const buf = await file.arrayBuffer();
    const family = await registerUserFont(name, buf);
    const saved = (await kv.get('fonts')) || [];
    if (!saved.some((f) => f.name === name)) await kv.set('fonts', [...saved, { name, buf }]);
    textUI.setFonts();
    const l = selLayer();
    if (l?.type === 'text') { l.text.font = family; updateText(l); }
    setStatus('> LOADED FONT ' + name.toUpperCase());
  } catch (err) {
    console.error(err);
    setStatus('! COULD NOT READ ' + file.name.toUpperCase() + ' AS A FONT', true);
  }
}

async function restoreUserFonts() {
  for (const { name, buf } of (await kv.get('fonts')) || []) {
    try { await registerUserFont(name, buf); } catch { /* skip a broken file */ }
  }
  textUI.setFonts();
}

/* ---------------- panel ---------------- */

const textUI = (() => {
  const T = () => (selLayer()?.type === 'text' ? selLayer().text : null);
  const edit = (fn) => () => { const l = selLayer(); if (l?.type === 'text') { fn(l.text); updateText(l); } };
  const root = $('textControls');

  const ta = el('textarea', 'text-input');
  ta.id = 'textContent';
  ta.rows = 3;
  ta.spellcheck = false;
  ta.setAttribute('aria-label', 'Text');
  ta.addEventListener('input', edit((t) => {
    t.content = ta.value;
    t.rows = t.wrap ? boxRows(ta) : null;
  }));

  const toggle = (label, key, fn) => makeToggle(label, () => !!T()?.[key], (v) => { const t = T(); if (t) t[key] = v; }, edit(fn || (() => {})));
  const wrap = toggle('WRAP LIKE THE BOX', 'wrap', (t) => (t.rows = t.wrap ? boxRows(ta) : null));
  wrap.el.title = 'Lines that wrap in the box also break on the canvas; off, only Enter breaks a line';
  const bar = toggle('COLOR BAR', 'bar');
  bar.el.title = 'A solid bar behind each line, like a caption';

  const font = makePicker('FONT', FONTS.map((f) => f.label),
    () => Math.max(0, FONTS.findIndex((f) => f.family === T()?.font)),
    (i) => { const t = T(); if (t) t.font = FONTS[i].family; },
    edit(() => {}));
  const loadRow = el('div', 'row');
  const loadBtn = el('button', 'btn', '>>LOAD FONT');
  loadBtn.title = 'Use a .ttf, .otf, .woff or .woff2 font from your computer; it is remembered';
  loadBtn.addEventListener('click', () => $('fontPick').click());
  loadRow.append(loadBtn);
  $('fontPick').addEventListener('change', (e) => { if (e.target.files[0]) loadUserFont(e.target.files[0]); e.target.value = ''; });

  const slider = (def, key) => makeSlider(def, () => T()?.[key] ?? def.def, (v) => { const l = selLayer(); if (l?.type === 'text') { l.text[key] = v; updateText(l); } });
  const size = slider({ label: 'SIZE', min: 4, max: 1000, def: 200 }, 'size');
  const lineH = slider({ label: 'LINE HEIGHT %', min: 50, max: 300, def: 110 }, 'lineHeight');
  const spacing = slider({ label: 'LETTER SPACING', min: -50, max: 200, def: 0 }, 'spacing');
  const outline = slider({ label: 'OUTLINE', min: 0, max: 50, def: 0 }, 'outline');
  const align = makePicker('ALIGN', ['LEFT', 'CENTER', 'RIGHT'],
    () => Math.max(0, ALIGNS.indexOf(T()?.align)),
    (i) => { const t = T(); if (t) t.align = ALIGNS[i]; },
    edit(() => {}));

  const colour = (label, key) => {
    const f = el('label', 'field');
    f.append(el('span', null, label));
    const c = el('input');
    c.type = 'color';
    c.setAttribute('aria-label', label);
    c.addEventListener('input', edit((t) => (t[key] = c.value)));
    f.append(c);
    return { el: f, update: () => { if (T()) c.value = T()[key] || '#000000'; } };
  };
  const color = colour('COLOR', 'color');
  const outlineColor = colour('OUTLINE COLOR', 'outlineColor');

  const barColor = colour('BAR COLOR', 'barColor');
  const barPad = slider({ label: 'BAR PADDING %', min: 0, max: 100, def: 25 }, 'barPad');
  const barRound = slider({ label: 'BAR ROUNDNESS %', min: 0, max: 100, def: 25 }, 'barRound');

  root.append(ta, wrap.el, font.el, loadRow, size.el, color.el, align.el, lineH.el, spacing.el, outline.el, outlineColor.el,
    bar.el, barColor.el, barPad.el, barRound.el);
  const parts = [font, size, color, align, lineH, spacing, outline, outlineColor, wrap, bar, barColor, barPad, barRound];

  return {
    update() {
      const t = T();
      $('textSection').hidden = !t;
      if (!t) return;
      // keep what's being typed, unless a different layer is now selected
      const id = String(state.sel);
      if (document.activeElement !== ta || ta.dataset.layer !== id) ta.value = t.content;
      ta.dataset.layer = id;
      parts.forEach((p) => p.update());
    },
    setFonts() { font.setOptions(FONTS.map((f) => f.label)); },
  };
})();

layerUI.push(textUI); // refreshed with the other layer controls
$('addText').addEventListener('click', addTextLayer);
textUI.update();
restoreUserFonts();
