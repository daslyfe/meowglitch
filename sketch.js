'use strict';

/* ------------------------------------------------------------------
   Sketch and vector layers. Both are ordinary layers whose bitmap is a
   canvas redrawn from a list of shapes (pen strokes, lines, boxes), so
   blend, opacity, trim, rotate, colour key and every FX apply to them.
   Shapes are kept in layer units, so moving, scaling or rotating the
   layer moves the drawing with it.

   A sketch layer is draw-only. A vector layer adds a SELECT tool: click
   a shape to select it, drag it to move it, drag its handles to resize
   it, and restyle it from the panel.
   Shares globals with app.js, browser.js, text.js and project.js.
------------------------------------------------------------------ */

const DRAW_TOOLS = {
  sketch: ['move', 'pen', 'line', 'box'],
  vector: ['select', 'pen', 'line', 'box'],
};
const TOOL_TITLES = {
  move: 'Drag the layer (V)',
  select: 'Click a shape to select it, drag it to move it, drag a handle to resize it; drag empty space to move the layer (V)',
  pen: 'Freehand; Shift for a straight line (P)',
  line: 'Straight line; Shift snaps to 15 degrees (L)',
  box: 'Box; Shift for a square (B)',
};
const TOOL_KEYS = { p: 'pen', l: 'line', b: 'box' }; // V is move or select, by layer type
const SKETCH_SNAP = Math.PI / 12; // Shift snaps lines to 15 degree steps
const SKETCH_MAX_PX = 16e6;
const HANDLE_PX = 7; // handle hit radius, in screen pixels
const HISTORY_MAX = 200;

// The tool and brush belong to the app, not a layer, so they carry over
// when switching layers. Each shape keeps its own style.
const brush = { tool: 'pen', color: '#ffffff', width: 8, fill: false, fillColor: '#ff00ff' };

const isDrawLayer = (l) => l?.type === 'sketch' || l?.type === 'vector';
const sketchRes = (w, h) => Math.max(0.25, Math.min(2, Math.sqrt(SKETCH_MAX_PX / (w * h)), 8192 / Math.max(w, h)));
const round1 = (v) => Math.round(v * 10) / 10;

/* ---------------- shapes ---------------- */

function traceShape(x, s) {
  x.strokeStyle = s.c;
  x.lineWidth = s.w;
  if (s.t === 'box') {
    const [ax, ay] = s.a, [bx, by] = s.b;
    const rx = Math.min(ax, bx), ry = Math.min(ay, by), rw = Math.abs(bx - ax), rh = Math.abs(by - ay);
    if (s.f) { x.fillStyle = s.f; x.fillRect(rx, ry, rw, rh); }
    x.lineJoin = 'miter';
    x.strokeRect(rx, ry, rw, rh);
    return;
  }
  const p = s.t === 'line' ? [...s.a, ...s.b] : s.pts;
  x.lineJoin = 'round';
  x.lineCap = 'round';
  if (p.length === 2 || (p.length === 4 && p[0] === p[2] && p[1] === p[3])) {
    // a click without a drag leaves a dot
    x.fillStyle = s.c;
    x.beginPath();
    x.arc(p[0], p[1], s.w / 2, 0, Math.PI * 2);
    x.fill();
    return;
  }
  x.beginPath();
  x.moveTo(p[0], p[1]);
  for (let i = 2; i < p.length; i += 2) x.lineTo(p[i], p[i + 1]);
  x.stroke();
}

// Every point of a shape as [x, y] pairs.
const shapePts = (s) => {
  if (s.t !== 'pen') return [s.a, s.b];
  const out = [];
  for (let i = 0; i < s.pts.length; i += 2) out.push([s.pts[i], s.pts[i + 1]]);
  return out;
};

// A copy of a shape with every point passed through f.
function mapShape(s, f) {
  const o = { ...s };
  if (s.t === 'pen') o.pts = shapePts(s).flatMap((p) => f(p).map(round1));
  else { o.a = f(s.a).map(round1); o.b = f(s.b).map(round1); }
  return o;
}

function shapeBox(s) {
  const ps = shapePts(s);
  const xs = ps.map((p) => p[0]), ys = ps.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function distSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len, 0, 1) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

