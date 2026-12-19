import { test, expect } from '@playwright/test';

import { currentTool, focusCanvas, openCanvas, studioState } from './studio-canvas-fixture.mjs';

test.use({ viewport: { width: 1280, height: 800 } });

const WIDTHS = [480, 620, 800, 900, 1000, 1280];
const TOOL_IDS = ['select', 'hand', 'rect', 'rounded', 'ellipse', 'diamond', 'arrow', 'line', 'text', 'pen', 'eraser'];

async function setPanels(page, { sidebar, inspector }) {
  const view = page.locator('#diagramsView');
  for (const [name, open, toggle] of [['sidebar', sidebar, '#studioSidebarToggle'], ['inspector', inspector, '#studioInspectorToggle']]) {
    if (((await view.getAttribute(`data-${name}`)) === 'expanded') !== open) await page.locator(toggle).click();
    await expect(view).toHaveAttribute(`data-${name}`, open ? 'expanded' : 'collapsed');
  }
}

/** Every shown dock button that lies outside the stage or under something else, plus the tools no control reaches. */
function dockProblems(page) {
  return page.evaluate((tools) => {
    const stage = document.getElementById('studioStage').getBoundingClientRect();
    const problems = [];
    const buttons = [...document.querySelectorAll('#studioDock .studio-dock-button')];
    const shown = buttons.filter((button) => button.getClientRects().length > 0);
    for (const button of shown) {
      const box = button.getBoundingClientRect();
      if (box.left < stage.left - 0.5 || box.right > stage.right + 0.5 || box.top < stage.top || box.bottom > stage.bottom) {
        problems.push(`${button.id} lies outside the stage`);
      }
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!button.contains(hit)) problems.push(`${button.id} is covered by ${hit?.id || hit?.className || hit?.tagName}`);
    }
    const more = shown.some((button) => button.id === 'studioDockMore');
    for (const tool of tools) {
      if (!shown.some((button) => button.id === `studioTool-${tool}`) && !more) problems.push(`${tool} cannot be reached`);
    }
    return problems;
  }, TOOL_IDS);
}

test.describe('Studio canvas: tool dock layout', () => {
  test('every dock control is inside the stage and clickable at every width and panel combination', async ({ page }) => {
    const errors = await openCanvas(page);
    const view = page.locator('#diagramsView');
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      const narrow = width <= 720;
      await expect(view).toHaveAttribute('data-narrow', String(narrow));
      const combinations = narrow
        ? [{ sidebar: false, inspector: false }]
        : [true, false].flatMap((sidebar) => [true, false].map((inspector) => ({ sidebar, inspector })));
      for (const panels of combinations) {
        await setPanels(page, panels);
        await expect.poll(() => dockProblems(page), { message: `${width} px, ${JSON.stringify(panels)}` }).toEqual([]);
      }
    }
    expect(errors).toEqual([]);
  });

  test('a narrow dock moves its last tools to a keyboard-operable "More tools" menu with their shortcuts', async ({ page }) => {
    const errors = await openCanvas(page);
    await page.setViewportSize({ width: 480, height: 800 });
    const more = page.locator('#studioDockMore');
    await expect(more).toBeVisible();
    await expect(page.locator('#studioTool-select')).toBeVisible();
    await expect(page.locator('#studioTool-eraser')).toBeHidden();

    await page.locator('#studioTool-select').focus();
    await page.keyboard.press('End');
    await expect(more).toBeFocused();
    await page.keyboard.press('Enter');
    const menu = page.locator('.studio-menu[aria-label="More tools"]');
    await expect(menu).toBeVisible();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    const eraser = menu.locator('.studio-menu-item[data-label="eraser"]');
    await expect(eraser.locator('.studio-menu-shortcut')).toHaveText('E');
    await expect(menu.locator('.studio-menu-item[data-label="keep the tool after use"] .studio-menu-shortcut')).toHaveText('Q');
    await expect(menu.locator('.studio-menu-item[data-label="select"]')).toHaveCount(0);
    await expect(menu.locator('.studio-menu-item').first()).toBeFocused();
    await page.keyboard.press('e');
    await expect(eraser).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu).toBeHidden();
    await expect.poll(() => currentTool(page)).toBe('eraser');
    await expect(more).toHaveClass(/is-active/);
    await expect(more).toHaveAttribute('aria-label', 'More tools: Eraser');

    await focusCanvas(page);
    await page.keyboard.press('Escape');
    await expect.poll(() => currentTool(page)).toBe('select');
    await expect(more).not.toHaveClass(/is-active/);

    await more.click();
    await menu.locator('.studio-menu-item[data-label="keep the tool after use"]').click();
    await expect.poll(() => studioState(page, (state) => state.toolLocked)).toBe(true);
    await more.click();
    await menu.locator('.studio-menu-item[data-label="more shapes…"]').click();
    await expect(page.locator('.studio-dock-pop')).toBeVisible();
    await expect(page.locator('.studio-dock-pop .studio-dock-shape').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.studio-dock-pop')).toBeHidden();

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(more).toBeHidden();
    await expect(page.locator('#studioTool-eraser')).toBeVisible();
    expect(errors).toEqual([]);
  });
});
