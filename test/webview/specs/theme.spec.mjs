import { expect, test } from '@playwright/test';

import { closeSettings, openBoard, openCardDialog, openSettings, quickAdd, boardAction, setHarnessTheme, slowProcessor } from './helpers.mjs';
import { homeBlank, menuItem } from './studio-chrome-fixture.mjs';

const light = { page: 'rgb(255, 255, 255)', ink: 'oklch(0.215 0.026 290)', coral: 'oklch(0.58 0.195 35)', violet: 'oklch(0.505 0.205 288)' };
const dark = { page: 'oklch(0.182 0.014 290)', ink: 'oklch(0.955 0.007 290)', coral: 'oklch(0.735 0.155 40)', violet: 'oklch(0.77 0.125 292)' };

test.beforeEach(async ({ page }) => { await page.emulateMedia({ colorScheme: 'light' }); });

async function tokens(page) {
  return page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return Object.fromEntries(['--bg', '--ink', '--coral', '--violet'].map((key) => [
      key.slice(2), style.getPropertyValue(key).trim().replace(/\(\./g, '(0.').replace(/ \./g, ' 0.'),
    ]));
  });
}

async function contrast(page, foreground, background) {
  return page.evaluate(({ foreground, background }) => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const luminance = (color) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      const values = [r, g, b].map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
    };
    const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    return (values[0] + 0.05) / (values[1] + 0.05);
  }, { foreground, background });
}