// Is layer point p on shape s, within tol?
function hitShape(s, p, tol) {
  const r = s.w / 2 + tol;
  if (s.t === 'box') {
    const [x0, y0, x1, y1] = shapeBox(s);
    const inside = p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
    if (s.f && inside) return true;
    const c = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    return c.some((q, i) => distSeg(p, q, c[(i + 1) % 4]) <= r);
  }
  const ps = shapePts(s);
  if (ps.length === 1) return Math.hypot(p[0] - ps[0][0], p[1] - ps[0][1]) <= r;
  for (let i = 1; i < ps.length; i++) if (distSeg(p, ps[i - 1], ps[i]) <= r) return true;
  return false;
}

/* ---------------- the layer's bitmap ---------------- */

// Redraws every shape into the layer's bitmap (a new one if the size changed).
function drawSketch(l) {
  const res = sketchRes(l.w, l.h);
  const cw = Math.max(1, Math.round(l.w * res)), ch = Math.max(1, Math.round(l.h * res));
  if (!(l.bmp instanceof HTMLCanvasElement) || l.bmp.width !== cw || l.bmp.height !== ch) {
    l.bmp = document.createElement('canvas');
    l.bmp.width = cw;
    l.bmp.height = ch;
  }
  l.res = cw / l.w;
  const x = l.bmp.getContext('2d');
  x.setTransform(l.res, 0, 0, l.res, 0, 0);
  x.clearRect(0, 0, l.w, l.h);
  for (const s of l.sketch.shapes) traceShape(x, s);
}

function addDrawLayer(type) {
  const fresh = !state.doc;
  if (fresh) state.doc = { w: 1920, h: 1080, name: type };
  const l = makeLayer(document.createElement('canvas'), type.toUpperCase());
  l.type = type;
  l.w = state.doc.w;
  l.h = state.doc.h;
  l.sketch = { shapes: [] };
  l.hist = [];
  drawSketch(l);
  state.layers.push(l);
  state.sel = l.id;
  if (!['pen', 'line', 'box'].includes(brush.tool)) brush.tool = 'pen';
  if (fresh) refreshAll();
  renderLayerList();
  syncLayerProps();
  syncFx();
  requestRender();
  sketchHint();
}
const addSketchLayer = () => addDrawLayer('sketch');
const addVectorLayer = () => addDrawLayer('vector');

// A tool the layer has: MOVE on a sketch layer is SELECT on a vector one.
function toolFor(l) {
  if (l?.type === 'vector' && brush.tool === 'move') return 'select';
  if (l?.type === 'sketch' && brush.tool === 'select') return 'move';
  return brush.tool;
}

function sketchHint() {
  const hints = {
    pen: '> DRAG TO DRAW // SHIFT: STRAIGHT LINE FROM THE LAST POINT',
    line: '> DRAG TO DRAW A LINE // SHIFT SNAPS TO 15 DEGREES',
    box: '> DRAG TO DRAW A BOX // SHIFT MAKES A SQUARE',
    move: '> DRAG MOVES THE LAYER // P PEN // L LINE // B BOX',
    select: '> CLICK A SHAPE // DRAG MOVES IT, HANDLES RESIZE (SHIFT KEEPS PROPORTIONS) // ALT+DRAG COPIES // DEL REMOVES',
  };
  setStatus(hints[toolFor(selLayer())]);
}

/* ---------------- history (per layer, not saved) ---------------- */

// Snapshots the shapes before a change. Changes with the same key in a row
// (dragging a colour picker) share one snapshot.
function pushHistory(l, key = null) {
  if (key && l.histKey === key) return;
  l.hist ||= [];
  l.hist.push(structuredClone(l.sketch.shapes));
  if (l.hist.length > HISTORY_MAX) l.hist.shift();
  l.histKey = key;
}

function lastPenOf(l) {
  const s = l.sketch.shapes.findLast((s) => s.t === 'pen');
  return s ? s.pts.slice(-2) : null;
}

function undoSketch() {
  const l = selLayer();
  if (!isDrawLayer(l) || !l.hist?.length || sk) return;
  l.sketch.shapes = l.hist.pop();
  l.histKey = null;
  l.sketch.lastPen = lastPenOf(l);
  drawSketch(l);
  requestRender();
  sketchUI.update();
}

