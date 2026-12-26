/* Meow Terminal: drives the Viewer component (see Viewer in DESIGN.md).
   Pinch (or CMD+scroll) zooms the content around the pointer, two-finger scroll pans it, and
   >>FIT brings it all back in view. No dependencies; load with a plain <script> tag.

   MeowViewer.bind(viewer, {
     size: () => [1920, 1080], // the content's own size in px (an array, or a function returning one)
     content: element,         // what moves (default: the viewer's .viewer-content)
     readout: element,         // shows VIEW:42% (optional)
     fit: button,              // the >>FIT button (optional)
     max: 8,                   // closest zoom, screen px per content px (8 = 800%)
     onMove: (scale) => {},    // every time the content is placed: redraw a cheap overlay here
     onSettle: (scale) => {},  // at the start, after a resize and once a gesture stops: redraw the
                               // content at its new size here
   })
   returns { scale(), layout(), fit(), zoomAt(factor, clientX, clientY) }. Call layout() after the
   content's size changes. */
(function (global) {
  'use strict';

  const PAD = 24; // room around the content when it fits, both sides together
  const MIN = 0.25; // furthest zoom out, relative to fitting
  const SETTLE = 150; // ms without a gesture before onSettle

  function bind(viewer, o) {
    const content = o.content || viewer.querySelector('.viewer-content');
    const max = o.max || 8;
    // zoom is relative to fitting, so a resized pane keeps it; x, y is how far the content's
    // centre sits from the viewer's centre, in px
    let zoom = 1, x = 0, y = 0, scale = 1, timer = 0;
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

    function place() {
      const [w, h] = typeof o.size === 'function' ? o.size() : o.size;
      const W = viewer.clientWidth, H = viewer.clientHeight;
      const fit = Math.max(0.01, Math.min((W - PAD) / w, (H - PAD) / h));
      zoom = clamp(zoom, MIN, Math.max(1, max / fit));
      scale = fit * zoom;
      const cw = Math.max(1, Math.floor(w * scale)), ch = Math.max(1, Math.floor(h * scale));
      // pan only as far as the content's edges; a side that fits stays centred
      const mx = Math.max(0, (cw + PAD - W) / 2), my = Math.max(0, (ch + PAD - H) / 2);
      x = clamp(x, -mx, mx);
      y = clamp(y, -my, my);
      content.style.width = cw + 'px';
      content.style.height = ch + 'px';
      content.style.left = Math.round((W - cw) / 2 + x) + 'px';
      content.style.top = Math.round((H - ch) / 2 + y) + 'px';
      if (o.readout) o.readout.textContent = 'VIEW:' + Math.round(scale * 100) + '%';
    }

    function settle() {
      clearTimeout(timer);
      place();
      if (o.onMove) o.onMove(scale);
      if (o.onSettle) o.onSettle(scale);
    }

    // A gesture only moves what is already drawn, so slow content can't make it stutter.
    function moved() {
      place();
      if (o.onMove) o.onMove(scale);
      clearTimeout(timer);
      timer = setTimeout(settle, SETTLE);
    }

    function zoomAt(factor, clientX, clientY) {
      const r = viewer.getBoundingClientRect();
      const px = clientX - r.left - r.width / 2, py = clientY - r.top - r.height / 2;
      const was = zoom, ox = x, oy = y;
      zoom *= factor;
      place(); // applies the zoom limits
      const g = zoom / was;
      x = px - (px - ox) * g;
      y = py - (py - oy) * g;
      moved();
    }

    function fit() {
      zoom = 1;
      x = y = 0;
      settle();
    }

    // A trackpad pinch arrives as a wheel event with ctrlKey set.
    viewer.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const speed = (e.deltaMode ? 0.1 : 0.0025) * (e.ctrlKey && !e.metaKey ? 4 : 1);
        zoomAt(Math.exp(-e.deltaY * speed), e.clientX, e.clientY);
        return;
      }
      const unit = e.deltaMode === 1 ? 16 : 1;
      const sideways = e.shiftKey && !e.deltaX; // Shift turns a mouse wheel sideways
      x -= (sideways ? e.deltaY : e.deltaX) * unit;
      y -= (sideways ? 0 : e.deltaY) * unit;
      moved();
    }, { passive: false });

    if (o.fit) o.fit.addEventListener('click', fit);
    new ResizeObserver(settle).observe(viewer);
    settle();

    return { scale: () => scale, layout: settle, fit, zoomAt };
  }

  global.MeowViewer = { bind };
})(typeof window !== 'undefined' ? window : this);
