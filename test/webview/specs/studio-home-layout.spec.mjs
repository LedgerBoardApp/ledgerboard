import { expect, test } from '@playwright/test';

import { installDiagramFolder, seedDiagramFolder } from '../../fixtures/diagram-folder-fixture.mjs';
import { quickAdd } from './helpers.mjs';
import { diagramSource, homeOpen, menuCheckbox, menuItem, openDiagrams, openFromTree, watchErrors } from './studio-chrome-fixture.mjs';

/** The web app with a chosen folder of diagrams, showing Home at `viewport`. */
async function openWebHome(page, viewport, names = ['Checkout']) {
  const errors = watchErrors(page);
  await page.setViewportSize(viewport);
  await installDiagramFolder(page);
  await page.goto('/?standalone#diagrams');
  await seedDiagramFolder(page, names.map((name) => ({ path: `${name}.ledgerdraw`, source: diagramSource(name.toLowerCase(), name) })));
  await page.locator('#startDiagramsLink').click();
  await homeOpen(page, 'Open a project', '#projectPlaceComputer');
  if (!names.length) {
    await expect(page.locator('#projectFolderQuestion')).toBeVisible();
    await page.locator('#projectFolderStart').click();
    await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  }
  await expect(page.locator('#studioHome [data-testid="home-card"]')).toHaveCount(names.length);
  return errors;
}