for (const width of [390, 1280]) {
  test(`shares the theme and embedded fonts across the standalone surfaces at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const requests = [];
    page.on('request', (request) => { if (request.resourceType() === 'font') requests.push(request.url()); });
    await page.goto('/?standalone');
    await expect(page.locator('#startHome')).toBeVisible();
    expect(await tokens(page)).toMatchObject({ bg: '#fff', coral: light.coral, violet: light.violet });
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => [...document.fonts].map((face) => [face.family.replace(/^["']|["']$/g, ''), face.status]))).toEqual([
      ['Schibsted', 'loaded'], ['Atkinson Mono', 'loaded'],
    ]);
    expect(requests).toEqual([]);
    await expect(page.locator('body')).toHaveCSS('font-family', /Schibsted/);
    await expect(page.locator('#landingSample')).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(page.locator('#landingSample')).toHaveCSS('background-color', 'oklch(0.215 0.026 290)');
    await expect(page.locator('#startNewBoardButton')).toHaveCSS('text-decoration-line', 'underline');
    await expect(page.locator('#startWelcome')).toHaveCSS('font-style', 'normal');
    await expect(page.locator('#startWelcome')).toHaveCSS('font-family', /Schibsted/);

    await page.locator('#startThemeButton').click();
    expect(await tokens(page)).toMatchObject({ bg: dark.page, ink: dark.ink, coral: dark.coral, violet: dark.violet });
    await expect(page.locator('body')).toHaveCSS('background-color', dark.page);
    await page.locator('#startNewBoardButton').click();
    await expect(page.locator('.kanban-column').first()).toHaveCSS('background-color', 'oklch(0.212 0.01 20)');
    await expect(page.locator('#addCardButton')).toHaveCSS('background-color', dark.coral);
    await expect(page.locator('#addCardButton')).toHaveCSS('color', 'oklch(0.19 0.03 290)');
    await page.locator('#startThemeButton').click();
    await expect(page.locator('.kanban-column').first()).toHaveCSS('background-color', 'oklch(0.969 0.017 50)');
    await expect(page.locator('#addCardButton')).toHaveCSS('background-color', light.coral);
    await expect(page.locator('#addCardButton')).toHaveCSS('color', 'rgb(255, 255, 255)');
    await page.locator('#addCardButton').click();
    await expect(page.locator('#quickAddComposer')).toBeVisible();
    await expect(page.locator('#quickAddComposer')).toHaveCSS('font-family', /Schibsted/);
  });
}

test('the open board top bar shows only the shared mark in every state', async ({ page }) => {
  await openBoard(page);
  const mark = page.locator('#appShell > .topbar .brand-mark');
  const assertMark = async () => {
    await expect(mark).toBeVisible();
    await expect(mark).toHaveText('');
    await expect(mark.locator('span')).toHaveCount(0);
    await expect(mark.locator('svg')).toHaveCount(1);
    await expect(mark.locator('svg')).toBeVisible();
    await expect(mark.locator('svg use')).toHaveAttribute('href', '#start-brand');
  };
  await assertMark();
  for (const theme of ['light', 'dark', 'high-contrast', 'high-contrast-light']) {
    await page.evaluate((theme) => {
      document.body.classList.remove('vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast-light');
      document.body.classList.add(theme === 'light' ? 'vscode-light' : theme === 'dark' ? 'vscode-dark' : `vscode-${theme}`);
      if (theme === 'high-contrast-light') document.body.classList.add('vscode-high-contrast');
    }, theme);
    await assertMark();
  }
  await page.locator('#appShell').evaluate((shell) => { shell.dataset.draft = 'true'; });
  await assertMark();
  await page.locator('#appShell').evaluate((shell) => { shell.dataset.draft = 'false'; });
  await assertMark();
  await page.goto('/?standalone');
  await expect(page.locator('#startBrand svg use')).toHaveAttribute('href', '#start-brand');
  await expect(page.locator('#startBrand svg')).toBeVisible();
  await expect(page.locator('#startBrand svg')).toHaveText('');
});

test('the host themes keep their borders, focus and readable primary text', async ({ page }) => {
  await openBoard(page);
  await openCardDialog(page, 'AO-004');
  await expect(page.locator('#cardDialog')).toHaveCSS('font-family', /Schibsted/);
  await expect(page.locator('#cardTitle')).toHaveCSS('border-color', /./);
  for (const theme of ['light', 'dark', 'high-contrast', 'high-contrast-light']) {
    await page.evaluate((theme) => {
      document.body.classList.remove('vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast-light');
      document.body.classList.add(theme === 'light' ? 'vscode-light' : theme === 'dark' ? 'vscode-dark' : `vscode-${theme}`);
      if (theme === 'high-contrast-light') document.body.classList.add('vscode-high-contrast');
    }, theme);
    const state = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return { ink: style.getPropertyValue('--ink').trim(), bg: style.getPropertyValue('--bg').trim(), on: style.getPropertyValue('--on').trim(), coral: style.getPropertyValue('--coral').trim(), violet: style.getPropertyValue('--violet').trim() };
    });
    expect(await contrast(page, state.ink, state.bg)).toBeGreaterThanOrEqual(4.5);
    expect(await contrast(page, state.on, state.coral)).toBeGreaterThanOrEqual(4.5);
    expect(await contrast(page, state.on, state.violet)).toBeGreaterThanOrEqual(4.5);
    const field = await page.locator('#cardTitle').evaluate((element) => {
      const style = getComputedStyle(element);
      return { text: style.color, border: style.borderTopColor, surface: style.backgroundColor };
    });
    expect(await contrast(page, field.text, field.surface)).toBeGreaterThanOrEqual(4.5);
    expect(await contrast(page, field.border, field.surface)).toBeGreaterThanOrEqual(3);
    const focus = await page.locator('#cardTitle').evaluate((element) => {
      element.focus();
      return { ring: getComputedStyle(element).outlineColor, surface: getComputedStyle(element).backgroundColor };
    });
    expect(await contrast(page, focus.ring, focus.surface)).toBeGreaterThanOrEqual(3);
  }
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(page.locator('#cardTitle')).toHaveCSS('border-style', 'solid');
  await page.locator('#cardTitle').focus();
  await expect(page.locator('#cardTitle')).toHaveCSS('outline-style', 'solid');
});

test('search, disabled controls and chips stay readable in both themes', async ({ page }) => {
  await openBoard(page);
  for (const theme of ['light', 'dark']) {
    await page.evaluate((theme) => {
      document.body.classList.remove('vscode-light', 'vscode-dark');
      document.body.classList.add(`vscode-${theme}`);
    }, theme);
    const search = await page.locator('#searchInput').evaluate((input) => {
      const field = getComputedStyle(input.parentElement);
      const text = getComputedStyle(input);
      return { text: text.color, border: field.borderTopColor, surface: field.backgroundColor };
    });
    expect(await contrast(page, search.text, search.surface)).toBeGreaterThanOrEqual(4.5);
    expect(await contrast(page, search.border, search.surface)).toBeGreaterThanOrEqual(3);
    const disabled = await page.evaluate(() => {
      const button = document.createElement('button');
      button.className = 'secondary-button';
      button.disabled = true;
      button.textContent = 'Unavailable';
      document.body.append(button);
      const style = getComputedStyle(button);
      const value = { text: style.color, surface: style.backgroundColor, opacity: style.opacity };
      button.remove();
      return value;
    });
    expect(disabled.opacity).toBe('1');
    expect(await contrast(page, disabled.text, disabled.surface)).toBeGreaterThanOrEqual(4.5);
    const chips = await page.locator('.kanban-card .card-priority').evaluateAll((elements) => elements.map((element) => {
      const style = getComputedStyle(element);
      return { text: style.color, surface: getComputedStyle(element.closest('.kanban-card')).backgroundColor };
    }));
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) expect(await contrast(page, chip.text, chip.surface)).toBeGreaterThanOrEqual(4.5);
  }
});

test('chosen label colours keep their chips readable in both themes', async ({ page }) => {
  await openBoard(page);
  for (const theme of ['light', 'dark']) {
    await page.evaluate((theme) => {
      document.body.classList.remove('vscode-light', 'vscode-dark');
      document.body.classList.add(`vscode-${theme}`);
    }, theme);
    for (const color of ['#ff6600', '#00aaff', '#888888', '#ffffff', '#000000']) {
      await openSettings(page, 'people');
      await page.getByLabel('Northstar launch colour').evaluate((input, color) => {
        input.value = color;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }, color);
      await closeSettings(page);
      const chip = await page.locator('[data-card-id="AO-001"] .card-entity').evaluate((element) => {
        const style = getComputedStyle(element);
        return { text: style.color, surface: style.backgroundColor };
      });
      expect(await contrast(page, chip.text, chip.surface), `${theme} ${color}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('standalone label chips keep chosen colours readable in both themes', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await quickAdd(page, 'A labelled ticket');
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.locator('#startThemeButton').click();
    for (const color of ['#ff8800', '#00aaff', '#888888', '#ffffff', '#000000']) {
      await openSettings(page, 'people');
      await page.getByLabel('General colour').evaluate((input, color) => {
        input.value = color;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }, color);
      await closeSettings(page);
      const chip = await page.locator('.kanban-card .card-entity').evaluate((element) => {
        const style = getComputedStyle(element);
        return { text: style.color, surface: style.backgroundColor };
      });
      expect(await contrast(page, chip.text, chip.surface), `${theme} ${color}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('the diagrams primary action uses violet and the editor has its own lilac paper', async ({ page }) => {
  await page.goto('/?standalone#diagrams');
  await expect(page.locator('#studioHomeTitle')).toBeVisible();
  const primary = page.locator('#studioHome [data-testid="home-new"]');
  await expect(primary).toHaveCSS('background-color', light.violet);
  await expect(primary).toHaveCSS('color', 'rgb(255, 255, 255)');
  await homeBlank(page);
  await expect(page.locator('#studioCanvasHost')).toHaveCSS('background-color', 'oklch(0.956 0.023 293)');
  await expect(page.locator('#studioCanvas')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.locator('#startThemeButton').click();
  await expect(page.locator('#studioCanvasHost')).toHaveCSS('background-color', 'oklch(0.232 0.028 290)');
});

test('mobile studio panels are readable and interactive at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?standalone#diagrams');
  await homeBlank(page);
  await expect(page.locator('#studioCanvasHost')).toBeVisible();
  await page.getByTestId('topbar-more').click();
  await menuItem(page, 'Format').click();
  const inspector = page.locator('#studioInspector');
  await expect.poll(async () => (await inspector.boundingBox()).width).toBeGreaterThanOrEqual(280);
  await expect.poll(async () => (await inspector.boundingBox()).x).toBeGreaterThanOrEqual(0);
  await expect.poll(async () => {
    const box = await inspector.boundingBox();
    return box.x + box.width;
  }).toBeLessThanOrEqual(390);
  await inspector.getByRole('tab', { name: 'Outline' }).click();
  await expect(inspector.getByRole('tab', { name: 'Outline' })).toHaveAttribute('aria-selected', 'true');
  await inspector.getByRole('tab', { name: 'Layers' }).click();
  await expect(inspector.getByRole('tab', { name: 'Layers' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Close Format', exact: true }).click();
  const sidebar = page.locator('#studioSidebar');
  await expect.poll(async () => (await sidebar.boundingBox()).width).toBeGreaterThanOrEqual(280);
  await expect.poll(async () => (await sidebar.boundingBox()).x).toBeGreaterThanOrEqual(0);
  await expect(sidebar.getByRole('searchbox', { name: 'Search shapes' })).toBeVisible();
  await expect(sidebar.getByRole('tab', { name: 'Shapes' })).toHaveAttribute('aria-selected', 'true');
});

for (const width of [390, 1000, 1280]) {
  for (const height of [720, 900]) {
    test(`project choices fit inside the landing open dialog at ${width}x${height}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height });
      await page.goto('/?standalone');
      await expect(page.locator('#startHome')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.locator('#landingOpenMenuButton').click();
      const menu = page.locator('#projectPlaceDialog');
      await expect(menu).toBeVisible();
      await expect(menu.locator('#projectPlaceComputer')).toBeVisible();
      await expect(menu.locator('#projectPlaceOneDrive')).toBeVisible();
      await expect(menu.locator('#projectPlaceGithub')).toBeVisible();
      await expect(menu.locator('#projectPlaceCopy')).toHaveText('The board, its diagrams and their links all open together.');
      await expect(menu.locator('#projectPlaceComputer')).toContainText('Pick the folder it is in.');
      await expect(menu.locator('#projectPlaceOneDrive')).toContainText('Sign in to see your projects.');
      await expect(menu.locator('#projectPlaceGithub')).toContainText('Sign in and pick a repository.');
      const bounds = await menu.evaluate((menu) => {
        const rect = menu.getBoundingClientRect();
        return { left: rect.left, right: window.innerWidth - rect.right, scroll: document.documentElement.scrollWidth - window.innerWidth };
      });
      expect(bounds.left).toBeGreaterThanOrEqual(1);
      expect(bounds.right).toBeGreaterThanOrEqual(1);
      expect(bounds.scroll).toBeLessThanOrEqual(0);
      if (width >= 1000) expect(await menu.evaluate((dialog) => dialog.getBoundingClientRect().width)).toBeGreaterThanOrEqual(760);
      if (width === 390) expect(await menu.evaluate((dialog) => dialog.getBoundingClientRect().width)).toBeGreaterThanOrEqual(340);
      if (process.env.LEDGERBOARD_VISUAL && height === 720 && [390, 1280].includes(width)) {
        await page.setViewportSize({ width, height: width === 1280 ? 860 : 844 });
        for (const theme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme: theme });
          await page.evaluate((theme) => window.LedgerBoardEntry.theme(theme === 'dark'), theme);
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
          await menu.locator('#projectPlaceOneDrive').hover();
          await page.screenshot({ path: testInfo.outputPath(`open-${width}-${theme}.png`) });
        }
      }
    });
  }
}

