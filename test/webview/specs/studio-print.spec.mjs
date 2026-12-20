import { expect, test } from '@playwright/test';

import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { gridDiagram } from './studio-canvas-fixture.mjs';
import { menuItem, openDiagrams, openFromTree } from './studio-chrome-fixture.mjs';
import { simpleDiagram } from './studio-panels-fixture.mjs';

const viewport = { width: 1440, height: 900 };

async function openDrawing(page, document, name) {
  const errors = await openDiagrams(page, { viewport, seed: [{ path: `${name}.ledgerdraw`, source: writeDiagram(document) }] });
  await openFromTree(page, name);
  return errors;
}

function multiPage() {
  const document = simpleDiagram();
  document.id = 'multi-print';
  document.title = 'Multi print';
  document.pages.p2 = { name: 'Second', objects: { only: { kind: 'rect', text: 'Second only', box: [0, 0, 80, 40] } }, order: ['only'] };
  document.pageOrder.push('p2');
  return document;
}

test.describe('Studio printing', () => {
  test('browser print hides chrome and renders every object of a large page in the light theme', async ({ page }) => {
    const document = gridDiagram(1666);
    document.id = 'large-print';
    document.title = 'Large print';
    expect(Object.keys(document.pages.p1.objects)).toHaveLength(1999);
    const errors = await openDrawing(page, document, 'Large print');
    await page.evaluate(() => window.LedgerBoardStudio.store.canvas.view.set({ x: -60, y: -120, zoom: 1 }));
    await expect.poll(() => page.locator('#studioScene > [data-object-id]').count()).toBeLessThan(1999);
    await page.evaluate(() => window.LedgerBoardStudio.store.setSettings({ theme: 'dark' }));

    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('#studioPrint')).toBeVisible();
    await expect(page.locator('#studioPrint [data-object-id]')).toHaveCount(1999);
    await expect(page.locator('#studioPrint .studio-print-page')).toHaveCount(1);
    await expect(page.locator('#studioPrint svg > rect').first()).toHaveAttribute('fill', '#ffffff');
    for (const selector of ['.topbar', '#studioTopbar', '#studioSidebar', '#studioDock', '#studioInspector', '#studioPages', '#studioCanvasHost']) {
      await expect(page.locator(selector)).toBeHidden();
    }
    const pdf = await page.pdf({ format: 'A4', printBackground: true });
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
    expect(errors).toEqual([]);

    await page.emulateMedia({ media: 'screen' });
    await expect(page.locator('#studioPrint')).toBeHidden();
  });

  test('native print defaults to the current page and the menu can print all pages separately', async ({ page }) => {
    const errors = await openDrawing(page, multiPage(), 'Multi print');
    await page.locator('#studioPages').getByRole('tab', { name: 'Second' }).click();
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('#studioPrint .studio-print-page')).toHaveCount(1);
    await expect(page.locator('#studioPrint .studio-print-page')).toHaveAttribute('data-page-id', 'p2');
    await expect(page.locator('#studioPrint [data-object-id="only"]')).toHaveCount(1);
    await expect(page.locator('#studioPrint [data-object-id="a"]')).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await page.emulateMedia({ media: 'screen' });

    await page.evaluate(() => {
      window.__printCalls = 0;
      window.print = () => { window.__printCalls += 1; };
    });
    await page.getByTestId('topbar-share').click();
    await menuItem(page, 'Print — this page').click();
    await expect.poll(() => page.evaluate(() => window.__printCalls)).toBe(1);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('#studioPrint .studio-print-page')).toHaveCount(1);
    await page.emulateMedia({ media: 'screen' });
    await page.getByTestId('topbar-share').click();
    await menuItem(page, 'Print — all pages').click();
    await expect.poll(() => page.evaluate(() => window.__printCalls)).toBe(2);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('#studioPrint .studio-print-page')).toHaveCount(2);
    await expect(page.locator('#studioPrint .studio-print-page').nth(0)).toHaveAttribute('data-page-id', 'p1');
    await expect(page.locator('#studioPrint .studio-print-page').nth(1)).toHaveAttribute('data-page-id', 'p2');
    await expect(page.locator('#studioPrint [data-object-id="a"]')).toHaveCount(1);
    await expect(page.locator('#studioPrint [data-object-id="only"]')).toHaveCount(1);
    const pdf = await page.pdf({ format: 'A4', printBackground: true });
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(2);
    expect(errors).toEqual([]);
  });
});
