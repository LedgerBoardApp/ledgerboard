import { test, expect } from '@playwright/test';

import { HOME_VIEW, VIEWPORT, clickWorld, dragHandle, dragWorld, setView } from './studio-canvas-fixture.mjs';
import { inspectorTab } from './studio-panels-fixture.mjs';
import { announcer, checkoutSource, editor, openStudio, openSeeded, parse, saveStatus, treeSource } from './studio-persistence-helpers.mjs';

/**
 * End-to-end canvas flows on real diagram files: the document is opened from (or created in) the
 * diagrams folder, every edit autosaves, and the saved `.ledgerdraw` text is what the assertions read.
 */

test.use({ viewport: VIEWPORT });

const ROUTE = 'route.ledgerdraw';

/** The checkout diagram with a shape standing between its two connected boxes. */
function obstacleSource() {
  return checkoutSource((document) => {
    const page = document.pages.p1;
    page.objects.blocker = { kind: 'rect', box: [180, 0, 40, 60], text: 'Obstacle' };
    page.order.push('blocker');
    return document;
  });
}

/** Points the canvas fixture helpers at the Studio's own store. */
async function useStudioStore(page) {
  await page.evaluate(() => {
    window.__studio = window.LedgerBoardStudio.store;
  });
  await page.waitForFunction(() => Boolean(window.__studio?.canvas));
}

function storeState(page, pick, arg = null) {
  return page.evaluate(({ source, value }) => {
    const fn = new Function(`return (${source});`)();
    return JSON.parse(JSON.stringify(fn(window.LedgerBoardStudio.store.getState(), value) ?? null));
  }, { source: pick.toString(), value: arg });
}

async function savedPage(page, path) {
  await expect.poll(() => saveStatus(page)).toBe('saved');
  return parse(await treeSource(page, path)).pages.p1;
}

