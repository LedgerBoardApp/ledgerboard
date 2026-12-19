// Viewport math for the Diagram Studio canvas: screen and world coordinates, zooming around a point,
// wheel and pinch input, fitting content, the dot grid and view animation. A view is `{x, y, zoom}`:
// the world point at the canvas's top-left corner and the scale, so screen = (world - xy) * zoom.
// Pure functions; screen points are relative to the canvas's top-left corner.
import { clampZoom } from './diagram-geometry.mjs';

/** Zoom levels that `+`/`-` and the zoom buttons step through (10 %–400 %). */
export const canvasZoomStops = Object.freeze([0.1, 0.15, 0.2, 0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1,
  1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4]);

const zoomEpsilon = 1e-6;
const wheelLine = 16;
const wheelZoomRate = 0.006;
const wheelZoomStep = 50;

function finite(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

/** A usable view: finite coordinates and a zoom clamped to 10 %–400 %. */
export function canvasNormalView(view) {
  return { x: finite(view?.x, 0), y: finite(view?.y, 0), zoom: clampZoom(view?.zoom) };
}

/** The world point under a screen point. */
export function canvasToWorld(view, [sx, sy]) {
  return [view.x + sx / view.zoom, view.y + sy / view.zoom];
}

/** The screen point of a world point. */
export function canvasToScreen(view, [x, y]) {
  return [(x - view.x) * view.zoom, (y - view.y) * view.zoom];
}

/** The view at `zoom` (clamped) that keeps the world point under screen point `anchor` in place. */
export function canvasZoomAt(view, zoom, anchor) {
  const next = clampZoom(zoom);
  const [wx, wy] = canvasToWorld(view, anchor);
  return { x: wx - anchor[0] / next, y: wy - anchor[1] / next, zoom: next };
}

/** The next zoom stop above (`direction` > 0) or below the current zoom, clamped to the range. */
export function canvasStepZoom(zoom, direction) {
  if (direction > 0) return canvasZoomStops.find(stop => stop > zoom + zoomEpsilon) ?? canvasZoomStops.at(-1);
  return canvasZoomStops.findLast(stop => stop < zoom - zoomEpsilon) ?? canvasZoomStops[0];
}

/** The view panned by a screen-space distance (content follows the pointer). */
export function canvasPan(view, dx, dy) {
  return { x: view.x - dx / view.zoom, y: view.y - dy / view.zoom, zoom: view.zoom };
}

/** A wheel event's deltas in pixels: line and page modes are converted. */
export function canvasWheelPixels({ deltaX = 0, deltaY = 0, deltaMode = 0 }, pageSize = 800) {
  const unit = deltaMode === 1 ? wheelLine : deltaMode === 2 ? pageSize : 1;
  return [deltaX * unit, deltaY * unit];
}

/**
 * The zoom after a Ctrl/⌘+wheel or trackpad pinch delta: small pinch deltas zoom smoothly and a
 * mouse wheel notch (about 100 px) zooms by a comfortable step.
 */
export function canvasWheelZoom(zoom, deltaY) {
  const step = Math.max(-wheelZoomStep, Math.min(wheelZoomStep, finite(deltaY, 0)));
  return clampZoom(zoom * Math.exp(-step * wheelZoomRate));
}

/**
 * The view for a two-finger pinch: the zoom scales with the finger distance and the world point that
 * was under the starting midpoint follows the current midpoint (so the gesture pans as well).
 */
export function canvasPinchView(start, [a0, b0], [a1, b1]) {
  const before = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]);
  const after = Math.hypot(b1[0] - a1[0], b1[1] - a1[1]);
  const zoom = clampZoom(before > 0 ? start.zoom * after / before : start.zoom);
  const [wx, wy] = canvasToWorld(start, [(a0[0] + b0[0]) / 2, (a0[1] + b0[1]) / 2]);
  const [mx, my] = [(a1[0] + b1[0]) / 2, (a1[1] + b1[1]) / 2];
  return { x: wx - mx / zoom, y: wy - my / zoom, zoom };
}

/**
 * The view that shows page `bounds` (`[left, top, right, bottom]`) centred in a `width`×`height`
 * canvas with `padding` pixels around it (reduced on small canvases), zoomed no further than
 * `maxZoom`. Without bounds the page origin sits `padding` pixels from the top-left at 100 %.
 */
export function canvasFitView(bounds, width, height, { padding = 64, maxZoom = 1 } = {}) {
  if (!bounds || !(width > 0) || !(height > 0)) return { x: -padding, y: -padding, zoom: 1 };
  const pad = Math.min(padding, width / 6, height / 6);
  const contentWidth = Math.max(1, bounds[2] - bounds[0]);
  const contentHeight = Math.max(1, bounds[3] - bounds[1]);
  const zoom = clampZoom(Math.min((width - pad * 2) / contentWidth, (height - pad * 2) / contentHeight, maxZoom));
  const cx = (bounds[0] + bounds[2]) / 2;
  const cy = (bounds[1] + bounds[3]) / 2;
  return { x: cx - width / 2 / zoom, y: cy - height / 2 / zoom, zoom };
}

