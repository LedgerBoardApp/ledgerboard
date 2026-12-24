import { expect, test } from '@playwright/test';

import { startHarness } from '../harness/server.mjs';
import { drawRectangle } from './studio-persistence-helpers.mjs';

const tour = (page) => page.locator('#marketing');
const workspace = (page) => page.getByRole('navigation', { name: 'Workspace' });
const touchIcon = (page) => page.locator('link[rel="apple-touch-icon"]');

async function enterDraft(page) {
  await page.locator('#startNewBoardButton').click();
  await page.locator('#addCardButton').click();
  await page.locator('#cardTitle').fill('Draft that belongs to this tab');
  await page.locator('#submitCardButton').click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Draft that belongs to this tab');
}

test('Home opens the hosted tour, its real sample routes and accessible build information', async ({ page }) => {
  await page.goto('/pwa/');
  await expect(page.locator('#startWhyButton')).toHaveAttribute('href', /\/pwa\/about\/$/);
  await page.locator('#startWhyButton').click();
  await expect(page).toHaveURL(/\/pwa\/about\/$/);
  await expect(page).toHaveTitle('LedgerBoard · Why LedgerBoard');
  await expect(tour(page)).toBeVisible();
  await expect(page.locator('#startHome')).toBeHidden();
  await expect(page.locator('#appShell')).toBeHidden();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://ledgerboard.app/about/');
  await expect(page.locator('#site-title')).toHaveText('Your work.Your files.');
  await expect(page.locator('#site-title')).toBeFocused();
  await expect(page.locator('#site-links a')).toHaveText(['Product tour', 'Your files', 'FAQ']);
  await expect(page.locator('#faq details')).toHaveCount(5);
  await expect(page.locator('#hero-art svg')).toHaveCount(1);
  await expect(page.locator('#hero-art use[href="#start-kanban-graphic"]')).toHaveCount(1);
  await expect(page.locator('#hero-art use[href="#start-flow-art"]')).toHaveCount(1);
  await expect(page.locator('#tour-action')).toHaveAttribute('href', /\/pwa\/#example$/);
  await page.locator('#site-links a').first().click();
  await expect(page).toHaveURL(/\/pwa\/about\/#tour$/);
  await expect(page.locator('#tour')).toBeFocused();
  await page.locator('[data-demo="flow"]').click();
  await expect(page.locator('#demo-flow')).toBeVisible();
  await expect(page.locator('#demo-card')).toBeHidden();
  await expect(page.locator('#tour-action')).toHaveText('Explore the linked diagram');
  await expect(page.locator('#tour-action')).toHaveAttribute('href', /\/pwa\/#flow$/);
  await page.locator('[data-demo="stats"]').click();
  await expect(page.locator('#demo-stats')).toBeVisible();
  await expect(page.locator('#demo-stats')).toContainText('3 of 12 tickets completed');
  await expect(page.locator('#demo-bars .row')).toHaveText(['Inbox2', 'Next3', 'Doing2', 'Review / Blocked2', 'Done3']);
  await expect(page.locator('#tour-action')).toHaveText('Open board analytics');
  expect(await page.locator('#demo-bars .bar').evaluateAll((bars) => bars.map((bar) => bar.style.getPropertyValue('--pct'))))
    .toEqual(['16.666666666666664%', '25%', '16.666666666666664%', '16.666666666666664%', '25%']);
  await expect(page.locator('#tour-action')).toHaveAttribute('href', /\/pwa\/#example\/analytics$/);
  await page.locator('#tour-action').click();
  await expect(page.locator('#analyticsView')).toBeVisible();
  await expect(page.locator('#overviewCompletionCount')).toHaveText('3 of 12 tickets completed');
  await page.goBack();
  await expect(tour(page)).toBeVisible();
  await expect(page.locator('#demo-stats')).toBeVisible();
  await page.locator('#tourBuildButton').click();
  await expect(page.getByRole('dialog', { name: 'About LedgerBoard' })).toBeVisible();
  await expect(page.locator('#aboutVersion')).toContainText('preview');
  await page.keyboard.press('Escape');
  await expect(page.locator('#tourBuildButton')).toBeFocused();
  await page.locator('#tourFooterHome').click();
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page).toHaveURL(/\/pwa\/$/);
});

test('a fresh legacy about anchor keeps PWA assets and registration at the original install directory', async ({ page, context }) => {
  const requests = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname.endsWith('/manifest.webmanifest') || url.pathname.endsWith('/sw.js')) {
      requests.push({ path: url.pathname, status: response.status() });
    }
  });
  await page.addInitScript(() => { window.__tourInitialController = Boolean(navigator.serviceWorker.controller); });
  await page.goto('/pwa/#about');
  await expect(tour(page)).toBeVisible();
  await expect(page).toHaveURL(/\/pwa\/about\/$/);
  expect(await page.evaluate(() => window.__tourInitialController)).toBe(false);
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '../manifest.webmanifest');
  await expect.poll(() => page.locator('link[rel="manifest"]').evaluate((link) => new URL(link.href).pathname))
    .toBe('/pwa/manifest.webmanifest');
  await expect(touchIcon(page)).toHaveAttribute('href', /^data:image\/png;base64,/);
  await expect.poll(() => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration?.active?.scriptURL || registration?.installing?.scriptURL || registration?.waiting?.scriptURL;
  })).toBe(new URL('/pwa/sw.js', page.url()).href);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  expect(await page.evaluate(() => new URL(navigator.serviceWorker.controller.scriptURL).pathname)).toBe('/pwa/sw.js');
  expect(requests.some(({ path }) => path === '/pwa/about/sw.js' || path === '/pwa/about/manifest.webmanifest')).toBe(false);
  await context.setOffline(true);
  await page.reload();
  await expect(tour(page)).toBeVisible();
  await expect(page.locator('#site-title')).toBeFocused();
  await expect(page.locator('#ledgerboardOfflineNotice')).toBeVisible();
});