test('the open project dialog keeps its desktop size and single-line computer label from Home and the app', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/?standalone');
  await page.locator('#landingOpenMenuButton').click();
  for (const route of ['home', 'board']) {
    if (route === 'board') {
      await page.locator('#projectPlaceClose').click();
      await page.locator('#startNewBoardButton').click();
      await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
      await page.locator('#boardActionsToggle').click();
      await page.getByRole('menuitem', { name: 'Open a project' }).click();
    }
    const dialog = page.locator('#projectPlaceDialog');
    await expect(dialog).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect((await dialog.boundingBox()).width).toBeGreaterThanOrEqual(760);
    await expect(dialog.locator('h2')).toHaveCSS('font-size', '30px');
    const card = dialog.locator('#projectPlaceComputer');
    const bounds = await card.boundingBox();
    expect(bounds.width).toBeGreaterThanOrEqual(220);
    expect(bounds.height).toBeGreaterThanOrEqual(222);
    expect(await card.locator('strong').evaluate((label) => {
      const range = document.createRange(); range.selectNodeContents(label); return range.getClientRects().length;
    })).toBe(1);
    expect(await dialog.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
    await expect(dialog.locator('#projectPlaceClose svg use')).toHaveAttribute('href', '#start-close');
  }
});

test('the landing and real sample ticket pictures use themed wires and labels', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#startThemeButton').click();
  const paints = (ticket = false) => page.evaluate((ticket) => {
    const resolve = (token) => {
      const probe = document.createElement('span');
      probe.style.color = `var(${token})`;
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const art = document.querySelector(ticket ? '#boardView .kanban-card-shell:has([data-card-id="AO-007"]) .diagram-picture-art > svg' : '#landingBoard .kanban-card-shell:has([data-demo-card-id="AO-007"]) .diagram-picture-art > svg');
    if (!art) return null;
    const labels = [...art.querySelectorAll('text')].filter((node) => ['Yes', 'No'].includes(node.textContent));
    const wire = art.querySelector('[data-object-id="start-ready"] polyline:not(.diagram-hit), [data-object-id="start-ready"] path:not(.diagram-hit)');
    const surface = art.closest('.card-linked-preview') || art.closest('.kanban-card-shell')?.querySelector('.card-linked-preview');
    if (!wire || !surface || labels.length !== 2) return null;
    return {
      wire: getComputedStyle(wire).stroke,
      ink: labels.map((node) => getComputedStyle(node).fill),
      expectedWire: resolve('--wire'), expectedInk: resolve('--ink'),
      diagramInk: document.documentElement.dataset.theme === 'dark' ? 'rgb(230, 233, 239)' : 'rgb(23, 32, 42)',
      ticket: getComputedStyle(surface).backgroundColor,
    };
  }, ticket);
  await expect.poll(() => paints()).not.toBeNull();
  const start = await paints();
  expect(start.wire).toBe(start.expectedWire);
  expect(start.ink).toEqual([start.expectedInk, start.expectedInk]);
  expect(await contrast(page, start.wire, start.ticket)).toBeGreaterThanOrEqual(3);
  for (const ink of start.ink) expect(await contrast(page, ink, start.ticket)).toBeGreaterThanOrEqual(4.5);
  await page.locator('#startTogetherLink').click();
  const linkedPicture = page.locator('#boardView [data-card-id="AO-007"]').locator('..').locator('.card-linked-preview .diagram-picture-art');
  await expect(linkedPicture).toHaveAttribute('aria-hidden', 'true');
  await expect(linkedPicture.locator(':scope > svg')).toHaveAttribute('aria-label', 'Launch flow: first page');
  await expect.poll(() => paints(true)).not.toBeNull();
  const ticket = await paints(true);
  expect(ticket.wire).toBe(ticket.diagramInk);
  expect(ticket.ink).toEqual([ticket.diagramInk, ticket.diagramInk]);
  expect(await contrast(page, ticket.wire, ticket.ticket)).toBeGreaterThanOrEqual(3);
  for (const ink of ticket.ink) expect(await contrast(page, ink, ticket.ticket)).toBeGreaterThanOrEqual(4.5);
});

