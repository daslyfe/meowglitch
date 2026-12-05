'use strict';

/* ------------------------------------------------------------------
   Projects. A .meowglitch file is JSON: the canvas, every layer's
   settings, the master FX and export settings, with each source image
   embedded once (as its original file, base64). Text, sketch and vector
   layers are stored as their settings or shapes and redrawn on open.
   Shares globals with app.js, browser.js and text.js.
------------------------------------------------------------------ */

const PROJECT_EXT = '.meowglitch';
const PROJECT_VERSION = 1;
const PROJECT_TYPES = [{ description: 'MEOW GLITCH project', accept: { 'application/json': [PROJECT_EXT] } }];
const LAYER_KEYS = ['name', 'x', 'y', 'scale', 'rot', 'opacity', 'blend', 'visible', 'trimL', 'trimR', 'trimT', 'trimB'];

const project = { name: null, handle: null }; // where the last save or open went

const isProjectFile = (f) => /\.meowglitch$/i.test(f?.name || '');

const blobToDataURL = (blob) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(r.result);
  r.onerror = () => rej(r.error);
  r.readAsDataURL(blob);
});

// A layer without its original file (none so far, but be safe) gets a PNG.
async function layerSource(l) {
  if (l.src) return l.src;
  const c = document.createElement('canvas');
  c.width = l.bmp.width;
  c.height = l.bmp.height;
  c.getContext('2d').drawImage(l.bmp, 0, 0);
  l.src = await new Promise((r) => c.toBlob(r, 'image/png'));
  return l.src;
}

async function serializeProject() {
  const images = [];
  const index = new Map(); // blob -> images[] index, so duplicates share one copy
  const layers = [];
  for (const l of state.layers) {
    const o = { type: ['text', 'sketch', 'vector'].includes(l.type) ? l.type : 'image' };
    for (const k of LAYER_KEYS) o[k] = l[k];
    o.key = { ...l.key };
    o.fx = l.fx;
    if (o.type === 'text') {
      o.text = { ...l.text };
      o.w = l.w;
      o.h = l.h;
    } else if (o.type === 'sketch' || o.type === 'vector') {
      o.sketch = { shapes: l.sketch.shapes };
      o.w = l.w;
      o.h = l.h;
    } else {
      const src = await layerSource(l);
      if (!index.has(src)) { index.set(src, images.length); images.push(await blobToDataURL(src)); }
      o.image = index.get(src);
    }
    layers.push(o);
  }
  return JSON.stringify({
    app: 'meowglitch',
    version: PROJECT_VERSION,
    doc: { ...state.doc },
    selected: state.layers.findIndex((l) => l.id === state.sel),
    fxTab: state.fxTab,
    master: state.master,
    export: { format: state.format, quality: state.quality, outScale: state.outScale },
    layers,
    images,
  });
}

// Saved FX over today's defaults, so older files still open after new FX
// or params are added.
function mergeFx(saved, master) {
  const fx = defaultFx(master);
  for (const id of Object.keys(fx)) {
    if (saved?.[id] && typeof saved[id] === 'object') Object.assign(fx[id], saved[id]);
  }
  return fx;
}

async function loadProjectData(json) {
  const p = JSON.parse(json);
  if (p?.app !== 'meowglitch' || !p.doc || !Array.isArray(p.layers)) throw new Error('not a MEOW GLITCH project');
  if (p.version > PROJECT_VERSION) throw new Error('made by a newer version');

  const blobs = await Promise.all((p.images || []).map((u) => fetch(u).then((r) => r.blob())));
  const layers = [];
  for (const o of p.layers) {
    let l;
    if (o.type === 'text') {
      l = makeLayer(document.createElement('canvas'), 'TEXT');
      l.type = 'text';
      l.text = { ...o.text };
      l.w = o.w || 1;
      l.h = o.h || 1;
    } else if (o.type === 'sketch' || o.type === 'vector') {
      l = makeLayer(document.createElement('canvas'), o.type.toUpperCase());
      l.type = o.type;
      l.sketch = { shapes: Array.isArray(o.sketch?.shapes) ? o.sketch.shapes : [] };
      l.w = o.w || p.doc.w;
      l.h = o.h || p.doc.h;
    } else {
      const src = blobs[o.image];
      if (!src) continue;
      const bmp = await createImageBitmap(src, { imageOrientation: 'from-image' });
      l = makeLayer(bmp, o.name);
      l.src = src;
    }
    for (const k of LAYER_KEYS) if (o[k] !== undefined) l[k] = o[k];
    Object.assign(l.key, o.key);
    l.fx = mergeFx(o.fx, false);
    if (l.type === 'text') drawText(l); // keeps the saved centre
    if (l.sketch) { l.hist = []; l.sketch.lastPen = lastPenOf(l); drawSketch(l); }
    layers.push(l);
  }

  state.layers.forEach((l) => l.bmp.close?.());
  state.layers = layers;
  state.doc = { w: p.doc.w, h: p.doc.h, name: p.doc.name || 'untitled' };
  state.sel = layers[p.selected]?.id ?? layers[layers.length - 1]?.id ?? null;
  state.fxTab = p.fxTab === 'master' ? 'master' : 'layer';
  state.master = mergeFx(p.master, true);
  if (p.export) {
    state.format = p.export.format ? 1 : 0;
    state.quality = clamp(+p.export.quality || 92, 10, 100);
    state.outScale = clamp(+p.export.outScale || 100, 10, 400);
  }
  exportUI.forEach((u) => u.update());
  refreshAll();
  // text layers redraw once their fonts have loaded
  for (const l of layers) if (l.type === 'text') updateText(l);
}