test('Home keeps the manifest rooted and the touch icon stable when entering and leaving Why', async ({ page }) => {
  await page.goto('/pwa/');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', './manifest.webmanifest');
  await page.locator('#startWhyButton').click();
  await expect(tour(page)).toBeVisible();
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '../manifest.webmanifest');
  await expect.poll(() => page.locator('link[rel="manifest"]').evaluate((link) => new URL(link.href).pathname))
    .toBe('/pwa/manifest.webmanifest');
  await expect(touchIcon(page)).toHaveAttribute('href', /^data:image\/png;base64,/);
  await page.locator('#tourFooterHome').click();
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', './manifest.webmanifest');
  await expect.poll(() => page.locator('link[rel="manifest"]').evaluate((link) => new URL(link.href).pathname))
    .toBe('/pwa/manifest.webmanifest');
  await expect(touchIcon(page)).toHaveAttribute('href', /^data:image\/png;base64,/);
});

for (const [entry, prefix] of [['root', '/'], ['prefixed', '/pwa/']]) {
  test(`fresh ${entry} hosted routes keep the touch icon stable without CSP violations`, async ({ page }) => {
    const hosted = entry === 'root' ? await startHarness(0, { pagesRoot: true }) : null;
    try {
      const base = hosted?.url ?? prefix;
      await page.addInitScript(() => {
        window.__tourCspViolations = [];
        document.addEventListener('securitypolicyviolation', (event) => {
          window.__tourCspViolations.push({
            blockedURI: event.blockedURI,
            directive: event.effectiveDirective,
            violatedDirective: event.violatedDirective,
            disposition: event.disposition,
          });
        });
      });
      await page.goto(`${base}#about`);
      await expect(tour(page)).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`${prefix}about/$`));
      await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '../manifest.webmanifest');
      const icon = await touchIcon(page).getAttribute('href');
      await page.locator('#startOpenApp').click();
      await expect(page.locator('#startHome')).toBeVisible();
      await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', './manifest.webmanifest');
      await page.locator('#startWhyButton').click();
      await expect(tour(page)).toBeVisible();
      await page.locator('#startOpenApp').click();
      await expect(page.locator('#startHome')).toBeVisible();
      await page.locator('#startNewDiagramButton').click();
      await expect(page.locator('#studioCanvas')).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`${prefix}diagram/$`));
      await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '../manifest.webmanifest');
      await workspace(page).getByRole('link', { name: 'Home' }).click();
      await expect(page.locator('#startHome')).toBeVisible();
      await page.goBack();
      await expect(page.locator('#studioCanvas')).toBeVisible();
      await page.goForward();
      await expect(page.locator('#startHome')).toBeVisible();
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(await page.evaluate(() => window.__tourCspViolations)).toEqual([]);
      expect(icon).toMatch(/^data:image\/png;base64,/);
      await expect(touchIcon(page)).toHaveAttribute('href', icon);
      await expect(page.locator('meta[http-equiv="Content-Security-Policy"]'))
        .toHaveAttribute('content', /img-src data:; manifest-src 'self'; worker-src 'self';/);
      await expect.poll(() => page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return registration?.active?.scriptURL || registration?.installing?.scriptURL || registration?.waiting?.scriptURL;
      })).toBe(new URL(`${prefix}sw.js`, page.url()).href);
      await page.evaluate(() => navigator.serviceWorker.ready);
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
      await page.context().setOffline(true);
      await page.reload();
      await expect(page.locator('#startHome')).toBeVisible();
      await expect(page.locator('#ledgerboardOfflineNotice')).toBeVisible();
      expect(await page.evaluate(() => window.__tourCspViolations)).toEqual([]);
      await expect(touchIcon(page)).toHaveAttribute('href', icon);
    } finally {
      await page.context().setOffline(false);
      await hosted?.close();
    }
  });
}