function clearSketch() {
  const l = selLayer();
  if (!isDrawLayer(l) || !l.sketch.shapes.length) return;
  pushHistory(l);
  l.sketch.shapes = [];
  l.sketch.lastPen = null;
  drawSketch(l);
  requestRender();
  sketchUI.update();
}

/* ---------------- selection (vector layers) ---------------- */

let vsel = null; // { l, i }: the selected shape

const selShape = () => (vsel && vsel.l === selLayer() && toolFor(vsel.l) === 'select' ? vsel.l.sketch.shapes[vsel.i] ?? null : null);

function selectShape(l, i) {
  vsel = i == null ? null : { l, i };
  const s = selShape();
  if (s) {
    // the panel shows, and edits, the selected shape's style
    brush.color = s.c;
    brush.width = Math.max(1, Math.round(s.w * l.scale));
    if (s.t === 'box') { brush.fill = !!s.f; if (s.f) brush.fillColor = s.f; }
  }
  sketchUI.update();
  requestRender();
}

function deleteShape() {
  const s = selShape();
  if (!s) return false;
  const { l, i } = vsel;
  pushHistory(l);
  l.sketch.shapes.splice(i, 1);
  l.sketch.lastPen = lastPenOf(l);
  drawSketch(l);
  selectShape(l, null);
  return true;
}

// Arrow keys move the selected shape instead of the layer. dx, dy are
// canvas pixels.
function nudgeShape(dx, dy) {
  const s = selShape();
  if (!s) return false;
  const { l, i } = vsel;
  pushHistory(l, 'nudge' + i);
  const [ox, oy] = docToLayer(l, 0, 0), [nx, ny] = docToLayer(l, dx, dy);
  l.sketch.shapes[i] = mapShape(s, (p) => [p[0] + nx - ox, p[1] + ny - oy]);
  drawSketch(l);
  requestRender();
  return true;
}

// Sets a style on the selected shape as the panel changes.
function styleShape(key, val) {
  const s = selShape();
  if (!s || (key === 'f' && s.t !== 'box')) return;
  pushHistory(vsel.l, 'style' + key + vsel.i);
  s[key] = val;
  drawSketch(vsel.l);
  requestRender();
}

