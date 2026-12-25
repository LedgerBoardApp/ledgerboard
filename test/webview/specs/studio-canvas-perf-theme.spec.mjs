import { test, expect } from '@playwright/test';

import {
  HOME_VIEW, VIEWPORT, canvasView, clickWorld, currentTool, dragWorld, emptyDiagram, focusCanvas, gridDiagram, openCanvas, pageOrder, selection,
  setView, studioObject, toClient, waitForAdded,
} from './studio-canvas-fixture.mjs';
import { openStudio, showPanel } from './studio-panels-fixture.mjs';

test.use({ viewport: VIEWPORT });

/**
 * Starts recording, in the page, how long each pointer or wheel event takes to reach a painted frame
 * and how many object nodes the scene layer rebuilds. The probe's frame callback is queued after the
 * canvas's own, so each sample covers the canvas's work for that event. The canvas detaches nodes far
 * outside the view and puts the same nodes back when they come near, so only an object whose node is
 * replaced by a different one counts as rebuilt.
 */
function startProbe(page) {
  return page.evaluate(() => {
    const probe = { samples: [], rebuilt: 0 };
    const sample = () => {
      const start = performance.now();
      requestAnimationFrame(() => probe.samples.push(performance.now() - start));
    };
    window.addEventListener('pointermove', (event) => {
      if (event.buttons) sample();
    });
    window.addEventListener('wheel', sample);
    const scene = document.getElementById('studioScene');
    const nodes = new Map([...scene.children].map((node) => [node.dataset.objectId, node]));
    new window.MutationObserver((records) => {
      for (const node of records.flatMap((record) => [...record.addedNodes])) {
        const known = nodes.get(node.dataset?.objectId);
        if (known && known !== node) probe.rebuilt += 1;
        nodes.set(node.dataset?.objectId, node);
      }
    }).observe(scene, { childList: true });
    window.__canvasProbe = probe;
  });
}

async function readProbe(page) {
  return page.evaluate(() => {
    const { samples, rebuilt } = window.__canvasProbe;
    const sorted = [...samples].sort((a, b) => a - b);
    return { count: sorted.length, median: sorted[Math.floor(sorted.length / 2)] ?? 0, worst: sorted.at(-1) ?? 0, rebuilt };
  });
}

/**
 * Zooms around a client point the way a trackpad pinch does: one Ctrl+wheel event at the start of
 * each animation frame. Sending the events from the page keeps every frame carrying exactly one zoom
 * step, however slowly the test process runs. Reads the canvas's `stats` counters in the frame after
 * each step, once the canvas has drawn it, and again once the zoom has come to rest. Returns how many
 * steps scaled the drawing as a picture, how many laid it out again and how many nodes those layouts
 * covered, how often the zoom came to rest between steps (the page stalled for longer than the
 * canvas's pause), whether it came to rest afterwards and how many layouts that added, and a trace
 * of the steps (`S` scaled, `L<nodes>` laid out, `R<nodes>` laid out after a rest).
 */
