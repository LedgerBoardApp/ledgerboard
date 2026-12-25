import { expect, test } from '@playwright/test';

import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { HOME_VIEW, VIEWPORT, canUndo, diagramOf, focusCanvas, openCanvas, selection, studioObject } from './studio-canvas-fixture.mjs';
import { inspectorTab, showArrange } from './studio-panels-fixture.mjs';
import { chooseFromMenu, openSeeded, openStudio } from './studio-persistence-helpers.mjs';

test.use({ viewport: VIEWPORT });

const node = box => ({ kind: 'rect', box });
const edge = (extra = {}) => ({ kind: 'arrow', from: [0, 0], to: [200, 0], ...extra });
const status = page => page.getByTestId('studio-canvas-status');
const announcer = page => page.locator('#studioAnnouncer');

test('Tidy up runs from the keyboard, reports the result, and is a single undo step with a no-op second run', async ({ page }) => {
  const document = diagramOf({
    a: node([0, 0, 80, 40]),
    b: node([110, 2, 80, 40]),
    c: node([260, 4, 80, 40]),
  });
  const errors = await openCanvas(page, { doc: document, view: HOME_VIEW, selection: ['a', 'b', 'c'] });
  await page.evaluate(() => window.__studio.setSettings({ snap: false }));
  await focusCanvas(page);
  await page.keyboard.press('Control+Alt+t');
  await expect(status(page)).toHaveText('Tidied up 3 objects.');
  await expect(announcer(page)).toHaveText('Tidied up 3 objects.');
  expect((await studioObject(page, 'a')).box).toEqual([0, 2, 80, 40]);
  expect((await studioObject(page, 'b')).box).toEqual([130, 2, 80, 40]);
  expect((await studioObject(page, 'c')).box).toEqual([260, 2, 80, 40]);
  expect(await selection(page)).toEqual(['a', 'b', 'c']);
  expect(await canUndo(page)).toBe(true);
  await page.keyboard.press('Control+Alt+t');
  await expect(status(page)).toHaveText('Nothing to tidy');
  await expect(announcer(page)).toHaveText('Nothing to tidy');
  await page.keyboard.press('Control+z');
  await expect.poll(() => canUndo(page)).toBe(false);
  expect((await studioObject(page, 'a')).box).toEqual([0, 0, 80, 40]);
  expect((await studioObject(page, 'b')).box).toEqual([110, 2, 80, 40]);
  expect((await studioObject(page, 'c')).box).toEqual([260, 4, 80, 40]);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(() => canUndo(page)).toBe(true);
  expect((await studioObject(page, 'b')).box).toEqual([130, 2, 80, 40]);
  expect(errors).toEqual([]);
});

test('Clean up connectors is keyboard and context accessible, preserves endpoints and undoes once', async ({ page }) => {
  const document = diagramOf({ a: edge(), z: edge() });
  await openCanvas(page, { doc: document, view: HOME_VIEW, selection: ['z', 'a'] });
  await focusCanvas(page);
  await page.keyboard.press('Control+Alt+e');
  await expect(status(page)).toHaveText('Cleaned up 2 connectors.');
  await expect(announcer(page)).toHaveText('Cleaned up 2 connectors.');
  expect((await studioObject(page, 'a')).bends).toEqual([[20, -6], [180, -6]]);
  expect((await studioObject(page, 'z')).bends).toEqual([[20, 6], [180, 6]]);
  expect((await studioObject(page, 'a')).from).toEqual([0, 0]);
  expect((await studioObject(page, 'z')).to).toEqual([200, 0]);
  expect(await canUndo(page)).toBe(true);
  await page.keyboard.press('Control+Alt+e');
  await expect(status(page)).toHaveText('Nothing to tidy');
  await page.keyboard.press('Control+z');
  await expect.poll(() => canUndo(page)).toBe(false);
  expect((await studioObject(page, 'a')).bends).toBeUndefined();
  expect((await studioObject(page, 'z')).bends).toBeUndefined();

  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Selection actions' });
  const clean = menu.getByRole('menuitem', { name: 'Clean up connectors' });
  await expect(clean).toBeEnabled();
  await clean.focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Cleaned up 2 connectors.');
  await expect(page.locator('#studioCanvas')).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect.poll(() => canUndo(page)).toBe(false);
});

test('Arrange exposes both commands and the default-off facing checkbox; More actions exposes the same commands', async ({ page }) => {
  const document = diagramOf({ a: node([1, 1, 80, 40]), b: node([201, 101, 80, 40]), e: {
    kind: 'arrow', from: ['a', 'north'], to: ['b', 'north'],
  } });
  await openCanvas(page, { doc: document, view: HOME_VIEW, selection: ['e'] });
  await inspectorTab(page, 'Format');
  await showArrange(page);
  const tidy = page.getByRole('button', { name: 'Tidy up', exact: true });
  const clean = page.getByRole('button', { name: 'Clean up connectors', exact: true });
  const facing = page.getByRole('checkbox', { name: 'Use facing ports' });
  await expect(tidy).toBeVisible();
  await expect(clean).toBeVisible();
  await expect(facing).not.toBeChecked();
  await facing.focus();
  await page.keyboard.press('Space');
  await expect(facing).toBeChecked();
  await clean.focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Cleaned up 1 connector.');
  expect((await studioObject(page, 'e')).from).toEqual(['a', 'auto']);
  expect((await studioObject(page, 'e')).to).toEqual(['b', 'auto']);
  await page.keyboard.press('Control+z');
  await expect.poll(() => canUndo(page)).toBe(false);
  await tidy.focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Nothing to tidy');
  expect(await canUndo(page)).toBe(false);

  await openStudio(page);
  await page.getByRole('tab', { name: 'Diagrams', exact: true }).click();
  await openSeeded(page, 'Tidy.ledgerdraw', writeDiagram(document));
  await chooseFromMenu(page, 'topbar-more', 'Tidy up');
  await expect(page.locator('#studioAnnouncer')).toHaveText('Tidied up 2 objects.');
  await page.getByTestId('topbar-more').click();
  await page.getByRole('menuitemcheckbox', { name: 'Use facing ports' }).click();
  await expect.poll(() => page.evaluate(() => window.LedgerBoardStudio.store.getState().settings.facingPorts)).toBe(false);
  await chooseFromMenu(page, 'topbar-more', 'Clean up connectors');
  await expect(page.locator('#studioAnnouncer')).toHaveText('Nothing to tidy');
});
