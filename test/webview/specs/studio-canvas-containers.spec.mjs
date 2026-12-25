import { expect, test } from '@playwright/test';

import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { HOME_VIEW, VIEWPORT, clickWorld, dragHandle, dragWorld, focusCanvas, openCanvas, selection, studioObject, toClient } from './studio-canvas-fixture.mjs';
import { containerDiagram, inspectorTab, showArrange } from './studio-panels-fixture.mjs';
import { chooseFromMenu, exports, openSeeded, openStudio as openHost } from './studio-persistence-helpers.mjs';

test.use({ viewport: VIEWPORT });

const members = async (page, id = 'outer') => (await studioObject(page, id)).members;
const frame = async (page, id = 'frame') => (await studioObject(page, id)).box;
const fit = async (page, id = 'outer') => (await studioObject(page, id)).extensions['app.ledgerboard.container'].fit;

async function dragLibrary(page, ref, name, at) {
  await page.locator('#studioLibrarySearch').fill(name);
  const item = page.locator(`.studio-lib-item[data-ref="${ref}"]:visible`).first();
  await expect(item).toBeVisible();
  await expect(page.locator('#studioAnnouncer')).toContainText(/\d+ shapes? found/);
  const target = await toClient(page, ...at);
  await item.hover();
  await page.mouse.down();
  await page.mouse.move(target.x - 40, target.y - 40, { steps: 4 });
  await page.mouse.move(target.x, target.y, { steps: 4 });
  await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-dropping', 'shape');
  await page.mouse.up();
}