/** The world rectangle `[left, top, right, bottom]` the canvas shows, grown by `margin` screen pixels. */
export function canvasVisibleBounds(view, width, height, margin = 0) {
  const pad = margin / view.zoom;
  return [view.x - pad, view.y - pad, view.x + width / view.zoom + pad, view.y + height / view.zoom + pad];
}

/** True when two views match to within a millionth. */
export function canvasSameView(a, b) {
  return Boolean(a && b) && Math.abs(a.x - b.x) < zoomEpsilon && Math.abs(a.y - b.y) < zoomEpsilon
    && Math.abs(a.zoom - b.zoom) < zoomEpsilon;
}

/**
 * The world rectangle a large page keeps painted: the visible area grown by `margin` of the canvas
 * size on every side, at the zoom it was made for. `previous` is kept while it still covers the view
 * and the zoom has changed by less than `rezoom` times, so small pans and zooms do not repaint.
 */
export function canvasCullWindow(view, width, height, previous = null, { margin = 0.35, rezoom = 1.5 } = {}) {
  const visible = canvasVisibleBounds(view, width, height);
  if (previous) {
    const ratio = view.zoom / previous.zoom;
    const [left, top, right, bottom] = previous.bounds;
    if (ratio < rezoom && ratio > 1 / rezoom && visible[0] >= left && visible[1] >= top
      && visible[2] <= right && visible[3] <= bottom) return previous;
  }
  return { bounds: canvasVisibleBounds(view, width, height, Math.max(width, height) * margin), zoom: view.zoom };
}

/**
 * How a drawing laid out for view `base` shows as `view` when it is scaled as a picture: the `scale`
 * and screen offset (`x`, `y`) of a transform whose origin is the canvas's top-left corner. Null when
 * the drawing must be laid out for `view` instead, because the scale has left `min`–`max`, where the
 * picture would look soft, or the view shows world outside `painted`, the bounds it has nodes for.
 */
export function canvasLens(base, view, width, height, painted = null, { min = 0.5, max = 3 } = {}) {
  const scale = view.zoom / base.zoom;
  if (!(scale >= min && scale <= max)) return null;
  if (painted) {
    const [left, top, right, bottom] = canvasVisibleBounds(view, width, height);
    if (left < painted[0] || top < painted[1] || right > painted[2] || bottom > painted[3]) return null;
  }
  return { scale, x: (base.x - view.x) * view.zoom, y: (base.y - view.y) * view.zoom };
}

/**
 * How far the picture of a drawing may grow, as the `max` of `canvasLens`, before the drawing is laid
 * out again, when a layout at the current view would hold `nodes` nodes. The picture softens as it
 * grows and a layout costs time for every node, so a layout of at most `cheap` nodes happens as soon
 * as the picture has grown `sharp` times, and a costlier one waits until it has grown `max` times.
 */
export function canvasLensMax(nodes, { cheap = 300, sharp = 1.25, max = 3 } = {}) {
  return nodes <= cheap ? sharp : max;
}

/**
 * The dot grid for a view: the screen `spacing` between dots (the world grid doubled until dots are at
 * least `minSpacing` pixels apart), the `offset` of the first dot and the dot `radius`.
 */
export function canvasGrid(view, gridSize = 20, { minSpacing = 12 } = {}) {
  let world = gridSize > 0 ? gridSize : 20;
  while (world * view.zoom < minSpacing) world *= 2;
  const spacing = world * view.zoom;
  const offset = value => ((-value * view.zoom) % spacing + spacing) % spacing;
  return { spacing, world, offset: [offset(view.x), offset(view.y)], radius: view.zoom >= 1.5 ? 1.25 : 1 };
}

/** Ease-out cubic for view animations. */
export function canvasEase(t) {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - (1 - clamped) ** 3;
}

/**
 * The view part `t` (0–1) of the way between two views on a `width`×`height` canvas: the centre moves
 * in a straight line and the zoom changes geometrically, so zooming feels even.
 */
export function canvasLerpView(from, to, t, width, height) {
  const zoom = Math.exp(Math.log(from.zoom) + (Math.log(to.zoom) - Math.log(from.zoom)) * t);
  const centre = view => [view.x + width / 2 / view.zoom, view.y + height / 2 / view.zoom];
  const [ax, ay] = centre(from);
  const [bx, by] = centre(to);
  return { x: ax + (bx - ax) * t - width / 2 / zoom, y: ay + (by - ay) * t - height / 2 / zoom, zoom };
}

/** The zoom as a whole percentage for labels and announcements. */
export function canvasZoomPercent(zoom) {
  return `${Math.round(zoom * 100)}%`;
}