/** Presses Tab until `target` has focus, as a keyboard user moving through the Studio would. */
async function tabTo(page, target, limit = 60) {
  for (let count = 0; count < limit; count += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

function outlineNames(page) {
  return page.locator('#studioInspector [role="option"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
}

test.describe('Studio canvas flows on diagram files', () => {
  test('pinned bends steer a right-angled line and an obstacle leaves a solid path and saves', async ({ page }) => {
    await openStudio(page);
    const entry = await openSeeded(page, ROUTE, obstacleSource());
    await useStudioStore(page);
    await setView(page, HOME_VIEW);
    const edge = page.locator('#studioScene [data-object-id="e"]');
    await expect(edge).toBeVisible();

    await page.evaluate(() => window.LedgerBoardStudio.store.setSelection(['e']));
    await inspectorTab(page, 'Format');
    await page.locator('#studioInspector [data-control="routing:elbow"]').click();
    await expect.poll(async () => (await savedPage(page, ROUTE)).objects.e.style?.routing).toBe('elbow');
    await expect(edge).not.toHaveAttribute('data-route-fallback');

    // A bend below the obstacle is clear of it: the route passes through the pin and still avoids it.
    await expect(page.getByTestId('studio-bend-insert-0')).toBeVisible();
    await dragHandle(page, 'studio-bend-insert-0', [200, 100]);
    await expect.poll(async () => (await savedPage(page, ROUTE)).objects.e.bends).toEqual([[200, 100]]);
    await expect(edge).not.toHaveAttribute('data-route-fallback');
    await expect(page.getByTestId('studio-bend-0')).toBeVisible();

    // Moving the bend into the obstacle leaves no clear route, so the line follows its pins without a warning mark.
    await dragHandle(page, 'studio-bend-0', [200, 20]);
    await expect(edge).not.toHaveAttribute('data-route-fallback');
    await expect(edge.locator('path:not(.diagram-hit), polyline:not(.diagram-hit)')).not.toHaveAttribute('stroke-dasharray');
    await expect(edge.locator('title')).toHaveCount(0);
    await expect(announcer(page)).toContainText('This line may cross a shape.');
    await expect.poll(async () => (await savedPage(page, ROUTE)).objects.e.bends).toEqual([[200, 20]]);
    await inspectorTab(page, 'Outline');
    await expect(page.locator('#studioInspector [data-control="outline:e"]')).toHaveAttribute('aria-label', /this line may cross a shape$/);

    // Reopening the saved file restores the same solid pinned route without a new announcement.
    await page.evaluate(() => window.LedgerBoardStudio.ui.announce(''));
    expect(await editor(page, 'closeDiagram')).toBeTruthy();
    const reopened = await editor(page, 'openEntry', entry);
    expect(reopened).toMatchObject({ ok: true });
    await expect(edge).not.toHaveAttribute('data-route-fallback');
    await expect(edge.locator('path:not(.diagram-hit), polyline:not(.diagram-hit)')).not.toHaveAttribute('stroke-dasharray');
    expect(await storeState(page, (state) => state.page.objects.e.bends)).toEqual([[200, 20]]);
    await expect(announcer(page)).not.toContainText('This line may cross a shape.');
  });

  test('builds, connects, reconnects, labels and nudges a flow with the keyboard alone', async ({ page }) => {
    await openStudio(page);
    const create = page.locator('[data-testid="home-new"]');
    await expect(create).toBeVisible();
    await create.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'New diagram', exact: true });
    await expect(dialog.getByRole('button', { name: 'Empty page', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    const title = page.locator('[data-testid="topbar-title-input"]');
    await expect(title).toBeFocused();
    await page.keyboard.type('Dispatch');
    await page.keyboard.press('Enter');
    await expect(title).toBeHidden();
    await useStudioStore(page);
    const path = await page.evaluate(() => window.LedgerBoardStudio.store.getState().file.path);
    expect(path).toBe('Dispatch.ledgerdraw');

    // Shapes: "/" searches for one; Alt+Shift+→ adds the next shape, connected, and opens its text.
    await tabTo(page, page.locator('#studioCanvas'));
    await page.keyboard.press('/');
    await expect(page.locator('#studioQuickCreateInput')).toBeFocused();
    await page.keyboard.type('Rectangle');
    await page.keyboard.press('Enter');
    const text = page.locator('#studioTextInput');
    await expect(text).toBeFocused();
    await page.keyboard.type('Start');
    await page.keyboard.press('Enter');
    await expect(page.locator('#studioCanvas')).toBeFocused();
    for (const label of ['Check stock', 'Ship']) {
      await page.keyboard.press('Alt+Shift+ArrowRight');
      await expect(text).toBeFocused();
      await page.keyboard.type(label);
      await page.keyboard.press('Enter');
      await expect(page.locator('#studioCanvas')).toBeFocused();
    }
    await inspectorTab(page, 'Outline');
    await expect.poll(() => outlineNames(page)).toEqual([
      'Rectangle Start, connected to Check stock',
      'Rectangle Check stock, connected from Start; to Ship',
      'Rectangle Ship, connected from Check stock',
      'Arrow, from Start to Check stock',
      'Arrow, from Check stock to Ship',
    ]);
    const ids = await storeState(page, (state) => {
      const objects = state.page.objects;
      const named = (text) => Object.keys(objects).find((id) => objects[id].text === text);
      const arrow = (from, to) => Object.keys(objects).find((id) => objects[id].from?.[0] === from && objects[id].to?.[0] === to);
      const start = named('Start');
      const stock = named('Check stock');
      const ship = named('Ship');
      return { start, stock, ship, second: arrow(stock, ship) };
    });

    // Reconnect the second arrow so it leaves Start, through the canvas context menu.
    await page.locator('#studioCanvas').focus();
    await page.keyboard.press('[');
    await page.keyboard.press('[');
    await expect.poll(() => storeState(page, (state) => state.selection)).toEqual([ids.start]);
    await page.evaluate((id) => window.LedgerBoardStudio.store.setSelection([id]), ids.second);
    await page.keyboard.press('Shift+F10');
    const menu = page.locator('.studio-menu').last();
    await expect(menu).toBeVisible();
    await menu.getByRole('menuitem', { name: /^Start from/ }).focus();
    await page.keyboard.press('ArrowRight');
    const submenu = page.locator('.studio-menu').last();
    await expect(submenu.getByRole('menuitemcheckbox', { name: 'Check stock' })).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Home');
    await expect(submenu.getByRole('menuitemcheckbox', { name: 'Start' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => storeState(page, (state) => state.page.objects[state.selection[0]].from[0])).toBe(ids.start);
    await expect(announcer(page)).toContainText('Starts at Start.');

    // Label the reconnected arrow from the canvas: Enter edits it in place, Escape commits one step.
    await expect(page.locator('#studioCanvas')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(text).toBeFocused();
    await page.keyboard.type('express');
    await page.keyboard.press('Enter');
    await expect.poll(() => outlineNames(page)).toContain('Rectangle Start, connected to Check stock; to Ship (express)');

    // A second arrow from Start through the Format tab's "Connect to…".
    await page.evaluate((id) => window.LedgerBoardStudio.store.setSelection([id]), ids.stock);
    await inspectorTab(page, 'Format');
    const connect = page.locator('#studioInspector [data-control="connect:menu"]');
    await connect.focus();
    await page.keyboard.press('Enter');
    const targets = page.locator('.studio-menu').last();
    await expect(targets).toBeVisible();
    await page.keyboard.press('End');
    await expect(targets.locator('[role^="menuitem"]:focus')).toContainText('Ship');
    await page.keyboard.press('Enter');
    await expect(announcer(page)).toContainText('Connected to Ship.');

    // Nudge Start ten pixels from the canvas, then undo and redo that single step.
    await page.evaluate((id) => window.LedgerBoardStudio.store.setSelection([id]), ids.start);
    const x = page.locator('#studioInspector [data-control="geometry:x"]');
    const before = Number(await x.inputValue());
    await page.locator('#studioCanvas').focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(x).toHaveValue(String(before + 10));
    await page.keyboard.press('Control+z');
    await expect(x).toHaveValue(String(before));
    await page.keyboard.press('Control+Shift+z');
    await expect(x).toHaveValue(String(before + 10));

    await expect.poll(async () => {
      const saved = await savedPage(page, path);
      const objects = Object.values(saved.objects);
      return {
        texts: objects.filter((object) => !object.from).map((object) => object.text).sort(),
        express: objects.filter((object) => object.text === 'express').map((object) => [object.from[0], object.to[0]]),
        fromStock: objects.filter((object) => object.from?.[0] === ids.stock).map((object) => object.to[0]).sort(),
        startX: saved.objects[ids.start].box[0],
      };
    }).toEqual({
      texts: ['Check stock', 'Ship', 'Start'],
      express: [[ids.start, ids.ship]],
      fromStock: [ids.ship],
      startX: before + 10,
    });
  });

  test('pointer gestures on a file draw, move, resize, connect and ink, and one undo reverses one gesture', async ({ page }) => {
    await openStudio(page);
    await openSeeded(page, 'pointer.ledgerdraw', checkoutSource((document) => {
      document.pages.p1.objects = {};
      document.pages.p1.order = [];
      return document;
    }));
    await useStudioStore(page);
    await setView(page, HOME_VIEW);
    const canvas = page.locator('#studioCanvas');
    const order = () => storeState(page, (state) => state.page.order);
    const box = (id) => storeState(page, (state, key) => state.page.objects[key]?.box ?? null, id);

    await canvas.focus();
    await page.keyboard.press('r');
    await dragWorld(page, [0, 0], [120, 60]);
    await page.keyboard.press('Escape');
    await page.keyboard.press('o');
    await dragWorld(page, [300, 0], [400, 80]);
    await page.keyboard.press('Escape');
    const [rect, ellipse] = await order();
    expect(await box(rect)).toEqual([0, 0, 120, 60]);
    expect(await storeState(page, (state) => Object.values(state.page.objects).map((object) => object.kind))).toEqual(['rect', 'ellipse']);

    await dragWorld(page, [60, 30], [100, 130]);
    await expect.poll(() => box(rect)).toEqual([40, 100, 120, 60]);
    await page.keyboard.press('Control+z');
    await expect.poll(() => box(rect)).toEqual([0, 0, 120, 60]);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => box(rect)).toEqual([40, 100, 120, 60]);

    await clickWorld(page, [100, 130]);
    await expect.poll(() => storeState(page, (state) => state.selection)).toEqual([rect]);
    await dragHandle(page, 'studio-handle-se', [200, 180]);
    await expect.poll(() => box(rect)).toEqual([40, 100, 160, 80]);

    await page.keyboard.press('a');
    await dragWorld(page, [120, 140], [350, 40]);
    await expect.poll(async () => (await order()).length).toBe(3);
    const arrow = (await order()).find((id) => id !== rect && id !== ellipse);
    expect(await storeState(page, (state) => state.page.objects)).toMatchObject({ [arrow]: { kind: 'arrow' } });
    expect(await storeState(page, (state) => {
      const object = Object.values(state.page.objects).find((item) => item.kind === 'arrow');
      return [object.from[0], object.to[0]];
    })).toEqual([rect, ellipse]);

    await page.keyboard.press('Escape');
    await page.keyboard.press('p');
    await dragWorld(page, [0, 260], [80, 300]);
    await expect.poll(async () => (await order()).length).toBe(4);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await order()).length).toBe(3);
    await expect.poll(async () => Object.values((await savedPage(page, 'pointer.ledgerdraw')).objects).length).toBe(3);
  });
});
