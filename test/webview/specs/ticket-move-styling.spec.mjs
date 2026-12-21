import { expect, test } from '@playwright/test';

import { columnCardIds, openBoard, openCardDialog, startDrag, waitForSaved } from './helpers.mjs';

const card = (page, id) => page.locator(`[data-card-id="${id}"]`);
const themes = ['vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast-light'];

async function setTheme(page, theme) {
  await page.evaluate((name) => {
    document.body.classList.remove('vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast-light');
    document.body.classList.add(name);
  }, theme);
  await page.emulateMedia({ colorScheme: theme === 'vscode-dark' || theme === 'vscode-high-contrast' ? 'dark' : 'light' });
}

async function colorValue(page, value) {
  return page.evaluate((color) => {
    const sample = document.createElement('span');
    sample.style.color = color;
    document.body.append(sample);
    const resolved = getComputedStyle(sample).color;
    sample.remove();
    return resolved;
  }, value);
}

async function paint(page, id) {
  return card(page, id).evaluate(async (element) => {
    await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
    const style = getComputedStyle(element);
    return {
      color: style.color,
      background: style.backgroundColor,
      border: style.borderTopColor,
      cursor: style.cursor,
      opacity: style.opacity,
      shadow: style.boxShadow,
      transform: style.transform,
      outline: style.outlineColor,
      expanded: element.getAttribute('aria-expanded'),
    };
  });
}

async function contrast(page, id) {
  return card(page, id).evaluate((element) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = (value) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      return { r, g, b, a: a / 255 };
    };
    const blend = (top, bottom) => ({
      r: top.r * top.a + bottom.r * (1 - top.a),
      g: top.g * top.a + bottom.g * (1 - top.a),
      b: top.b * top.a + bottom.b * (1 - top.a),
      a: 1,
    });
    const backdrop = (node) => {
      const layers = [];
      for (let parent = node; parent; parent = parent.parentElement) {
        const color = rgba(getComputedStyle(parent).backgroundColor);
        if (color.a > 0) layers.unshift(color);
        if (color.a === 1) break;
      }
      return layers.reduce((under, over) => blend(over, under), { r: 255, g: 255, b: 255, a: 1 });
    };
    const luminance = ({ r, g, b }) => {
      const channel = (value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const selectors = ['h3', '.card-id', '.card-entity span:last-child', '.card-description', '.card-priority', '.card-assignee > span:last-child', '.person-avatar'];
    return Object.fromEntries(selectors.map((selector) => {
      const node = element.querySelector(selector);
      if (!node) return [selector, null];
      const background = backdrop(node);
      const foreground = blend(rgba(getComputedStyle(node).color), background);
      const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
      return [selector, (high + 0.05) / (low + 0.05)];
    }));
  });
}

async function expectReadable(page, id) {
  const ratios = await contrast(page, id);
  expect(Object.entries(ratios).filter(([, ratio]) => ratio !== null && ratio < 4.5)
    .map(([selector, ratio]) => `${id} ${selector}: ${ratio.toFixed(2)} < 4.5`)).toEqual([]);
}

async function expectNoDragFeedback(page) {
  await expect(page.locator('.kanban-card.is-dragging')).toHaveCount(0);
  await expect(page.locator('.kanban-column.is-drag-target')).toHaveCount(0);
  await expect(page.locator('.drop-indicator')).toHaveCount(0);
  await expect(page.locator('.empty-column.is-drop-target')).toHaveCount(0);
  await expect(page.locator('.kanban-card[aria-expanded="true"]')).toHaveCount(0);
}

async function dropWithoutDragEnd(page, column) {
  await page.evaluate((name) => {
    const list = document.querySelector(`.card-list[data-column="${name}"]`);
    const transfer = window.__harnessTransfer;
    if (!list || !transfer) throw new Error(`Cannot drop without dragend in ${name}.`);
    list.dispatchEvent(new DragEvent('drop', {
      bubbles: true, clientY: window.__harnessDragClientY, dataTransfer: transfer,
    }));
  }, column);
}

async function nativeDrag(page, id, column) {
  const source = await card(page, id).boundingBox();
  const target = await page.locator(`.card-list[data-column="${column}"]`).boundingBox();
  if (!source || !target) throw new Error(`Cannot drag ${id} into ${column}.`);
  await page.mouse.move(source.x + 35, source.y + 25);
  await page.mouse.down();
  await page.mouse.move(source.x + 45, source.y + 35, { steps: 4 });
  await page.mouse.move(target.x + target.width / 2, target.y + 180, { steps: 12 });
  await page.mouse.move(target.x + target.width / 2, target.y + 181);
  await expect(card(page, id)).toHaveClass(/is-dragging/);
  await expect(page.locator(`.kanban-column[data-column="${column}"]`)).toHaveClass(/is-drag-target/);
  await page.mouse.up();
}