test('the offline tour and anchor aliases retain real board and Studio drafts through Back and Forward', async ({ page }) => {
  await page.goto('/?standalone');
  await enterDraft(page);
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await page.locator('#startNewDiagramButton').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => Array.isArray(window.LedgerBoardStudio?.store?.getState()?.page?.order))).toBe(true);
  await drawRectangle(page, [0, 0], [120, 60], 'Real diagram draft');
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await page.locator('#startWhyButton').click();
  await expect(page).toHaveURL(/\?standalone#about$/);
  await expect(tour(page)).toBeVisible();
  await page.locator('[data-demo="flow"]').click();
  await page.locator('#tour-action').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#studioScene')).toContainText('Ready?');
  await expect(page.locator('#studioScene')).not.toContainText(/Real\s*diagram\s*draft/);
  await page.goBack();
  await expect(tour(page)).toBeVisible();
  await page.goForward();
  await expect(page.locator('#studioScene')).toContainText('Ready?');
  await page.locator('#sampleReturn').click();
  await expect(page.locator('#studioScene')).toContainText(/Real\s*diagram\s*draft/);
  await workspace(page).getByRole('link', { name: 'Board' }).click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Draft that belongs to this tab');
  await page.goto('/?standalone#faq');
  await expect(tour(page)).toBeVisible();
  await expect(page.locator('#faq')).toBeFocused();
  await page.locator('#faq summary').first().click();
  await expect(page.locator('#faq details').first()).toHaveAttribute('open', '');
  await page.locator('#faq details').first().getByRole('link', { name: 'Open Diagram studio' }).click();
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.locator('#studioScene')).toContainText(/Real\s*diagram\s*draft/);
  const fresh = await page.context().newPage();
  await fresh.goto('/?standalone#faq');
  await fresh.locator('#faq summary').first().click();
  await fresh.locator('#faq details').first().getByRole('link', { name: 'Open Diagram studio' }).click();
  await expect(fresh.locator('#studioHome')).toBeVisible();
  await fresh.close();
});