/** Waits two frames so resize observers and container queries have settled. */
function settled(page) {
  return page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/**
 * Every Studio control a person aims at while a diagram is open — the top bar, its title and the
 * page strip — whose centre is covered by something else, as "<name> under <element>".
 */
function coveredControls(page) {
  return page.evaluate(() => {
    const controls = [
      ...document.querySelectorAll('#studioTopbar button, #studioTopbar [data-testid="topbar-title"], #studioPages button, #studioPages [role="tab"]'),
    ].filter((node) => node.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    const covered = [];
    for (const control of new Set(controls)) {
      const box = control.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (hit && control.contains(hit)) continue;
      const name = control.dataset.testid || control.getAttribute('aria-label') || control.textContent.trim();
      covered.push(`${name} under ${hit ? `${hit.tagName.toLowerCase()}.${[...hit.classList].join('.')}` : 'nothing'}`);
    }
    return covered;
  });
}

test.describe('Studio shell at short heights', () => {
  const sizes = [[480, 600], [620, 600], [800, 600], [900, 600], [1000, 600], [1440, 900]];
  for (const [width, height] of sizes) {
    test(`keeps the open diagram's toolbar and pages clear of the board header at ${width}×${height}`, async ({ page }) => {
      const errors = await openWebHome(page, { width, height });
      // Choosing the folder swaps the first-run hero for the gallery, which starts at its top.
      await expect(page.locator('#studioHomeTitle')).toHaveText('Diagrams');
      await expect(page.locator('#studioHomeTitle')).toBeHidden();
      await expect(page.locator('#studioHome [data-testid="home-new"]')).toBeInViewport({ ratio: 1 });
      await page.locator('#studioHome').getByRole('button', { name: /^Checkout(?: |$)/ }).click();
      await expect(page.locator('#studioHome')).toBeHidden();
      await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Checkout');
      await expect(page.locator('#studioPages')).toBeVisible();
      await settled(page);

      const layout = await page.evaluate(() => ({
        overflow: document.scrollingElement.scrollHeight - window.innerHeight,
        scrolled: document.scrollingElement.scrollTop,
        stage: document.getElementById('studioStage').getBoundingClientRect().height,
        status: document.querySelector('.app-shell > .statusbar').getBoundingClientRect().bottom - window.innerHeight,
      }));
      expect(layout.overflow).toBeLessThanOrEqual(1);
      expect(layout.scrolled).toBe(0);
      expect(layout.stage).toBeGreaterThanOrEqual(200);
      expect(layout.status).toBeLessThanOrEqual(1);
      expect(await coveredControls(page)).toEqual([]);
      for (const id of ['topbar-title', 'topbar-share', 'topbar-more']) {
        await expect(page.locator(`#studioTopbar [data-testid="${id}"]`)).toBeVisible();
      }

      // A real click on the sidebar control reaches Studio, not the header above it.
      const before = await page.locator('#diagramsView').getAttribute('data-sidebar');
      await page.getByTestId('topbar-more').click();
      await menuItem(page, 'View options').click();
      await menuCheckbox(page, 'Show sidebar').click();
      await expect(page.locator('#diagramsView')).not.toHaveAttribute('data-sidebar', before);
      expect(errors).toEqual([]);
    });
  }
});

test.describe('Studio Home heading', () => {
  test('keeps the heading, its folder and New diagram readable at every width', async ({ page }) => {
    test.slow();
    const errors = await openWebHome(page, { width: 1280, height: 600 }, ['Checkout', 'Roadmap', 'Signup']);
    const sidebar = page.locator('#studioHome [data-testid="home-folders"]');
    const problems = [];
    for (const open of [true, false]) {
      await page.setViewportSize({ width: 1280, height: 600 });
      if ((await page.locator('#diagramsView').getAttribute('data-sidebar') !== 'collapsed') !== open) await sidebar.click();
      await expect(page.locator('#diagramsView')).toHaveAttribute('data-sidebar', open ? 'expanded' : 'collapsed');
      for (let width = 480; width <= 1280; width += 20) {
        await page.setViewportSize({ width, height: 600 });
        await settled(page);
        const found = await page.evaluate(() => {
          const homeBox = document.getElementById('studioHome').getBoundingClientRect();
          const title = document.getElementById('studioHomeTitle');
          const toolbar = document.querySelector('#studioHome .studio-home__toolbar').getBoundingClientRect();
          const action = document.querySelector('#studioHome [data-testid="home-new"]');
          const actionBox = action.getBoundingClientRect();
          const inside = (rect) => rect.width > 0 && rect.left >= homeBox.left - 1 && rect.right <= homeBox.right + 1;
          const issues = [];
          if (title.checkVisibility()) issues.push('populated title covers the gallery');
          if (!inside(toolbar)) issues.push('toolbar off Home');
          if (!action.checkVisibility() || !inside(actionBox)) issues.push('New diagram off Home');
          return issues;
        });
        if (found.length) problems.push(`${open ? 'sidebar' : 'no sidebar'} @${width}: ${found.join(', ')}`);
      }
    }
    expect(problems).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('gives the first-run heading room beside its drawing at every width', async ({ page }) => {
    const errors = await openWebHome(page, { width: 1280, height: 700 }, []);
    await expect(page.locator('#studioHomeTitle')).toHaveText('Draw your first diagram');
    const problems = [];
    for (let width = 480; width <= 1280; width += 40) {
      await page.setViewportSize({ width, height: 700 });
      await settled(page);
      const found = await page.evaluate(() => {
        const homeBox = document.getElementById('studioHome').getBoundingClientRect();
        const box = document.getElementById('studioHomeTitle').getBoundingClientRect();
        const action = document.querySelector('#studioHome [data-testid="home-new"]').getBoundingClientRect();
        const issues = [];
        if (box.width < 200) issues.push(`title ${Math.round(box.width)}px wide`);
        if (!action.width || action.right > homeBox.right + 1) issues.push('New diagram off Home');
        return issues;
      });
      if (found.length) problems.push(`@${width}: ${found.join(', ')}`);
    }
    expect(problems).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('Folders leave New diagram in the search row down to 1000 pixels', async ({ page }) => {
    const errors = await openWebHome(page, { width: 1280, height: 700 }, ['Checkout', 'Roadmap', 'Signup']);
    const sidebar = page.locator('#studioHome [data-testid="home-folders"]');
    if (await sidebar.getAttribute('aria-expanded') !== 'true') await sidebar.click();
    for (const width of [1280, 1100, 1000]) {
      await page.setViewportSize({ width, height: 700 });
      await settled(page);
      const layout = await page.evaluate(() => {
        const search = document.querySelector('#studioHome .studio-home__search').getBoundingClientRect();
        const add = document.querySelector('#studioHome [data-testid="home-new"]').getBoundingClientRect();
        return { search: search.top, add: add.top, searchWidth: search.width, addWidth: add.width };
      });
      expect(Math.abs(layout.search - layout.add), `row at ${width}`).toBeLessThanOrEqual(1);
      expect(layout.searchWidth, `search at ${width}`).toBeGreaterThan(0);
      expect(layout.addWidth, `New at ${width}`).toBeGreaterThan(70);
    }
    expect(errors).toEqual([]);
  });
});

test('Share keeps its word and a linked ticket name shrinks before becoming just its number', async ({ page }) => {
  const errors = await openDiagrams(page, { viewport: { width: 1280, height: 700 },
    seed: [{ path: 'Checkout.ledgerdraw', source: diagramSource('checkout', 'Checkout') }] });
  await openFromTree(page, 'Checkout');
  await page.getByTestId('topbar-link-tickets').click();
  await page.locator('.studio-ticket-links').getByRole('checkbox', { name: /^AO-001:/ }).check();
  await page.keyboard.press('Escape');
  for (const width of [980, 800, 780, 640, 620, 600, 560]) {
    await page.setViewportSize({ width, height: 700 });
    await settled(page);
    await expect(page.getByTestId('topbar-share')).toHaveText('Share');
    await expect(page.getByTestId('topbar-share').locator('span')).toBeVisible();
    const chip = page.locator('.studio-topbar__ticket');
    await expect(chip.locator('.studio-topbar__ticket-id')).toBeVisible();
    if (width <= 780) await expect(chip.locator('.studio-topbar__ticket-title')).toBeHidden();
    else await expect(chip.locator('.studio-topbar__ticket-title')).toHaveCSS('text-overflow', 'ellipsis');
    if ([640, 620, 600].includes(width)) {
      const layout = await page.evaluate(() => {
        const link = document.querySelector('[data-testid="topbar-link-tickets"]').getBoundingClientRect();
        const undo = document.querySelector('[data-testid="topbar-undo"]').getBoundingClientRect();
        return { link: link.right, undo: undo.left };
      });
      expect(layout.link, 'Link to tickets stays left of Undo').toBeLessThanOrEqual(layout.undo);
    }
  }
  expect(errors).toEqual([]);
});

test('sample ticket and link controls leave Undo clear at 600 and 640 pixels', async ({ page }) => {
  const errors = watchErrors(page);
  for (const route of ['#flow', '#sample/diagram/site-map']) {
    await page.goto(`/?standalone${route}`);
    await expect(page.getByTestId('topbar-title')).toHaveText(route === '#flow' ? 'Launch flow' : 'Site map');
    for (const width of [600, 640, 680, 760]) {
      await page.setViewportSize({ width, height: 700 });
      await settled(page);
      const layout = await page.evaluate(() => {
        const link = document.querySelector('[data-testid="topbar-link-tickets"]').getBoundingClientRect();
        const undo = document.querySelector('[data-testid="topbar-undo"]').getBoundingClientRect();
        const back = document.querySelector('.studio-topbar__sample-return');
        return { link: link.right, undo: undo.left, back: back.scrollWidth - back.clientWidth };
      });
      expect(layout.link, `${route}: link stays left of Undo at ${width}`).toBeLessThanOrEqual(layout.undo);
      expect(layout.back, `${route}: back keeps its whole word at ${width}`).toBeLessThanOrEqual(1);
    }
  }
  expect(errors).toEqual([]);
});

test('the sample studio keeps every second-row control inside a 320-pixel window', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/?standalone#flow');
  await expect(page.getByTestId('topbar-title')).toHaveText('Launch flow');
  for (const width of [320, 360, 400, 560]) {
    await page.setViewportSize({ width, height: 700 });
    await settled(page);
    const layout = await page.evaluate(() => ({
      end: document.querySelector('.studio-topbar__end').getBoundingClientRect().width,
      controls: [...document.querySelectorAll('.studio-topbar__end button')].filter((button) => button.checkVisibility()).map((button) => {
        const box = button.getBoundingClientRect();
        return { name: button.getAttribute('aria-label') || button.textContent, left: box.left, right: box.right, width: box.width };
      }),
    }));
    const outside = layout.controls.filter((control) => control.left < 0 || control.right > width);
    expect(outside, `all controls stay inside at ${width}px: ${JSON.stringify(layout)}`).toEqual([]);
    await expect(page.getByTestId('topbar-undo')).toBeInViewport({ ratio: 1 });
  }
  expect(errors).toEqual([]);
});

test('renaming a ticket drawing keeps its name clear of the linked ticket at narrow widths', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await quickAdd(page, 'Plan the garden beds');
  await page.keyboard.press('Escape');
  await page.locator('[data-card-id="AO-001"] h3').click();
  await page.getByRole('button', { name: 'Draw a new one' }).click();
  const name = page.getByTestId('topbar-title-input');
  await expect(name).toBeFocused();
  for (const width of [600, 640, 680, 760, 800, 820]) {
    await page.setViewportSize({ width, height: 700 });
    await settled(page);
    const layout = await page.evaluate(() => {
      const name = document.querySelector('[data-testid="topbar-title-input"]').getBoundingClientRect();
      const ticket = document.querySelector('.studio-topbar__ticket').getBoundingClientRect();
      return { name: name.right, ticket: ticket.left, width: name.width };
    });
    expect(layout.name, `name stays left of the linked ticket at ${width}`).toBeLessThanOrEqual(layout.ticket);
    expect(layout.width, `name has room at ${width}`).toBeGreaterThan(35);
  }
  expect(errors).toEqual([]);
});