test.describe('Studio canvas containers', () => {
  test('dropping library shapes and frames inside a container joins and nests them', async ({ page }) => {
    const errors = await openCanvas(page, { doc: containerDiagram(), view: HOME_VIEW });
    await dragLibrary(page, 'rect', 'Rectangle', [320, 240]);
    await expect.poll(async () => (await members(page)).length).toBe(4);
    const [shape] = await selection(page);
    expect((await members(page)).includes(shape)).toBe(true);
    expect((await studioObject(page, shape)).kind).toBe('rect');
    await expect(page.locator('#studioAnnouncer')).toContainText('Joined container Zone.');

    await dragLibrary(page, 'basic.frame', 'Frame', [160, 120]);
    await expect.poll(async () => (await members(page)).length).toBe(5);
    const [nested] = await selection(page);
    expect((await studioObject(page, nested)).kind).toBe('group');
    const frameId = (await studioObject(page, nested)).extensions['app.ledgerboard.container'].frame;
    expect(await members(page, nested)).toEqual([frameId]);
    expect((await members(page)).includes(nested)).toBe(true);
    expect((await members(page)).includes('a')).toBe(true);
    expect((await members(page)).includes('b')).toBe(true);
    expect(errors).toEqual([]);
  });

  test('dragging in and out announces membership and is one undo step', async ({ page }) => {
    const errors = await openCanvas(page, { doc: containerDiagram(), view: HOME_VIEW });
    await clickWorld(page, [10, 10]);
    expect(await selection(page)).toEqual(['outer']);
    await clickWorld(page, [70, 100]);
    expect(await selection(page)).toEqual(['a']);

    await dragWorld(page, [620, 130], [100, 120]);
    await expect.poll(() => members(page)).toEqual(['frame', 'a', 'b', 'c']);
    await expect(page.locator('#studioAnnouncer')).toHaveText('Joined container Zone.');
    await expect.poll(() => frame(page)).toEqual([26, 24, 298, 220]);

    await dragWorld(page, [100, 120], [820, 130]);
    await expect.poll(() => members(page)).toEqual(['frame', 'a', 'b']);
    await expect(page.locator('#studioAnnouncer')).toHaveText('Removed from container Zone.');
    await page.keyboard.press('Control+z');
    await expect.poll(() => members(page)).toEqual(['frame', 'a', 'b', 'c']);
    await expect.poll(async () => (await studioObject(page, 'c')).box).toEqual([80, 100, 80, 60]);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => members(page)).toEqual(['frame', 'a', 'b']);
    expect(errors).toEqual([]);
  });

  test('keyboard move, remove and wrap expose named containers and preserve the frame on ungroup', async ({ page }) => {
    await openCanvas(page, { doc: containerDiagram(), view: HOME_VIEW });
    await focusCanvas(page);
    await page.evaluate(() => window.__studio.setSelection(['c']));
    await page.keyboard.press('Control+Alt+m');
    const picker = page.getByRole('menu', { name: 'Move into container' });
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('menuitem', { name: 'Zone' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => members(page)).toEqual(['frame', 'a', 'b', 'c']);
    await expect(page.locator('#studioAnnouncer')).toHaveText('Moved into container Zone.');
    await page.keyboard.press('Control+Alt+u');
    await expect.poll(() => members(page)).toEqual(['frame', 'a', 'b']);
    await expect(page.locator('#studioAnnouncer')).toHaveText('Removed from container.');

    await page.evaluate(() => window.__studio.setSelection(['a', 'b']));
    await page.keyboard.press('Control+Alt+g');
    await expect.poll(async () => (await selection(page)).length).toBe(1);
    const [id] = await selection(page);
    const group = await studioObject(page, id);
    expect(group.kind).toBe('group');
    const frameId = group.extensions['app.ledgerboard.container'].frame;
    await expect.poll(() => frame(page, frameId)).toEqual([26, 24, 298, 220]);
    await page.keyboard.press('Control+Shift+g');
    await expect.poll(async () => (await studioObject(page, frameId)).kind).toBe('shape');
    expect(await studioObject(page, id)).toBeNull();
  });

  test('fixed and auto-fit are keyboard-accessible and manual frame resize never scales members', async ({ page }) => {
    await openCanvas(page, { doc: containerDiagram(), view: HOME_VIEW, selection: ['outer'] });
    await inspectorTab(page, 'Format');
    await showArrange(page);
    const toggle = page.locator('[data-control="arrange:fit-container"]');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await page.evaluate(() => window.__studio.setSelection(['a']));
    await focusCanvas(page);
    await page.keyboard.press('Shift+ArrowRight');
    await expect.poll(async () => (await studioObject(page, 'a')).box).toEqual([60, 80, 80, 60]);
    expect(await frame(page)).toEqual([0, 0, 400, 300]);
    await page.evaluate(() => window.__studio.setSelection(['outer']));
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => frame(page)).toEqual([36, 24, 288, 220]);
    await focusCanvas(page);
    await dragHandle(page, 'studio-handle-se', [500, 400], { modifiers: ['Control'] });
    await expect.poll(() => fit(page)).toBe(false);
    expect(await studioObject(page, 'a')).toMatchObject({ box: [60, 80, 80, 60] });
    expect((await frame(page))[2]).toBeGreaterThan(400);
  });

  test('the Outline nests containers and its member rows stay individually selectable', async ({ page }) => {
    await openCanvas(page, { doc: containerDiagram(), view: HOME_VIEW });
    await inspectorTab(page, 'Outline');
    const outer = page.locator('[data-control="outline:outer"]');
    const member = page.locator('[data-control="outline:a"]');
    await expect(outer).toBeVisible();
    await expect(member).toBeVisible();
    await expect(outer).toHaveAttribute('aria-label', 'Container Zone');
    expect(await outer.evaluate((node) => node.style.paddingLeft)).toBe('8px');
    expect(await member.evaluate((node) => node.style.paddingLeft)).toBe('24px');
    await member.click();
    await expect.poll(() => selection(page)).toEqual(['a']);
    await focusCanvas(page);
    await page.keyboard.press('Escape');
    await expect.poll(() => selection(page)).toEqual(['outer']);
    await page.keyboard.press('Enter');
    await expect(page.locator('#studioTextInput')).toBeFocused();
    await expect(page.locator('#studioTextInput')).toHaveValue('Zone');
    await page.keyboard.press('Escape');
  });

  test('SVG, PNG, print and Mermaid export a drawing with a container', async ({ page }) => {
    await openHost(page);
    await openSeeded(page, 'Containers.ledgerdraw', writeDiagram(containerDiagram()));
    await chooseFromMenu(page, 'topbar-share', 'SVG');
    await expect.poll(async () => (await exports(page)).length).toBe(1);
    const svg = (await exports(page))[0];
    expect(svg.source.indexOf('data-object-id="frame"')).toBeLessThan(svg.source.indexOf('data-object-id="a"'));

    await chooseFromMenu(page, 'topbar-share', 'Mermaid text');
    const mermaid = page.getByRole('dialog', { name: 'Export Mermaid' });
    await expect(mermaid.getByText('Group outer is omitted')).toBeVisible();
    await mermaid.getByRole('button', { name: 'Export with losses' }).click();
    await expect.poll(async () => (await exports(page)).length).toBe(2);
    expect((await exports(page))[1].source).toContain('a --> b');

    await chooseFromMenu(page, 'topbar-share', 'PNG image');
    const png = page.getByRole('dialog', { name: 'Export PNG' });
    await png.getByRole('button', { name: 'Export PNG' }).click();
    await expect.poll(async () => (await exports(page)).length).toBe(3);
    const image = (await exports(page))[2];
    expect(image.format).toBe('png');
    expect(Buffer.from(image.source, 'base64').subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('#studioPrint')).toBeVisible();
    const order = await page.locator('#studioPrint [data-object-id]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-object-id')));
    expect(order.indexOf('frame')).toBeLessThan(order.indexOf('a'));
  });
});