test('sample drawing arrows and labels follow the dark canvas theme', async ({ page }) => {
  await page.goto('/?standalone#flow');
  await expect(page.locator('#studioScene [data-object-id="ready-launch"]')).toBeVisible();
  await page.locator('#startThemeButton').click();
  await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-theme', 'dark');
  for (const id of ['start-ready', 'ready-launch', 'ready-refine', 'refine-start']) {
    const object = page.locator(`#studioScene [data-object-id="${id}"]`);
    const wire = await object.locator('polyline:not(.diagram-hit), path:not(.diagram-hit)').first().evaluate((element) => getComputedStyle(element).stroke);
    expect(wire, id).toBe('rgb(230, 233, 239)');
    expect(await contrast(page, wire, 'rgb(21, 25, 29)'), id).toBeGreaterThanOrEqual(3);
    if (id === 'ready-launch' || id === 'ready-refine') {
      const text = await object.locator('text').first().evaluate((element) => getComputedStyle(element).fill);
      expect(text, id).toBe('rgb(230, 233, 239)');
      expect(await contrast(page, text, 'rgb(21, 25, 29)'), id).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('disabled studio icon and reset buttons are only dimmed', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/?standalone#diagrams');
  await homeBlank(page);
  await expect(page.locator('#studioCanvasHost')).toBeVisible();
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.locator('#startThemeButton').click();
    for (const selector of ['[data-testid="topbar-undo"]', '[data-testid="topbar-redo"]', '[data-control="defaults:reset"]']) {
      const button = page.locator(selector);
      await expect(button).toBeDisabled();
      if (selector.includes('reset')) await expect(button).toHaveCSS('color', theme === 'light' ? 'oklch(0.415 0.022 290)' : 'oklch(0.81 0.014 290)');
      const style = await button.evaluate((element) => {
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, border: style.borderTopColor, opacity: Number(style.opacity), text: style.color, surface: getComputedStyle(element.parentElement).backgroundColor };
      });
      expect.soft(style.background, `${theme} ${selector}`).toBe('rgba(0, 0, 0, 0)');
      expect.soft(style.border, `${theme} ${selector}`).toBe('rgba(0, 0, 0, 0)');
      if (selector.includes('reset')) {
        expect.soft(style.opacity, `${theme} ${selector}`).toBeGreaterThan(0.5);
        expect.soft(style.opacity, `${theme} ${selector}`).toBeLessThan(1);
        const surface = await page.locator('#studioInspector').evaluate((element) => getComputedStyle(element).backgroundColor);
        const foreground = await page.evaluate(({ text, opacity, surface }) => {
          const probe = document.createElement('span');
          probe.style.color = `color-mix(in srgb, ${text} ${opacity * 100}%, ${surface})`;
          document.body.append(probe);
          const color = getComputedStyle(probe).color;
          probe.remove();
          return color;
        }, { text: style.text, opacity: style.opacity, surface });
        expect.soft(await contrast(page, foreground, surface), `${theme} ${selector}: ${style.text} at ${style.opacity} on ${surface} = ${foreground}`).toBeGreaterThanOrEqual(4.5);
      } else expect.soft(style.opacity, `${theme} ${selector}`).toBe(0.32);
    }
  }
});

test('keyboard hints and code use the embedded mono font', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#landingGuideButton').click();
  await expect(page.locator('#startGuidePane kbd').first()).toHaveCSS('font-family', /Atkinson Mono/);
  await page.keyboard.press('Escape');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#quickAddComposer')).toBeVisible();
  await openSettings(page);
  await expect(page.locator('#settingsView code').first()).toHaveCSS('font-family', /Atkinson Mono/);
  await expect(page.locator('#searchInput + kbd')).toHaveCSS('font-family', /Atkinson Mono/);
  await page.goto('/?standalone#example');
  await boardAction(page, '#sampleFilesButton');
  await expect(page.locator('#sampleBoardSource')).toHaveCSS('font-family', /Atkinson Mono/);
  await page.goto('/?standalone#diagrams');
  await homeBlank(page);
  await expect(page.locator('#studioInspector')).toBeHidden();
  await page.getByTestId('topbar-more').click();
  await menuItem(page, 'Keyboard shortcuts').click();
  await expect(page.locator('.studio-shortcuts kbd').first()).toHaveCSS('font-family', /Atkinson Mono/);
});