test('standalone Back to top keeps the about address after Studio and reloads the tour', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?standalone');
  await page.locator('#startNewDiagramButton').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await page.locator('#startWhyButton').click();
  await expect(page).toHaveURL(/\?standalone#about$/);
  for (let index = 0; index < 2; index += 1) {
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await page.locator('.site-footer a[data-tour-view="about"]').click();
    await expect(page).toHaveURL(/\?standalone#about$/);
    await expect(page.locator('#site-title')).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  }
  await page.reload();
  await expect(tour(page)).toBeVisible();
  await expect(page.locator('#site-title')).toBeFocused();
  await expect(page).toHaveURL(/\?standalone#about$/);
});

test('the Markdown move demo toggles its own ticket without changing the editable sample', async ({ page }) => {
  await page.goto('/?standalone#about');
  const markdown = await page.locator('.md-card pre').textContent();
  expect(markdown).toContain('\n\n- [ ] AO-007');
  expect(markdown).toContain('\n\n## Done');
  await expect(page.locator('#md-doing')).toContainText('AO-007');
  await expect(page.locator('#md-done')).toContainText('empty');
  await page.locator('#md-move').click();
  await expect(page.locator('#md-done')).toContainText('AO-007');
  await expect(page.locator('#md-check')).toHaveText('[x]');
  await expect(page.locator('#md-status')).toHaveText('Ticket in Done');
  await expect(page.locator('#md-move')).toHaveText('Move back to Doing');
  await expect(page.locator('#md-move use')).toHaveAttribute('href', '#start-doing');
  await expect(page.locator('#md-doing')).toContainText('empty');
  await expect(page.locator('#md-empty')).toBeVisible();
  await page.locator('#md-move').click();
  await expect(page.locator('#md-doing')).toContainText('AO-007');
  await expect(page.locator('#md-check')).toHaveText('[ ]');
  await expect(page.locator('#md-status')).toHaveText('Ticket in Doing');
  await expect(page.locator('#md-empty')).toBeVisible();
  await page.locator('#md-move').click();
  await page.locator('#tourHeroSample').click();
  await expect(page.locator('.card-list[data-column="doing"] [data-card-id="AO-007"]')).toBeVisible();
  await expect(page.locator('.card-list[data-column="done"] [data-card-id="AO-007"]')).toHaveCount(0);
  await expect(page.locator('#sampleReturnLabel')).toHaveText('Return to product tour');
  await page.locator('#sampleReturn').click();
  await expect(tour(page)).toBeVisible();
  await expect(page.locator('#md-check')).toHaveText('[x]');
});

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`scrolled tour calls open at the workspace top with reachable focus at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/pwa/about/');
    await expect(tour(page)).toBeVisible();
    for (const [mode, target] of [['card', '#boardView'], ['flow', '#studioCanvas'], ['stats', '#analyticsView']]) {
      await page.locator(`[data-demo="${mode}"]`).click();
      await page.locator('#tour-action').scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
      await page.locator('#tour-action').click();
      await expect(page.locator(target)).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
      const focus = await page.evaluate(() => {
        const element = document.activeElement;
        const rect = element.getBoundingClientRect();
        return {
          inPage: element !== document.body && Boolean(element.getClientRects().length),
          top: rect.top,
          bottom: rect.bottom,
          viewport: window.innerHeight,
        };
      });
      expect(focus.inPage).toBe(true);
      expect(focus.top).toBeGreaterThanOrEqual(0);
      expect(focus.bottom).toBeLessThanOrEqual(focus.viewport);
      const header = await page.locator('#startHeader').boundingBox();
      expect(header.y).toBe(0);
      await page.goBack();
      await expect(tour(page)).toBeVisible();
    }
    await page.locator('[data-demo="card"]').click();
    await page.locator('#tour-action').scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
    await page.locator('#startOpenApp').click();
    await expect(page.locator('#startHome')).toBeVisible();
    await expect(page.locator('#startWelcome')).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  });
}

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`the tour preserves the reference layout and artwork at ${width}x${height} in both themes`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/?standalone#about');
    await expect(tour(page)).toBeVisible();
    const header = await page.locator('#startHeader').boundingBox();
    const hero = await page.locator('.site-hero').boundingBox();
    const art = await page.locator('.hero-art').boundingBox();
    const title = await page.locator('#site-title').boundingBox();
    expect(header.height).toBe(width === 1440 ? 76 : 65);
    expect(hero.width).toBe(width === 1440 ? 1240 : 351);
    expect(art.width).toBeGreaterThan(width === 1440 ? 690 : 345);
    expect(art.width).toBeLessThan(width === 1440 ? 700 : 355);
    if (width === 1440) {
      expect(title.x).toBe(100);
      expect(art.x).toBeGreaterThan(640);
      expect(art.y).toBeGreaterThan(155);
    } else {
      expect(title.x).toBeGreaterThan(19);
      expect(art.x).toBeCloseTo(19.5, 0);
      expect(art.y).toBeGreaterThan(480);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    for (const [theme, paper, ink] of [
      ['light', 'rgb(255, 255, 255)', 'oklch(0.215 0.026 290)'],
      ['dark', 'oklch(0.182 0.014 290)', 'oklch(0.955 0.007 290)'],
    ]) {
      if (theme === 'dark') await page.locator('#startThemeButton').click();
      await expect(page.locator('body')).toHaveCSS('background-color', paper);
      await expect(page.locator('#site-title')).toHaveCSS('color', ink);
      await expect(page.locator('#marketing')).toHaveCSS('font-family', /Schibsted/);
      await expect(page.locator('#hero-art svg')).toHaveCSS('display', 'block');
      await expect(page.locator('#startOpenApp')).toBeVisible();
      await expect(page.locator('#startOpenApp')).toHaveCSS('text-decoration-line', 'none');
      if (width === 390) await expect(page.locator('#site-links')).toBeHidden();
      await expect(page.locator('#tour-action')).toHaveCSS('scroll-margin-bottom', /[0-9]+px/);
    }
  });
}

test('the hosted about shell and legacy hash are available directly and offline with a distinct canonical', async ({ page, context }) => {
  await page.goto('/pwa/about/');
  await expect(tour(page)).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://ledgerboard.app/about/');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '../manifest.webmanifest');
  await page.reload();
  await expect(tour(page)).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(tour(page)).toBeVisible();
  await page.goto('/pwa/about/index.html');
  await expect(page).toHaveURL(/\/pwa\/about\/$/);
  await expect(tour(page)).toBeVisible();
  await page.goto('/pwa/about/#files');
  await expect(page.locator('#files')).toBeFocused();
  await page.locator('#md-move').scrollIntoViewIfNeeded();
  const pointer = await page.locator('#md-move').evaluate((button) => {
    button.scrollIntoView({ block: 'end', behavior: 'instant' });
    const rect = button.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return button.contains(hit);
  });
  expect(pointer).toBe(true);
  await page.locator('#md-move').click();
  await expect(page.locator('#md-check')).toHaveText('[x]');
  await page.goto('/pwa/#about');
  await expect(tour(page)).toBeVisible();
  await expect(page).toHaveURL(/\/pwa\/about\/$/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://ledgerboard.app/about/');
  await page.goto('/pwa/diagram/');
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://ledgerboard.app/diagram/');
  await page.goto('/pwa/');
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://ledgerboard.app/');
});

test('Back to top scrolls and focuses on every selection, including on mobile with notices', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/pwa/about/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await context.setOffline(true);
  await expect(page.locator('#ledgerboardOfflineNotice')).toBeVisible();
  const top = page.locator('.site-footer a[data-tour-view="about"]');
  for (let index = 0; index < 2; index += 1) {
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    const reachable = await page.locator('#tourBuildButton').evaluate((button) => {
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return button.contains(hit);
    });
    expect(reachable).toBe(true);
    await top.click();
    await expect(page).toHaveURL(/\/pwa\/about\/$/);
    await expect(page.locator('#site-title')).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  }
  await page.setViewportSize({ width: 320, height: 844 });
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  const footer = await page.locator('.site-footer .row.site-wrap').evaluate((wrap) => {
    const logo = wrap.querySelector('.brand svg').getBoundingClientRect();
    const build = wrap.querySelector('#tourBuildButton').getBoundingClientRect();
    const back = wrap.querySelector('[data-tour-view="about"]').getBoundingClientRect();
    const hit = document.elementFromPoint(build.left + build.width / 2, build.top + build.height / 2);
    return { buildLeft: build.left, logoRight: logo.right, buildRight: build.right, backTop: back.top, buildBottom: build.bottom, reachable: wrap.querySelector('#tourBuildButton').contains(hit) };
  });
  expect(footer.buildLeft).toBeGreaterThan(footer.logoRight + 75);
  expect(footer.buildRight).toBeLessThanOrEqual(305);
  expect(footer.backTop).toBeGreaterThan(footer.buildBottom);
  expect(footer.reachable).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