// Layer point -> doc point (the inverse of docToLayer).
function layerToDoc(l, x, y) {
  const dx = (x - l.w / 2) * l.scale, dy = (y - l.h / 2) * l.scale;
  const a = (l.rot * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
  return [l.x + (l.w * l.scale) / 2 + dx * cs - dy * sn, l.y + (l.h * l.scale) / 2 + dx * sn + dy * cs];
}

// Handles of the selected shape, in layer units: a line has its two ends,
// anything else the corners and edge midpoints of its box.
function handlesOf(s) {
  if (s.t === 'line') return [{ end: 'a', p: s.a }, { end: 'b', p: s.b }];
  const [x0, y0, x1, y1] = shapeBox(s);
  const hs = [];
  for (const hy of [0, 0.5, 1]) {
    for (const hx of [0, 0.5, 1]) {
      if (hx === 0.5 && hy === 0.5) continue;
      hs.push({ h: [hx, hy], p: [x0 + hx * (x1 - x0), y0 + hy * (y1 - y0)] });
    }
  }
  return hs;
}

// Draws the selection over the preview. Only the preview: exports render
// without it.
function drawOverlay() {
  const s = selShape();
  if (!s || state.compare) return;
  const l = vsel.l;
  const k = view.width / state.doc.w;
  const px = view.width / view.getBoundingClientRect().width; // view pixels per screen pixel
  const toView = (p) => layerToDoc(l, p[0], p[1]).map((v) => v * k);
  vctx.save();
  vctx.setTransform(1, 0, 0, 1, 0, 0);
  vctx.globalAlpha = 1;
  vctx.globalCompositeOperation = 'source-over';
  vctx.strokeStyle = token('--accent');
  vctx.fillStyle = token('--bg');
  vctx.lineWidth = px;
  if (s.t !== 'line') {
    const [x0, y0, x1, y1] = shapeBox(s);
    vctx.setLineDash([4 * px, 3 * px]);
    vctx.beginPath();
    [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].forEach((q, i) => vctx[i ? 'lineTo' : 'moveTo'](...toView(q)));
    vctx.closePath();
    vctx.stroke();
    vctx.setLineDash([]);
  }
  const r = 4 * px;
  for (const hd of handlesOf(s)) {
    const [hx, hy] = toView(hd.p);
    vctx.fillRect(hx - r, hy - r, r * 2, r * 2);
    vctx.strokeRect(hx - r, hy - r, r * 2, r * 2);
  }
  vctx.restore();
}

/* ---------------- pointer ---------------- */

let sk = null; // the shape being drawn, or the selection being dragged

const docPoint = (e, rect) => [
  ((e.clientX - rect.left) / rect.width) * state.doc.w,
  ((e.clientY - rect.top) / rect.height) * state.doc.h,
];
const layerPoint = (l, p) => docToLayer(l, p[0], p[1]).map(round1);
// screen pixels -> layer units
const layerTol = (l, rect, n) => (n * (state.doc.w / rect.width)) / l.scale;

// Shift: the end of a line turns to the nearest 15 degree step (in canvas
// space, so it holds on a rotated layer) and keeps its length.
function snapLine(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const ang = Math.round(Math.atan2(dy, dx) / SKETCH_SNAP) * SKETCH_SNAP;
  return [a[0] + Math.cos(ang) * len, a[1] + Math.sin(ang) * len];
}

// The shape as it stands for the latest pointer position and Shift state.
function liveShape() {
  const { l, tool, shift, cur } = sk;
  const base = { c: brush.color, w: round1(brush.width / l.scale) }; // width in canvas pixels
  if (tool === 'pen') {
    const pts = shift ? [...sk.pts, ...layerPoint(l, cur)] : sk.pts;
    return { t: 'pen', pts, ...base };
  }
  if (tool === 'line') {
    const end = shift ? snapLine(sk.start, cur) : cur;
    return { t: 'line', a: layerPoint(l, sk.start), b: layerPoint(l, end), ...base };
  }
  const a = layerPoint(l, sk.start);
  let b = layerPoint(l, cur);
  if (shift) {
    const dx = b[0] - a[0], dy = b[1] - a[1], m = Math.max(Math.abs(dx), Math.abs(dy));
    b = [round1(a[0] + Math.sign(dx || 1) * m), round1(a[1] + Math.sign(dy || 1) * m)];
  }
  return { t: 'box', a, b, f: brush.fill ? brush.fillColor : null, ...base };
}

function paintLive() {
  const l = sk.l;
  const x = l.bmp.getContext('2d');
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.clearRect(0, 0, l.bmp.width, l.bmp.height);
  x.drawImage(sk.before, 0, 0);
  x.setTransform(l.res, 0, 0, l.res, 0, 0);
  traceShape(x, liveShape());
  requestRender();
}

// Adds a pen point, skipping ones too close to the last to matter.
function penPush(p) {
  const n = sk.pts.length;
  if (n && Math.hypot(p[0] - sk.pts[n - 2], p[1] - sk.pts[n - 1]) < Math.max(0.5, brush.width * 0.05)) return;
  sk.pts.push(p[0], p[1]);
}

// What the select tool would grab at layer point lp: a handle of the
// selected shape, else the topmost shape there.
function grabAt(l, lp, rect) {
  const tol = layerTol(l, rect, HANDLE_PX);
  const s = selShape();
  if (s) {
    const hd = handlesOf(s).find((hd) => Math.hypot(lp[0] - hd.p[0], lp[1] - hd.p[1]) <= tol);
    if (hd) return { i: vsel.i, hd };
  }
  for (let i = l.sketch.shapes.length - 1; i >= 0; i--) {
    if (hitShape(l.sketch.shapes[i], lp, tol * 0.6)) return { i, hd: null };
  }
  return null;
}

function selectDown(e, rect, l) {
  const p = docPoint(e, rect);
  const lp = docToLayer(l, ...p);
  const g = grabAt(l, lp, rect);
  if (!g) { selectShape(l, null); return false; } // empty space: drag the layer
  if (!g.hd && e.altKey) {
    // Alt+drag moves a copy
    pushHistory(l);
    l.sketch.shapes.push(structuredClone(l.sketch.shapes[g.i]));
    g.i = l.sketch.shapes.length - 1;
    l.histKey = 'copy';
  }
  if (!vsel || vsel.i !== g.i) selectShape(l, g.i);
  view.setPointerCapture(e.pointerId);
  const orig = structuredClone(l.sketch.shapes[g.i]);
  sk = { l, tool: 'select', i: g.i, hd: g.hd, orig, box: shapeBox(orig), start: lp, cur: p, shift: e.shiftKey, rect, moved: l.histKey === 'copy' };
  return true;
}

function selectMove(e) {
  const { l, i, hd, orig, box } = sk;
  const p = docPoint(e, sk.rect);
  sk.cur = p;
  const lp = docToLayer(l, ...p);
  if (!sk.moved) {
    if (Math.hypot(lp[0] - sk.start[0], lp[1] - sk.start[1]) < layerTol(l, sk.rect, 2)) return;
    pushHistory(l);
    sk.moved = true;
  }
  let s;
  if (!hd) {
    // move; Shift keeps it level or plumb
    let dx = lp[0] - sk.start[0], dy = lp[1] - sk.start[1];
    if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    s = mapShape(orig, (q) => [q[0] + dx, q[1] + dy]);
  } else if (hd.end) {
    // a line's end; Shift snaps it to 15 degrees about the other end
    const other = hd.end === 'a' ? orig.b : orig.a;
    let end = p;
    if (e.shiftKey) end = snapLine(layerToDoc(l, ...other), p);
    s = { ...orig, [hd.end]: docToLayer(l, ...end).map(round1) };
  } else {
    // scale about the opposite handle; Shift keeps the proportions
    const [x0, y0, x1, y1] = box;
    const [hx, hy] = hd.h;
    const ax = x0 + (1 - hx) * (x1 - x0), ay = y0 + (1 - hy) * (y1 - y0);
    const fx = x0 + hx * (x1 - x0), fy = y0 + hy * (y1 - y0);
    let sx = hx === 0.5 || fx === ax ? 1 : (lp[0] - ax) / (fx - ax);
    let sy = hy === 0.5 || fy === ay ? 1 : (lp[1] - ay) / (fy - ay);
    if (e.shiftKey) {
      const m = hx === 0.5 ? Math.abs(sy) : hy === 0.5 ? Math.abs(sx) : Math.max(Math.abs(sx), Math.abs(sy));
      sx = Math.sign(sx || 1) * m;
      sy = Math.sign(sy || 1) * m;
    }
    s = mapShape(orig, (q) => [ax + (q[0] - ax) * sx, ay + (q[1] - ay) * sy]);
  }
  l.sketch.shapes[i] = s;
  drawSketch(l);
  requestRender();
}

function sketchDown(e, rect) {
  const l = selLayer();
  const tool = toolFor(l);
  if (!isDrawLayer(l) || tool === 'move') return false;
  if (!l.visible) { setStatus('! THIS LAYER IS HIDDEN. SHOW IT TO EDIT IT', true); return true; }
  if (tool === 'select') return selectDown(e, rect, l);
  view.setPointerCapture(e.pointerId);
  const p = docPoint(e, rect);
  // keep what is already drawn, so the live shape can be redrawn over it
  const before = document.createElement('canvas');
  before.width = l.bmp.width;
  before.height = l.bmp.height;
  before.getContext('2d').drawImage(l.bmp, 0, 0);
  sk = { l, tool, start: p, cur: p, shift: e.shiftKey, pts: [], before, rect };
  if (tool === 'pen') {
    // Shift+click joins the last pen stroke on this layer to here
    const last = l.sketch.lastPen;
    if (e.shiftKey && last) sk.pts.push(...last);
    else penPush(layerPoint(l, p));
  }
  paintLive();
  return true;
}

function sketchMove(e) {
  if (!sk) { hoverCursor(e); return; }
  if (sk.tool === 'select') { selectMove(e); return; }
  const p = docPoint(e, sk.rect);
  if (sk.tool === 'pen') {
    // releasing Shift fixes the straight segment where it was
    if (sk.shift && !e.shiftKey) penPush(layerPoint(sk.l, sk.cur));
    if (!e.shiftKey) penPush(layerPoint(sk.l, p));
  }
  sk.cur = p;
  sk.shift = e.shiftKey;
  paintLive();
}

function sketchUp(e) {
  if (!sk) return;
  const { l } = sk;
  if (e.type === 'pointercancel') { cancelSketch(); return; }
  sketchMove(e);
  if (sk.tool === 'select') {
    sk = null;
    l.sketch.lastPen = lastPenOf(l);
    sketchUI.update();
    return;
  }
  const s = liveShape();
  sk = null;
  if (s.t === 'pen') {
    if (!s.pts.length) { drawSketch(l); return; }
    s.pts = s.pts.slice();
    l.sketch.lastPen = s.pts.slice(-2);
  }
  pushHistory(l);
  l.sketch.shapes.push(s);
  drawSketch(l);
  requestRender();
  sketchUI.update();
}

function cancelSketch() {
  if (!sk) return;
  const { l } = sk;
  if (sk.tool === 'select' && sk.moved) {
    l.sketch.shapes = l.hist.pop(); // back to before the drag
    l.histKey = null;
  }
  sk = null;
  drawSketch(l);
  requestRender();
  sketchUI.update();
}

const CURSORS = { '0,0': 'nwse-resize', '1,1': 'nwse-resize', '1,0': 'nesw-resize', '0,1': 'nesw-resize', '0.5,0': 'ns-resize', '0.5,1': 'ns-resize', '0,0.5': 'ew-resize', '1,0.5': 'ew-resize' };

// The select tool's cursor says what a drag would do.
function hoverCursor(e) {
  const l = selLayer();
  if (picking || !state.doc || toolFor(l) !== 'select' || !isDrawLayer(l)) return;
  const rect = view.getBoundingClientRect();
  const g = grabAt(l, docToLayer(l, ...docPoint(e, rect)), rect);
  view.style.cursor = !g ? '' : !g.hd ? 'move' : g.hd.end ? 'crosshair' : CURSORS[g.hd.h.join()];
}

// Shift pressed or let go without moving the pointer still updates the shape.
function sketchShift(e) {
  if (!sk || e.key !== 'Shift') return;
  const r = sk.rect;
  sketchMove({ clientX: r.left + (sk.cur[0] / state.doc.w) * r.width, clientY: r.top + (sk.cur[1] / state.doc.h) * r.height, shiftKey: e.type === 'keydown' });
}

view.addEventListener('pointermove', sketchMove);
view.addEventListener('pointerup', sketchUp);
view.addEventListener('pointercancel', sketchUp);
document.addEventListener('keyup', sketchShift);

/* ---------------- keys ---------------- */

function setTool(t) {
  brush.tool = t;
  if (t !== 'select') vsel = null;
  sketchUI.update();
  sketchHint();
  requestRender();
}

document.addEventListener('keydown', (e) => {
  sketchShift(e);
  if (e.key === 'Escape') {
    if (sk) { cancelSketch(); return; }
    if (selShape()) { selectShape(vsel.l, null); return; }
  }
  const l = selLayer();
  if (typing(e.target) || !isDrawLayer(l)) return;
  const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
  const k = e.key.toLowerCase();
  if (mod && !e.shiftKey && k === 'z') { e.preventDefault(); undoSketch(); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && !mod) { if (deleteShape()) e.preventDefault(); return; }
  if (mod || e.altKey || e.shiftKey) return;
  const t = k === 'v' ? (l.type === 'vector' ? 'select' : 'move') : TOOL_KEYS[k];
  if (t) { e.preventDefault(); setTool(t); }
});

/* ---------------- panel ---------------- */

const sketchUI = (() => {
  const root = $('sketchControls');
  const L = () => selLayer();

  const toolField = el('div', 'field');
  toolField.append(el('span', null, 'TOOL'));
  const choice = el('div', 'choice');
  choice.setAttribute('role', 'radiogroup');
  choice.setAttribute('aria-label', 'Drawing tool');
  toolField.append(choice);
  let shownTools = '';

  const colour = (label, key, onSet) => {
    const f = el('label', 'field');
    f.append(el('span', null, label));
    const c = el('input');
    c.type = 'color';
    c.setAttribute('aria-label', label);
    c.addEventListener('input', () => { brush[key] = c.value; onSet(c.value); });
    f.append(c);
    return { el: f, update: () => { c.value = brush[key]; } };
  };
  const color = colour('COLOR', 'color', (v) => styleShape('c', v));
  const width = makeSlider({ label: 'WIDTH', min: 1, max: 200, def: 8 }, () => brush.width,
    (v) => { brush.width = v; if (L()) styleShape('w', round1(v / L().scale)); });
  const fill = makeToggle('FILL BOXES', () => brush.fill, (v) => { brush.fill = v; styleShape('f', v ? brush.fillColor : null); });
  const fillColor = colour('FILL COLOR', 'fillColor', (v) => { if (selShape()?.f) styleShape('f', v); });

  const row = el('div', 'row wrap');
  const undo = el('button', 'btn', '>>UNDO');
  undo.title = 'Undo the last change on this layer (Cmd+Z)';
  undo.addEventListener('click', undoSketch);
  const del = el('button', 'btn', '>>DELETE SHAPE');
  del.title = 'Remove the selected shape (Delete)';
  del.addEventListener('click', deleteShape);
  const clear = el('button', 'btn', '>>CLEAR');
  clear.title = 'Remove every shape on this layer';
  clear.addEventListener('click', clearSketch);
  row.append(undo, del, clear);

  const note = el('p', 'note');

  root.append(toolField, color.el, width.el, fill.el, fillColor.el, row, note);
  const parts = [color, width, fill, fillColor];

  return {
    always: true, // also hides the panel and cursor with no layer selected
    update() {
      const l = L();
      const on = isDrawLayer(l);
      $('sketchSection').hidden = !on;
      const tool = toolFor(l);
      view.classList.toggle('drawing', on && ['pen', 'line', 'box'].includes(tool));
      if ((!on || tool !== 'select') && !picking) view.style.cursor = '';
      if (vsel && (vsel.l !== l || tool !== 'select' || !l.sketch.shapes[vsel.i])) { vsel = null; requestRender(); }
      if (!on) return;
      brush.tool = tool;
      const vector = l.type === 'vector';
      $('sketchTitle').textContent = vector ? '// VECTOR' : '// SKETCH';
      const tools = DRAW_TOOLS[l.type];
      if (shownTools !== tools.join()) {
        shownTools = tools.join();
        choice.textContent = '';
        for (const t of tools) {
          const b = el('button', null, t.toUpperCase());
          b.setAttribute('role', 'radio');
          b.dataset.tool = t;
          b.title = TOOL_TITLES[t];
          b.addEventListener('click', () => setTool(t));
          choice.append(b);
        }
      }
      for (const b of choice.children) {
        const sel = b.dataset.tool === tool;
        b.classList.toggle('selected', sel);
        b.setAttribute('aria-checked', String(sel));
      }
      parts.forEach((p) => p.update());
      undo.disabled = !l.hist?.length;
      clear.disabled = !l.sketch.shapes.length;
      del.hidden = !vector;
      del.disabled = !selShape();
      note.textContent = vector
        ? 'SELECT: CLICK A SHAPE, DRAG TO MOVE (ALT COPIES), DRAG A HANDLE TO RESIZE (SHIFT KEEPS PROPORTIONS), ARROWS NUDGE. COLOR AND WIDTH CHANGE THE SELECTED SHAPE. DRAG EMPTY SPACE TO MOVE THE LAYER.'
        : 'SHAPES TAKE THE COLOR AND WIDTH SET WHEN THEY ARE DRAWN. PEN: SHIFT DRAWS A STRAIGHT LINE FROM THE LAST POINT. LINE: SHIFT SNAPS TO 15 DEGREES. BOX: SHIFT MAKES A SQUARE.';
    },
  };
})();

layerUI.push(sketchUI); // refreshed with the other layer controls
$('addSketch').addEventListener('click', addSketchLayer);
$('addVector').addEventListener('click', addVectorLayer);
sketchUI.update();