test('P2 bars use amber and sample ticket menu initials stay readable', async ({ page }) => {
  await page.goto('/?standalone#example');
  await expect(page.locator('[data-card-id="AO-007"]')).toBeVisible();
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.locator('#startThemeButton').click();
    const priority = await page.locator('[data-card-id="AO-007"] .card-priority').evaluate((element) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--priority-p2)';
      document.body.append(probe);
      const expected = getComputedStyle(probe).color;
      probe.remove();
      return { actual: getComputedStyle(element.querySelector('.priority-bars i.on')).backgroundColor, expected };
    });
    expect.soft(priority.actual).toBe(priority.expected);
    const card = page.locator('[data-card-id="AO-007"]');
    await card.focus();
    await page.keyboard.press('Shift+F10');
    await expect(page.locator('#cardActionMenu')).toBeVisible();
    const avatar = await page.locator('#cardActionMenuAvatar').evaluate((element) => {
      const style = getComputedStyle(element);
      return { text: style.color, surface: style.backgroundColor };
    });
    expect.soft(await contrast(page, avatar.text, avatar.surface), theme).toBeGreaterThanOrEqual(4.5);
    await page.keyboard.press('Escape');
  }
});

for (const theme of ['light', 'dark']) {
  test(`settings people use board faces and ink actions in ${theme}`, async ({ page }) => {
    await setHarnessTheme(page, theme);
    await openBoard(page);
    const boardFace = page.getByRole('button', { name: 'Filter by Alex Smith' }).locator('.person-avatar');
    const boardPaint = await boardFace.evaluate((element) => {
      const style = getComputedStyle(element);
      return { text: style.color, surface: style.backgroundColor, initials: element.dataset.initials };
    });
    await openSettings(page, 'people');
    const settingsFace = page.locator('#peopleList [data-directory-id="alex-smith"] .person-avatar');
    await expect(settingsFace).toHaveAttribute('data-initials', 'AS');
    await expect(settingsFace).toHaveText('');
    expect(await settingsFace.evaluate((element) => getComputedStyle(element, '::before').content)).toBe('"AS"');
    const settingsPaint = await settingsFace.evaluate((element) => {
      const style = getComputedStyle(element);
      return { text: style.color, surface: style.backgroundColor, initials: element.dataset.initials };
    });
    expect(settingsPaint).toEqual(boardPaint);
    expect(await contrast(page, settingsPaint.text, settingsPaint.surface)).toBeGreaterThanOrEqual(4.5);
    for (const id of ['addPersonButton', 'addEntityButton']) {
      await expect(page.locator(`#${id}`)).toHaveCSS('color', theme === 'light' ? light.ink : dark.ink);
    }
    const row = page.locator('#peopleList [data-directory-id="alex-smith"]');
    await row.getByRole('textbox', { name: 'Person name' }).fill('Alex Rivera');
    await expect(settingsFace).toHaveAttribute('data-initials', 'AR');
    await expect(settingsFace).toHaveText('');
    const livePaints = await row.getByLabel('Alex Rivera colour').evaluate((element) => {
      element.value = '#123456';
      element.dispatchEvent(new Event('input', { bubbles: true }));
      const settings = element.closest('.person-row').querySelector('.person-avatar');
      const toolbar = document.querySelector('#boardMembers [data-person-filter="alex-smith"] .person-avatar');
      return { settings: getComputedStyle(settings).backgroundColor, toolbar: getComputedStyle(toolbar).backgroundColor };
    });
    expect(livePaints.toolbar).toBe(livePaints.settings);
    const toolbarFace = page.locator('#boardMembers [data-person-filter="alex-smith"] .person-avatar');
    await expect(toolbarFace).toHaveAttribute('data-initials', 'AR');
  });
}

test('toasts use the approved shape and readable fixed colours', async ({ page }) => {
  await slowProcessor(page);
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  const id = await quickAdd(page, 'Toast style');
  await page.locator(`[data-card-id="${id}"]`).click({ button: 'right' });
  await page.locator('#duplicateCardActionButton').click();
  const toast = page.locator('.toast').filter({ hasText: 'duplicated.' });
  await expect(toast).toBeVisible();
  await expect(toast).toHaveCSS('border-radius', '12px');
  await expect(toast).toHaveCSS('font-size', '15px');
  await expect(toast).toHaveCSS('padding', '9px 11px 9px 17px');
  const paints = await toast.evaluate((element) => {
    const style = getComputedStyle(element);
    return { text: style.color, surface: style.backgroundColor };
  });
  expect(await contrast(page, paints.text, paints.surface)).toBeGreaterThanOrEqual(4.5);
});