test.describe('ticket move styling', () => {
  test('cleans up a native drop and leaves moved and unrelated tickets clickable with grab cursors', async ({ page }) => {
    await openBoard(page);
    await setTheme(page, 'vscode-dark');
    const unrelated = await paint(page, 'AO-002');

    await nativeDrag(page, 'AO-001', 'doing');
    await expect.poll(() => columnCardIds(page, 'doing')).toEqual(['AO-004', 'AO-001']);
    await expectNoDragFeedback(page);
    await waitForSaved(page);
    expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');
    await page.mouse.move(5, 5);
    await expect.poll(() => paint(page, 'AO-002')).toEqual(unrelated);
    await card(page, 'AO-002').hover();
    await expect(card(page, 'AO-002')).toHaveCSS('cursor', 'grab');
    await expect(card(page, 'AO-002')).toHaveCSS('opacity', '1');
    await card(page, 'AO-001').hover();
    await expect(card(page, 'AO-001')).toHaveCSS('cursor', 'grab');
    await expect(card(page, 'AO-001')).toHaveCSS('opacity', '1');
    await card(page, 'AO-002').click();
    await expect(page.locator('#cardDialogEyebrow')).toHaveText('AO-002');
    await page.keyboard.press('Escape');
    await card(page, 'AO-001').click();
    await expect(page.locator('#cardDialogEyebrow')).toHaveText('AO-001');
  });

  test('cleans up when a drop replaces the drag source and when Escape or focus loss cancels a drag', async ({ page }) => {
    await openBoard(page);
    await setTheme(page, 'vscode-dark');
    await startDrag(page, 'AO-001', 'doing');
    await expect(page.locator('.drop-indicator')).toHaveCount(1);
    await dropWithoutDragEnd(page, 'doing');
    await expect.poll(() => columnCardIds(page, 'doing')).toEqual(['AO-004', 'AO-001']);
    await expectNoDragFeedback(page);
    await waitForSaved(page);
    expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');

    await startDrag(page, 'AO-001', 'inbox', { position: 'start' });
    await setTheme(page, 'vscode-light');
    await expect(card(page, 'AO-001')).toHaveCSS('cursor', 'grabbing');
    await expect(card(page, 'AO-002')).toHaveCSS('cursor', 'grab');
    await page.keyboard.press('Escape');
    await expectNoDragFeedback(page);
    expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');
    expect(await columnCardIds(page, 'doing')).toEqual(['AO-004', 'AO-001']);
    await card(page, 'AO-002').click();
    await expect(page.locator('#cardDialogEyebrow')).toHaveText('AO-002');
    await page.keyboard.press('Escape');

    await startDrag(page, 'AO-001', 'next');
    await page.locator('.card-list[data-column="next"]').dispatchEvent('dragleave', { relatedTarget: null });
    await expect(page.locator('.drop-indicator')).toHaveCount(0);
    await expect(card(page, 'AO-001')).toHaveClass(/is-dragging/);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expectNoDragFeedback(page);
    expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');
  });

  test('editor and context-menu moves preserve hover, focus, and contrast through theme changes', async ({ page }) => {
    await openBoard(page);
    await setTheme(page, 'vscode-light');
    const unrelated = await paint(page, 'AO-002');
    await expectReadable(page, 'AO-001');
    await expectReadable(page, 'AO-002');
    await expectReadable(page, 'AO-004');

    await card(page, 'AO-001').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#cardDialog')).toBeVisible();
    await page.locator('#cardColumn').selectOption('doing');
    await page.locator('#submitCardButton').click();
    await expect.poll(() => columnCardIds(page, 'doing')).toEqual(['AO-004', 'AO-001']);
    await expect(card(page, 'AO-001')).toBeFocused();
    await waitForSaved(page);
    await expectNoDragFeedback(page);
    await page.mouse.move(5, 5);
    await expect.poll(() => paint(page, 'AO-002')).toEqual(unrelated);

    await card(page, 'AO-001').click({ button: 'right' });
    await expect(card(page, 'AO-001')).toHaveAttribute('aria-expanded', 'true');
    await page.locator('#moveCardTopActionButton').click();
    await expect.poll(() => columnCardIds(page, 'doing')).toEqual(['AO-001', 'AO-004']);
    await expect(card(page, 'AO-001')).toBeFocused();
    await waitForSaved(page);
    await expectNoDragFeedback(page);

    for (const theme of themes) {
      await setTheme(page, theme);
      const dark = theme === 'vscode-dark' || theme === 'vscode-high-contrast';
      const column = page.locator('.kanban-column[data-column="inbox"]');
      await expect.poll(() => column.evaluate((element) => {
        const value = getComputedStyle(element).backgroundColor;
        const channels = value.match(/[\d.]+/g).slice(0, 3).map(Number);
        return channels.reduce((sum, channel) => sum + channel, 0) / 3;
      })).toBeLessThan(dark ? 100 : 256);
      if (!dark) {
        await expect.poll(() => column.evaluate((element) => {
          const value = getComputedStyle(element).backgroundColor;
          return value.match(/[\d.]+/g).slice(0, 3).map(Number).reduce((sum, channel) => sum + channel, 0) / 3;
        })).toBeGreaterThan(200);
      }
      await page.mouse.move(5, 5);
      await card(page, 'AO-002').hover();
      await expect(card(page, 'AO-002')).toHaveCSS('cursor', 'grab');
      await expectReadable(page, 'AO-002');
      await expect(card(page, 'AO-002')).toHaveCSS('opacity', '1');
      const surface = await card(page, 'AO-002').evaluate((element) => getComputedStyle(element).getPropertyValue('--surface').trim());
      await expect.poll(async () => (await paint(page, 'AO-002')).background).not.toBe(await colorValue(page, surface));
      const line = await card(page, 'AO-002').evaluate((element) => getComputedStyle(element).getPropertyValue('--line').trim());
      await expect.poll(async () => (await paint(page, 'AO-002')).border).not.toBe(await colorValue(page, line));
      await card(page, 'AO-001').hover();
      await expect(card(page, 'AO-001')).toHaveCSS('cursor', 'grab');
      await expectReadable(page, 'AO-001');
      await expectReadable(page, 'AO-004');
      await expectNoDragFeedback(page);

      await page.keyboard.press('Tab');
      await card(page, 'AO-001').focus();
      await expect(card(page, 'AO-001')).toHaveCSS('outline-style', 'solid');
      await expect(card(page, 'AO-001')).toHaveCSS('outline-width', '3px');
      const focus = await card(page, 'AO-001').evaluate((element) => getComputedStyle(element).getPropertyValue('--focus').trim());
      const resolved = await colorValue(page, focus);
      await expect(card(page, 'AO-001')).toHaveCSS('outline-color', resolved);
      await expect(card(page, 'AO-001')).toHaveCSS('border-top-color', resolved);
    }
    await setTheme(page, 'vscode-dark');
    await expectReadable(page, 'AO-001');
    await expectReadable(page, 'AO-002');
  });

  test('keeps configured light and dark label and avatar colors readable on tickets and their menu', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const config = window.LedgerBoardModel.parseConfig(harness.configSource());
      config.entities.find((entry) => entry.id === 'northstar').color = '#ffffff';
      config.entities.find((entry) => entry.id === 'ledgerboard').color = '#000000';
      config.people.find((entry) => entry.id === 'maya-chen').color = '#ffffff';
      config.people.find((entry) => entry.id === 'alex-smith').color = '#000000';
      harness.externalWrite({ configSource: window.LedgerBoardModel.serializeConfig(harness.configSource(), config) });
    });
    await expect.poll(() => card(page, 'AO-001').evaluate((element) => element.style.getPropertyValue('--entity-color'))).toBe('#ffffff');

    for (const theme of ['vscode-light', 'vscode-dark']) {
      await setTheme(page, theme);
      await expectReadable(page, 'AO-001');
      await expectReadable(page, 'AO-002');
      await expectReadable(page, 'AO-004');
      await expect(card(page, 'AO-001').locator('.person-avatar')).toHaveCSS('color', 'rgb(0, 0, 0)');
      await expect(card(page, 'AO-004').locator('.person-avatar')).toHaveCSS('color', 'rgb(255, 255, 255)');
      await card(page, 'AO-001').click({ button: 'right' });
      await expect(page.locator('#cardActionMenuAvatar')).toHaveCSS('color', 'rgb(0, 0, 0)');
      await page.keyboard.press('Escape');
      await card(page, 'AO-004').click({ button: 'right' });
      await expect(page.locator('#cardActionMenuAvatar')).toHaveCSS('color', 'rgb(255, 255, 255)');
      await page.keyboard.press('Escape');
    }
  });

  test('clears empty-column drop feedback on cancellation without changing another ticket', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-004');
    await page.locator('#cardColumn').selectOption('next');
    await page.locator('#submitCardButton').click();
    await waitForSaved(page);
    const unrelated = await paint(page, 'AO-002');

    await startDrag(page, 'AO-001', 'doing');
    await expect(page.locator('.card-list[data-column="doing"] .empty-column')).toHaveClass(/is-drop-target/);
    await page.keyboard.press('Escape');
    await expectNoDragFeedback(page);
    expect(await columnCardIds(page, 'doing')).toEqual([]);
    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-002']);
    await expect.poll(() => paint(page, 'AO-002')).toEqual(unrelated);
    expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');
  });
});