function zoomGesture(page, point, { steps, deltaY }) {
  return page.evaluate(({ x, y, steps, deltaY }) => new Promise((resolve) => {
    const svg = document.getElementById('studioCanvas');
    const { stats } = window.__studio.canvas;
    const read = () => ({ layouts: stats.layouts, layoutNodes: stats.layoutNodes, scaledFrames: stats.scaledFrames, zoomSettles: stats.zoomSettles });
    const counts = { scaled: 0, layouts: 0, layoutNodes: 0, pauses: 0 };
    const trace = [];
    let previous = read();
    let frame = 0;
    const rest = (after, deadline) => {
      // The rest is announced by a timer; the canvas lays the drawing out in the frame after it.
      if (stats.zoomSettles === after.zoomSettles && performance.now() < deadline) {
        requestAnimationFrame(() => rest(after, deadline));
        return;
      }
      requestAnimationFrame(() => resolve({
        ...counts,
        settled: stats.zoomSettles > after.zoomSettles,
        restLayouts: stats.layouts - after.layouts,
        trace: trace.join(' '),
      }));
    };
    const tick = () => {
      if (frame > 0) {
        const current = read();
        const nodes = current.layoutNodes - previous.layoutNodes;
        if (current.zoomSettles > previous.zoomSettles) {
          counts.pauses += 1;
          trace.push(`R${nodes}`);
        } else if (current.layouts > previous.layouts) {
          counts.layouts += current.layouts - previous.layouts;
          counts.layoutNodes += nodes;
          trace.push(`L${nodes}`);
        } else if (current.scaledFrames > previous.scaledFrames) {
          counts.scaled += current.scaledFrames - previous.scaledFrames;
          trace.push('S');
        } else {
          trace.push('-');
        }
        previous = current;
      }
      if (frame === steps) {
        rest(previous, performance.now() + 5000);
        return;
      }
      svg.dispatchEvent(new window.WheelEvent('wheel', { deltaY, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      frame += 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), { ...point, steps, deltaY });
}

/** WCAG contrast ratio between two `rgb()`/`rgba()` colours (alpha ignored). */
function contrast(first, second) {
  const luminance = (value) => {
    const [r, g, b] = value.match(/[\d.]+/g).slice(0, 3).map(Number).map((channel) => {
      const unit = channel / 255;
      return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

async function enableMinimap(page) {
  await page.evaluate(() => window.__studio.setSettings({ minimap: true }));
  await expect(page.locator('#studioMinimapCanvas')).toBeVisible();
  await expect(page.locator('#studioMinimapCanvas')).toHaveAttribute('data-object-count', '1999');
}

/** The computed canvas paper colour and the stroke and fill of a resize handle's knob. */
function chromeColours(page) {
  return page.evaluate(() => {
    const host = document.getElementById('studioCanvasHost');
    const knob = document.querySelector('[data-testid="studio-handle-se"] .studio-knob');
    const box = document.querySelector('.studio-sel-box');
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgb = (value) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      return `rgba(${r}, ${g}, ${b}, ${a / 255})`;
    };
    return {
      paper: rgb(getComputedStyle(host).backgroundColor),
      stroke: rgb(getComputedStyle(knob).stroke),
      fill: rgb(getComputedStyle(knob).fill),
      frame: rgb(getComputedStyle(box).stroke),
    };
  });
}

test.describe('Studio canvas performance', () => {
  test('an exact 1,000 objects stay responsive while panning, zooming and dragging', async ({ page }) => {
    const doc = gridDiagram(833);
    expect(doc.pages.p1.order).toHaveLength(1000);
    const errors = await openStudio(page, { doc });
    await setView(page, { x: -60, y: -120, zoom: 1 });
    await startProbe(page);
    const clear = () => page.evaluate(() => { window.__canvasProbe.samples = []; window.__canvasProbe.rebuilt = 0; });
    const point = await toClient(page, 400, 300);
    await page.mouse.move(point.x, point.y);
    for (let step = 0; step < 10; step += 1) await page.mouse.wheel(40, 60);
    await expect.poll(async () => (await readProbe(page)).count).toBeGreaterThanOrEqual(10);
    const pan = await readProbe(page);
    await clear();
    await page.keyboard.down('Control');
    for (let step = 0; step < 6; step += 1) await page.mouse.wheel(0, 80);
    await page.keyboard.up('Control');
    await expect.poll(async () => (await readProbe(page)).count).toBeGreaterThanOrEqual(6);
    const zoom = await readProbe(page);
    await clear();
    await setView(page, { x: -60, y: -120, zoom: 1 });
    await dragWorld(page, [60, 30], [380, 250], { steps: 24 });
    await expect.poll(async () => (await studioObject(page, 'n0')).box).toEqual([320, 220, 120, 60]);
    const drag = await readProbe(page);
    console.info(`STUDIO_1000 ${JSON.stringify({ pan, zoom, drag })}`);
    for (const probe of [pan, zoom, drag]) {
      expect(probe.median).toBeLessThan(120);
      expect(probe.worst).toBeLessThan(400);
    }
    expect(pan.rebuilt).toBe(0);
    expect(zoom.rebuilt).toBe(0);
    expect(drag.rebuilt).toBeLessThan(150);
    expect(errors).toEqual([]);
  });

  test('dragging a shape on a 1,500-object page stays responsive and only repaints what moved', async ({ page }) => {
    const errors = await openCanvas(page, { doc: gridDiagram(1500), view: { x: -60, y: -120, zoom: 1 } });
    await startProbe(page);
    await dragWorld(page, [60, 30], [380, 250], { steps: 24 });
    await expect.poll(async () => (await studioObject(page, 'n0')).box).toEqual([320, 220, 120, 60]);

    const probe = await readProbe(page);
    expect(probe.count).toBeGreaterThanOrEqual(20);
    // Generous bounds: a frame is about 16 ms; these only fail when a move rebuilds the page.
    expect(probe.median).toBeLessThan(120);
    expect(probe.worst).toBeLessThan(400);
    // The shape and its one connector are re-rendered per step; the other 1,800 nodes are untouched.
    expect(probe.rebuilt).toBeLessThan(150);
    expect(errors).toEqual([]);
  });

  test('panning and zooming a 1,500-object page never re-renders the scene', async ({ page }) => {
    await openCanvas(page, { doc: gridDiagram(1500), view: { x: -60, y: -120, zoom: 1 } });
    await startProbe(page);
    const point = await toClient(page, 400, 300);
    await page.mouse.move(point.x, point.y);
    for (let step = 0; step < 10; step += 1) await page.mouse.wheel(40, 60);
    await page.keyboard.down('Control');
    for (let step = 0; step < 6; step += 1) await page.mouse.wheel(0, 80);
    await page.keyboard.up('Control');
    await expect.poll(async () => (await readProbe(page)).count).toBeGreaterThanOrEqual(16);
    const probe = await readProbe(page);
    expect(probe.rebuilt).toBe(0);
    expect(probe.median).toBeLessThan(120);
  });

  test('a 1,999-object page paints only the shapes near the view and brings others in as the view moves', async ({ page }) => {
    const errors = await openCanvas(page, { doc: gridDiagram(1666), view: { x: -60, y: -120, zoom: 1 } });
    await enableMinimap(page);
    const painted = () => page.evaluate(() => [...document.querySelectorAll('#studioScene > [data-object-id]')]
      .map((node) => node.dataset.objectId));
    // Shapes far outside the view leave the scene, so a scale or style change never visits them.
    await expect.poll(async () => (await painted()).length).toBeLessThan(700);
    expect(await painted()).toContain('n0');
    expect(await painted()).not.toContain('n1665');
    expect(await painted()).not.toContain('e1626');
    // What stays keeps the page's paint order.
    const order = await pageOrder(page);
    const attached = await painted();
    expect(attached).toEqual(order.filter((id) => attached.includes(id)));

    // Wheel panning towards the far corner paints the shapes that come into view.
    const point = await toClient(page, 400, 300);
    await page.mouse.move(point.x, point.y);
    await startProbe(page);
    for (let step = 0; step < 40; step += 1) await page.mouse.wheel(100, 100);
    await expect.poll(async () => (await canvasView(page)).x).toBeGreaterThan(3000);
    await expect.poll(async () => (await painted()).includes('n1665')).toBe(true);
    expect(await painted()).toContain('e1626');
    expect(await painted()).not.toContain('n0');
    // Coming into view puts back the nodes the scene already built; none is rebuilt.
    expect((await readProbe(page)).rebuilt).toBe(0);

    // A shape that came into view is hit, selected and moved like any other.
    await clickWorld(page, [4060, 4030]);
    await expect.poll(() => selection(page)).toEqual(['n1665']);
    await focusCanvas(page);
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await studioObject(page, 'n1665')).box).toEqual([4001, 4000, 120, 60]);

    // Fitting the whole page paints everything again.
    await page.keyboard.press('Escape');
    await page.keyboard.press('0');
    await expect.poll(async () => (await painted()).length).toBe(1999);
    expect(errors).toEqual([]);
  });

  test('zooming in on a 1,999-object page scales the drawing as a picture and lands on a sharp, hit-testable drawing', async ({ page }) => {
    const errors = await openCanvas(page, { doc: gridDiagram(1666) });
    await enableMinimap(page);
    await page.keyboard.press('Escape');
    await focusCanvas(page);
    await page.keyboard.press('0');
    await expect.poll(async () => (await canvasView(page)).zoom).toBeLessThan(0.2);
    const scene = page.locator('#studioScene > [data-object-id]');
    const host = page.locator('#studioCanvasHost');
    await expect(host).not.toHaveAttribute('data-zooming');
    await expect(scene).toHaveCount(1999);
    // Zoom in around a shape in small steps, the way a trackpad pinch does, from the whole page to
    // about 170 %. Pointer events carry whole pixels, so the zoom anchors on the rounded point.
    const world = await toClient(page, 1660, 1530);
    const point = { x: Math.round(world.x), y: Math.round(world.y) };
    const anchor = await page.evaluate(({ x, y }) => window.__studio.canvas.clientToWorld(x, y), point);
    const fitted = await canvasView(page);
    await page.mouse.move(point.x, point.y);
    // Laid out at every step, the 20 steps cost 20 layouts of 24,351 nodes in all, most of them the
    // whole page. Scaled as a picture, 15 steps cost no layout and the other 5 re-base the picture
    // once its scale grows too coarse, 1,524 nodes in all, before one layout at rest. A frame that
    // arrives later than the canvas's pause brings the zoom to rest early, which makes it a
    // different gesture, so a gesture the page stalled in is repeated.
    const attempts = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0) {
        await page.keyboard.press('0');
        await expect.poll(() => canvasView(page)).toEqual(fitted);
        await expect(scene).toHaveCount(1999);
      }
      attempts.push(await zoomGesture(page, point, { steps: 20, deltaY: -20 }));
      if (attempts.at(-1).pauses === 0) break;
    }
    const gesture = attempts.at(-1);
    expect(gesture.pauses, `the zoom came to rest during every attempt: ${JSON.stringify(attempts)}`).toBe(0);
    const trace = `steps: ${gesture.trace}`;
    expect(gesture.scaled + gesture.layouts, trace).toBe(20);
    expect(gesture.scaled, trace).toBeGreaterThanOrEqual(15);
    expect(gesture.layoutNodes, trace).toBeLessThan(1999);
    // The zoom comes to rest in one layout at the final zoom: no picture scaling is left behind.
    expect(gesture.settled, trace).toBe(true);
    expect(gesture.restLayouts, trace).toBe(1);
    await expect(host).not.toHaveAttribute('data-zooming');

    const view = await canvasView(page);
    expect(view.zoom).toBeGreaterThan(1);
    const committed = await page.evaluate(() => ({
      lens: document.getElementById('studioCanvas').style.transform,
      transform: document.getElementById('studioScene').getAttribute('transform'),
    }));
    expect(committed.lens).toBe('');
    const [, tx, ty, scale] = committed.transform.match(/translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/).map(Number);
    expect(scale).toBeCloseTo(view.zoom, 5);
    expect(tx).toBeCloseTo(-view.x * view.zoom, 0);
    expect(ty).toBeCloseTo(-view.y * view.zoom, 0);
    // Only the shapes near the zoomed-in view stay in the scene.
    expect(await scene.count()).toBeLessThan(400);
    // The world point under the pointer stayed under it, and the shape there is hit straight away.
    const after = await toClient(page, ...anchor);
    expect(Math.abs(after.x - point.x)).toBeLessThan(1);
    expect(Math.abs(after.y - point.y)).toBeLessThan(1);
    await page.mouse.click(point.x, point.y);
    await expect.poll(() => selection(page)).toEqual(['n625']);
    expect(errors).toEqual([]);
  });

  test('a zoom in progress shows the drawing exactly where the finished zoom lays it out', async ({ page }) => {
    // Zoomed out far enough that most of the page is in view, so the zoom runs as a scaled picture.
    await openCanvas(page, { doc: gridDiagram(1666), view: { x: 0, y: 0, zoom: 0.2 } });
    const point = await toClient(page, 1660, 1530);
    // Two wheel steps inside one task, then a look at the drawing on the next frame while the
    // canvas still shows the zoom as a scaled picture.
    const zooming = await page.evaluate(async ({ x, y }) => {
      const svg = document.getElementById('studioCanvas');
      for (let step = 0; step < 2; step += 1) {
        svg.dispatchEvent(new window.WheelEvent('wheel', { deltaY: -45, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const rect = document.querySelector('#studioScene > [data-object-id="n625"]').getBoundingClientRect();
      return {
        lens: document.getElementById('studioCanvasHost').hasAttribute('data-zooming'),
        view: { ...window.__studio.canvas.view.get() },
        rect: [rect.left, rect.top, rect.width, rect.height],
      };
    }, point);
    expect(zooming.lens).toBe(true);
    await expect(page.locator('#studioCanvasHost')).not.toHaveAttribute('data-zooming');
    expect(await canvasView(page)).toEqual(zooming.view);
    const settled = await page.evaluate(() => {
      const rect = document.querySelector('#studioScene > [data-object-id="n625"]').getBoundingClientRect();
      return [rect.left, rect.top, rect.width, rect.height];
    });
    for (const [index, value] of settled.entries()) expect(Math.abs(value - zooming.rect[index])).toBeLessThan(0.5);
  });

  test('a pinch zoom into a few shapes of a large page keeps their text sharp', async ({ page }) => {
    await openCanvas(page, { doc: gridDiagram(1666), view: { x: 1200, y: 1200, zoom: 0.5 } });
    await showPanel(page, 'inspector');
    const point = await toClient(page, 1660, 1530);
    // A trackpad pinch: small Ctrl+wheel deltas, one per frame. The scaled picture of a few readable
    // shapes softens as it grows, so it is laid out again before it has grown much.
    const scales = await page.evaluate(async ({ x, y }) => {
      const svg = document.getElementById('studioCanvas');
      const seen = [];
      for (let step = 0; step < 8; step += 1) {
        svg.dispatchEvent(new window.WheelEvent('wheel', { deltaY: -10, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const lens = svg.style.transform.match(/^matrix\(([-\d.]+),/);
        seen.push(lens ? Number(lens[1]) : 1);
      }
      return seen;
    }, point);
    expect((await canvasView(page)).zoom).toBeGreaterThan(0.75);
    // The picture is used between layouts, but never grows past a quarter larger than its layout.
    expect(Math.max(...scales)).toBeGreaterThan(1);
    expect(Math.max(...scales)).toBeLessThanOrEqual(1.25);
    await expect(page.locator('#studioCanvasHost')).not.toHaveAttribute('data-zooming');
  });

  test('a press on the edge a zoom-out uncovers starts a marquee, a pan or a shape at once', async ({ page }) => {
    const errors = await openCanvas(page, { doc: gridDiagram(1666) });
    await page.keyboard.press('Escape');
    await focusCanvas(page);
    const host = page.locator('#studioCanvasHost');
    const height = await page.evaluate(() => document.getElementById('studioCanvasHost').clientHeight);
    // World y -50 sits at the canvas's vertical centre, left of and just above the grid's first shape.
    const start = { x: -300, y: -50 - Math.round(height / 2), zoom: 1 };
    const pressed = () => page.evaluate(() => window.edgePress);
    // Zooms out around the canvas centre while the scaled picture still stands in for the drawing,
    // and returns a point on the margin the shrinking picture uncovered. Still Ctrl+wheel events, as a
    // trackpad sends them, hold the zoom open until the next press however slowly the test runs.
    const zoomOut = async () => {
      await expect(host).not.toHaveAttribute('data-zooming');
      await setView(page, start);
      await focusCanvas(page);
      const edge = await page.evaluate(async () => {
        const surface = document.getElementById('studioCanvasHost');
        const svg = document.getElementById('studioCanvas');
        // The zoom starts from a drawing laid out for the view just set.
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const box = surface.getBoundingClientRect();
        const centre = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
        const wheel = (deltaY) => svg.dispatchEvent(new window.WheelEvent('wheel', { deltaY, ctrlKey: true, ...centre, bubbles: true, cancelable: true }));
        wheel(32);
        const hold = window.setInterval(() => wheel(0), 40);
        window.edgePress = null;
        window.addEventListener('pointerdown', (event) => {
          window.clearInterval(hold);
          window.edgePress = { target: event.target.id, zooming: surface.hasAttribute('data-zooming') };
        }, { capture: true, once: true });
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const picture = svg.getBoundingClientRect();
        const x = Math.round((box.left + picture.left) / 2);
        const y = Math.round(centre.clientY);
        return { x, y, margin: picture.left - box.left, zooming: surface.hasAttribute('data-zooming'), onHost: document.elementFromPoint(x, y) === surface };
      });
      expect(edge).toMatchObject({ zooming: true, onHost: true });
      expect(edge.margin).toBeGreaterThan(20);
      await page.mouse.move(edge.x, edge.y);
      return edge;
    };
    const onEdge = { target: 'studioCanvasHost', zooming: true };

    // Selecting: a marquee from the margin across the grid's first two rows and columns.
    await zoomOut();
    const corner = await toClient(page, 300, 170);
    await page.mouse.down();
    await page.mouse.move(corner.x, corner.y, { steps: 6 });
    await page.mouse.up();
    expect(await pressed()).toEqual(onEdge);
    await expect.poll(() => selection(page)).toEqual(expect.arrayContaining(['n0', 'n1', 'n41', 'n42']));
    expect(await selection(page)).not.toContain('n2');

    // Panning with Space held.
    let edge = await zoomOut();
    await page.keyboard.down(' ');
    await expect(host).toHaveAttribute('data-space', 'true');
    await expect(host).toHaveCSS('cursor', 'grab');
    const before = await canvasView(page);
    await page.mouse.down();
    await page.mouse.move(edge.x + 60, edge.y + 40, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up(' ');
    expect(await pressed()).toEqual(onEdge);
    await expect.poll(async () => {
      const view = await canvasView(page);
      return [Math.round((before.x - view.x) * view.zoom), Math.round((before.y - view.y) * view.zoom)];
    }).toEqual([60, 40]);

    // Drawing with the Rectangle tool.
    await focusCanvas(page);
    await page.keyboard.press('r');
    await expect.poll(() => currentTool(page)).toBe('rect');
    const ids = await pageOrder(page);
    expect(ids).toHaveLength(1999);
    edge = await zoomOut();
    // The uncovered edge shows the tool's cursor, like the drawing does.
    await expect(host).toHaveCSS('cursor', 'crosshair');
    await page.mouse.down();
    await page.mouse.move(edge.x + 100, edge.y + 70, { steps: 5 });
    await page.mouse.up();
    expect(await pressed()).toEqual(onEdge);
    const [added] = await waitForAdded(page, ids);
    expect(added.kind).toBe('rect');
    expect(errors).toEqual([]);
  });

  test('panning and zooming move the dot grid without restyling the drawing', async ({ page }) => {
    await openCanvas(page, { doc: gridDiagram(40), view: { x: -60, y: -120, zoom: 1 } });
    // Custom properties inherit, so one set on the canvas host on every frame restyles every node of
    // the drawing. The grid moves through the host's own background instead.
    const grid = () => page.evaluate(() => {
      const host = document.getElementById('studioCanvasHost');
      const custom = [...host.style].filter((name) => name.startsWith('--'));
      return {
        custom,
        dot: getComputedStyle(host).getPropertyValue('--studio-grid-dot'),
        sceneDot: getComputedStyle(document.getElementById('studioScene')).getPropertyValue('--studio-grid-dot'),
        position: host.style.backgroundPosition,
        size: host.style.backgroundSize,
      };
    });
    // The view applies at once; the host's background follows on the next frame.
    await expect.poll(async () => (await grid()).size).toBe('20px 20px');
    const before = await grid();
    const point = await toClient(page, 400, 300);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(7, 3);
    await expect.poll(async () => (await grid()).position).not.toBe(before.position);
    await page.keyboard.down('Control');
    for (let step = 0; step < 4; step += 1) await page.mouse.wheel(0, -80);
    await page.keyboard.up('Control');
    await expect.poll(async () => (await canvasView(page)).zoom).toBeGreaterThanOrEqual(1.5);
    const after = await grid();
    expect(after.size).not.toBe(before.size);
    // Dots grow a little when zoomed in, without the drawing inheriting the change.
    expect(after.dot).toBe('1.25px');
    expect(after.sceneDot).toBe('1px');
    expect(after.custom.every((name) => name === '--studio-grid-dot')).toBe(true);
  });
});

test.describe('Studio canvas themes', () => {
  for (const theme of ['light', 'dark']) {
    test(`the ${theme} theme paints the canvas and keeps handles at 3:1 contrast or better`, async ({ page }) => {
      const errors = await openCanvas(page, { theme, view: HOME_VIEW });
      await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-theme', theme);
      await clickWorld(page, [60, 30]);
      await expect(page.getByTestId('studio-handle-se')).toBeVisible();
      const colours = await chromeColours(page);
      expect(contrast(colours.stroke, colours.paper)).toBeGreaterThanOrEqual(3);
      expect(contrast(colours.frame, colours.paper)).toBeGreaterThanOrEqual(3);
      const paperIsDark = contrast(colours.paper, 'rgb(0, 0, 0)') < contrast(colours.paper, 'rgb(255, 255, 255)');
      expect(paperIsDark).toBe(theme === 'dark');
      expect(errors).toEqual([]);
    });
  }

  test('switching the editor theme repaints the drawing', async ({ page }) => {
    await openCanvas(page, { theme: 'light', view: HOME_VIEW });
    const textFill = (label) => page.locator('#studioScene text', { hasText: label }).evaluate((node) => getComputedStyle(node).fill);
    const light = await textFill('Gamma');
    const filled = await textFill('Alpha');
    await page.evaluate(() => document.body.classList.add('vscode-dark'));
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-theme', 'dark');
    await expect.poll(() => textFill('Gamma')).not.toBe(light);
    // A label on a light fill stays dark so it remains readable in the dark theme.
    expect(await textFill('Alpha')).toBe(filled);
    await page.evaluate(() => document.body.classList.remove('vscode-dark'));
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-theme', 'light');
    await expect.poll(() => textFill('Gamma')).toBe(light);
  });

  test('forced colours keep the handles and selection in system colours', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    const errors = await openCanvas(page, { view: HOME_VIEW });
    await clickWorld(page, [60, 30]);
    await expect(page.getByTestId('studio-handle-se')).toBeVisible();
    const colours = await chromeColours(page);
    expect(contrast(colours.stroke, colours.paper)).toBeGreaterThanOrEqual(3);
    expect(contrast(colours.frame, colours.paper)).toBeGreaterThanOrEqual(3);
    expect(colours.fill).toBe(colours.paper);
    expect(errors).toEqual([]);
  });

  for (const theme of ['light', 'dark']) {
    test(`forced colours draw edges, arrowheads and labels in system colours with the ${theme} theme`, async ({ page }) => {
      await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
      const errors = await openCanvas(page, { theme, view: HOME_VIEW });
      const drawn = () => page.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.setProperty('color', 'CanvasText');
        probe.style.setProperty('background-color', 'Canvas');
        document.body.append(probe);
        const system = { ink: getComputedStyle(probe).color, canvas: getComputedStyle(probe).backgroundColor };
        probe.remove();
        const edge = document.querySelector('#studioScene [data-object-id="ab"]');
        const line = [...edge.querySelectorAll('polyline, path')].find((node) => node.getAttribute('stroke') && node.getAttribute('stroke') !== 'transparent'
          && !node.closest('marker') && node.getAttribute('fill') === 'none');
        const head = [...edge.querySelectorAll('path, polygon')].find((node) => node !== line && node.getAttribute('fill') && node.getAttribute('fill') !== 'none');
        const label = [...edge.querySelectorAll('text')].find((node) => node.textContent.includes('calls'));
        const shape = document.querySelector('#studioScene [data-object-id="c"]');
        const outline = [...shape.querySelectorAll('rect, path')].find((node) => node.getAttribute('stroke') && node.getAttribute('stroke') !== 'transparent');
        return {
          ...system,
          paper: getComputedStyle(document.getElementById('studioCanvasHost')).backgroundColor,
          adjust: getComputedStyle(document.getElementById('studioScene')).forcedColorAdjust,
          edge: getComputedStyle(line).stroke,
          head: head ? getComputedStyle(head).fill : null,
          label: getComputedStyle(label).fill,
          outline: getComputedStyle(outline).stroke,
          shapeFill: getComputedStyle(outline).fill,
        };
      });
      await expect.poll(async () => (await drawn()).edge).toBe((await drawn()).ink);
      const colours = await drawn();
      expect(colours.adjust).toBe('none');
      expect(colours.paper).toBe(colours.canvas);
      for (const part of ['edge', 'head', 'label', 'outline']) {
        expect(colours[part], part).toBe(colours.ink);
        expect(contrast(colours[part], colours.paper), part).toBeGreaterThanOrEqual(4.5);
      }
      expect(colours.shapeFill).toBe(colours.canvas);

      // Leaving forced colours repaints in the app theme.
      await page.emulateMedia({ forcedColors: 'none' });
      await expect.poll(async () => (await drawn()).adjust).not.toBe('none');
      await expect.poll(async () => (await drawn()).edge).not.toBe(colours.ink);
      expect(errors).toEqual([]);
    });
  }

  test('an empty page shows the hint in both themes', async ({ page }) => {
    await openCanvas(page, { doc: emptyDiagram(), theme: 'dark' });
    const hint = page.locator('.studio-empty-hint');
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('Drag a shape in, or start from one of these.');
    const colours = await page.evaluate(() => {
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const rgb = (value) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = value;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
        return `rgb(${r}, ${g}, ${b})`;
      };
      return {
        ink: rgb(getComputedStyle(document.querySelector('.studio-empty-hint')).color),
        paper: rgb(getComputedStyle(document.getElementById('studioCanvasHost')).backgroundColor),
      };
    });
    expect(contrast(colours.ink, colours.paper)).toBeGreaterThanOrEqual(3);
  });
});

test.describe('Studio canvas read-only drawings', () => {
  test('a read-only drawing can be selected and viewed but not changed', async ({ page }) => {
    const errors = await openCanvas(page, { readOnly: true, view: HOME_VIEW });
    await clickWorld(page, [60, 30]);
    await dragWorld(page, [60, 30], [260, 230]);
    expect((await studioObject(page, 'a')).box).toEqual([0, 0, 120, 60]);
    await focusCanvas(page);
    await page.keyboard.press('Delete');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+d');
    await page.keyboard.press('r');
    await dragWorld(page, [400, 300], [500, 380]);
    expect(await pageOrder(page)).toEqual(['a', 'b', 'c', 'ab']);
    expect((await studioObject(page, 'a')).box).toEqual([0, 0, 120, 60]);
    await expect(page.locator('#studioAnnouncer')).not.toBeEmpty();
    expect(errors).toEqual([]);
  });
});