function setProject(name, handle) {
  project.name = name;
  project.handle = handle;
  document.title = name ? `${name} - MEOW GLITCH` : 'MEOW GLITCH';
}

/* ---------------- open ---------------- */

async function openProjectFile(file, handle = null) {
  setStatus('> OPENING ' + file.name.toUpperCase() + '...', false, true);
  try {
    await loadProjectData(await file.text());
    setProject(file.name, handle);
    setStatus('> OPENED ' + file.name.toUpperCase());
  } catch (err) {
    console.error(err);
    setStatus('! COULD NOT OPEN ' + file.name.toUpperCase() + ': ' + String(err.message || err).toUpperCase(), true);
  }
}

async function openProject() {
  if (!window.showOpenFilePicker) { $('projectPick').click(); return; }
  let handle;
  try {
    [handle] = await showOpenFilePicker({ types: PROJECT_TYPES, excludeAcceptAllOption: false });
  } catch (err) {
    if (err.name !== 'AbortError') { console.error(err); $('projectPick').click(); }
    return;
  }
  await openProjectFile(await handle.getFile(), handle);
}

/* ---------------- save ---------------- */

let saving = false;

async function writeHandle(handle, json) {
  if (handle.queryPermission && (await handle.queryPermission({ mode: 'readwrite' })) !== 'granted') {
    if ((await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('permission denied');
  }
  const w = await handle.createWritable();
  await w.write(json);
  await w.close();
}

// Saves over the last saved or opened file; asks where when there is none,
// or when `as` is set.
async function saveProject(as = false) {
  if (!state.doc || saving) return;
  saving = true;
  const btn = $('saveProject');
  btn.textContent = '>>SAVING...';
  btn.disabled = true;
  try {
    setStatus('> SAVING...', false, true);
    const json = await serializeProject();
    const suggested = project.name || (state.doc.name.replace(/\.[^.]+$/, '') || 'untitled') + PROJECT_EXT;
    let handle = as ? null : project.handle;
    if (!handle && window.showSaveFilePicker) {
      try {
        handle = await showSaveFilePicker({ suggestedName: suggested, types: PROJECT_TYPES });
      } catch (err) {
        if (err.name === 'AbortError') { idleStatus(); return; }
        console.error(err);
      }
    }
    if (handle) {
      await writeHandle(handle, json);
      setProject(handle.name, handle);
      setStatus('> SAVED ' + handle.name.toUpperCase());
    } else {
      // no file system access: download it instead
      const a = el('a');
      a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      a.download = suggested;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      setProject(suggested, null);
      setStatus('> SAVED ' + suggested.toUpperCase());
    }
  } catch (err) {
    console.error(err);
    setStatus('! COULD NOT SAVE THE PROJECT: ' + String(err.message || err).toUpperCase(), true);
  } finally {
    saving = false;
    btn.textContent = '>>SAVE PROJECT';
    btn.disabled = !state.doc;
  }
}

$('openProject').addEventListener('click', openProject);
$('saveProject').addEventListener('click', () => saveProject(false));
$('projectPick').addEventListener('change', (e) => { if (e.target.files[0]) openProjectFile(e.target.files[0]); e.target.value = ''; });
