import { isConnector, isNode, nodeBounds } from './diagram-geometry.mjs';
import { visibleDiagramPage } from './diagram-layers.mjs';
import { packRegistryVersion } from './diagram-packs.mjs';
import { boundsOf, connectorGeometry, pageBounds } from './diagram-routing.mjs';
import { canvasPan } from './diagram-canvas-view.mjs';

// The mini-map keeps a simplified page, not DOM per object. The controller can cache that list as
// a bitmap and redraw just the viewport each frame, even on a large page.
const geometryCache = new WeakMap();
const emptyBounds = [0, 0, 1, 1];

/** Visible page bounds, object rectangles and connector lines, cached per page and pack registry. */
export function diagramMinimapGeometry(page) {
  if (!page) return { bounds: emptyBounds, rectangles: [], lines: [], empty: true };
  const version = packRegistryVersion();
  const previous = geometryCache.get(page);
  if (previous?.version === version) return previous.geometry;
  const scope = visibleDiagramPage(page);
  const bounds = pageBounds(page);
  const rectangles = [];
  const lines = [];
  for (const id of scope.order) {
    const object = scope.objects[id];
    if (isNode(object)) rectangles.push({ id, bounds: nodeBounds(object) });
    else if (isConnector(object)) {
      const geometry = connectorGeometry(page, id);
      if (geometry) lines.push({ id, points: geometry.points.map(({ x, y }) => [x, y]) });
    } else if (object.kind === 'ink') {
      const box = boundsOf(page, [id]);
      if (box) rectangles.push({ id, bounds: box });
    }
  }
  const geometry = { bounds: bounds ?? emptyBounds, rectangles, lines, empty: !bounds };
  geometryCache.set(page, { version, geometry });
  return geometry;
}

/** World-to-mini-map mapping, with a fixed margin and no stretching of either axis. */
export function diagramMinimapProjection(bounds, width, height, padding = 8) {
  if (!bounds || !(width > 0) || !(height > 0)) return null;
  const pad = Math.min(padding, width / 4, height / 4);
  const spanX = Math.max(1, bounds[2] - bounds[0]);
  const spanY = Math.max(1, bounds[3] - bounds[1]);
  const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
  return { x: (width - spanX * scale) / 2, y: (height - spanY * scale) / 2, scale, width, height, world: [bounds[0], bounds[1]] };
}

const round = value => Math.round(value * 100) / 100;

/** The world point under a mini-map point. The projection's origin is in mini-map coordinates. */
export function diagramMinimapPoint(projection, [x, y]) {
  return [round(projection.world[0] + (x - projection.x) / projection.scale), round(projection.world[1] + (y - projection.y) / projection.scale)];
}

/** The mini-map rectangle `[x, y, width, height]` for world `bounds`, which can extend off-panel. */
export function diagramMinimapRect(projection, bounds) {
  const x = projection.x + (bounds[0] - projection.world[0]) * projection.scale;
  const y = projection.y + (bounds[1] - projection.world[1]) * projection.scale;
  return [round(x), round(y), round((bounds[2] - bounds[0]) * projection.scale), round((bounds[3] - bounds[1]) * projection.scale)];
}

/** The view centred on a mini-map point, without changing zoom. */
export function diagramMinimapCenter(view, projection, point, width, height) {
  const [x, y] = diagramMinimapPoint(projection, point);
  return { x: round(x - width / 2 / view.zoom), y: round(y - height / 2 / view.zoom), zoom: view.zoom };
}

/** The view after dragging from `from` to `to` on the mini-map; the viewport follows the pointer. */
export function diagramMinimapDrag(view, projection, from, to) {
  return { x: round(view.x + (to[0] - from[0]) / projection.scale), y: round(view.y + (to[1] - from[1]) / projection.scale), zoom: view.zoom };
}

/** Arrows pan in the same direction and screen distance as the canvas; Shift is a larger step. */
export function diagramMinimapNudge(view, key, large = false) {
  const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (!Object.hasOwn(directions, key)) return view;
  const [dx, dy] = directions[key];
  const step = large ? 240 : 48;
  return canvasPan(view, -dx * step, -dy * step);
}
