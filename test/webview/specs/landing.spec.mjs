import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { quickAdd, returnFromSample, slowProcessor } from './helpers.mjs';
import { drawRectangle } from './studio-persistence-helpers.mjs';

const landing = (page) => page.locator('#startHome');
const hero = (page) => page.locator('#landingHero');
const board = (page) => page.locator('#landingBoard');
const files = (page) => page.locator('#landingFiles');
const theme = (page) => page.locator('#startThemeButton');

async function open(page, address = '/?standalone') {
  await page.goto(address);
  await expect(landing(page)).toBeVisible();
}

async function selectTheme(page, color) {
  if ((await theme(page).getAttribute('aria-pressed') === 'true') !== (color === 'dark')) await theme(page).click();
  await expect(theme(page)).toHaveAttribute('aria-pressed', String(color === 'dark'));
}

async function move(page, scope, id, column) {
  const card = scope.locator(`[data-demo-card-id="${id}"]`);
  await card.focus();
  await page.keyboard.press(column === 'done' ? 'Alt+ArrowRight' : 'Alt+ArrowLeft');
  await expect(scope.locator(`[data-column="${column}"] [data-demo-card-id="${id}"]`)).toBeVisible();
}

async function holdProjectCreation(page, armOnStore = null) {
  await page.addInitScript((armOnStore) => {
    const held = window.__firstTicketStore = { calls: [], updates: [], activations: [], activeCalls: [], saves: [], events: [], messages: [], armed: false, mode: 'create', target: null, store: null, delay: false, armOnStore };
    let storage;
    held.arm = (mode = 'create', target = null) => { held.armed = true; held.mode = mode; held.target = target; if (mode === 'save') held.events = []; };
    held.delayMessages = () => { held.delay = true; };
    held.releaseMessages = () => {
      held.delay = false;
      for (const event of held.messages.splice(0)) dispatch(event);
    };
    held.release = (index, fail = false, kind = 'create') => {
      const gate = (kind === 'board' ? held.updates : kind === 'activate' ? held.activations : kind === 'active' ? held.activeCalls : kind === 'save' ? held.saves : held.calls)[index];
      if (!gate) return;
      if (fail) gate.reject(new Error('Project creation was interrupted.'));
      else gate.resolve();
    };
    held.projects = async () => (await held.store.list()).map(({ id, kind }) => ({ id, kind }));
    const dispatch = window.dispatchEvent.bind(window);
    window.dispatchEvent = (event) => {
      if (held.delay && event instanceof MessageEvent && ['projectCleared', 'projectState', 'load'].includes(event.data?.type)) {
        held.messages.push(event);
        return true;
      }
      return dispatch(event);
    };
    function gate(list) {
      const entry = {};
      entry.promise = new Promise((resolve, reject) => { entry.resolve = resolve; entry.reject = reject; });
      list.push(entry);
      return entry.promise;
    }
    Object.defineProperty(window, 'LedgerBoardProjectStorage', {
      configurable: true,
      get: () => storage,
      set(value) {
        storage = {
          ...value,
          createStore(...args) {
            const store = value.createStore(...args);
            held.store = store;
            if (held.armOnStore) {
              held.arm(held.armOnStore);
              held.armOnStore = null;
            }
            return {
              ...store,
              get persistent() { return store.persistent; },
              async create(...parameters) {
                if (held.armed && held.mode === 'save') held.events.push(`create:${parameters[0].kind}`);
                if (held.armed && held.mode === 'create') await gate(held.calls);
                return store.create(...parameters);
              },
              async update(id, changes) {
                if (held.armed && held.mode === 'board' && changes.kind === 'board') await gate(held.updates);
                return store.update(id, changes);
              },
              async activate(id) {
                if (held.armed && held.mode === 'activate') await gate(held.activations);
                return store.activate(id);
              },
              async active() {
                if (held.armed && held.mode === 'active' && !held.activeCalls.length) await gate(held.activeCalls);
                return store.active();
              },
              async board(id, plan) {
                if (held.armed && held.mode === 'save' && id === held.target) await gate(held.saves);
                const result = await store.board(id, plan);
                if (held.armed && held.mode === 'save' && id === held.target) held.events.push(`save:${id}`);
                return result;
              },
            };
          },
        };
      },
    });
  }, armOnStore);
}

async function projectCreationCalls(page) {
  return page.evaluate(() => window.__firstTicketStore.calls.length);
}

async function projectBoardUpdates(page) {
  return page.evaluate(() => window.__firstTicketStore.updates.length);
}

async function projectActivations(page) {
  return page.evaluate(() => window.__firstTicketStore.activations.length);
}

async function activeProjectReads(page) {
  return page.evaluate(() => window.__firstTicketStore.activeCalls.length);
}

async function heldProjectSaves(page) {
  return page.evaluate(() => window.__firstTicketStore.saves.length);
}

async function releaseProjectCreation(page, index = 0, fail = false) {
  await page.evaluate(({ index, fail }) => window.__firstTicketStore.release(index, fail), { index, fail });
}

async function releaseProjectBoardUpdate(page, index = 0) {
  await page.evaluate((index) => window.__firstTicketStore.release(index, false, 'board'), index);
}

async function releaseProjectActivation(page, index = 0) {
  await page.evaluate((index) => window.__firstTicketStore.release(index, false, 'activate'), index);
}

async function releaseActiveProjectRead(page) {
  await page.evaluate(() => window.__firstTicketStore.release(0, false, 'active'));
}

async function releaseProjectSave(page) {
  await page.evaluate(() => window.__firstTicketStore.release(0, false, 'save'));
}

async function projects(page) {
  return page.evaluate(() => window.__firstTicketStore.projects());
}

async function savedProjectTicket(page, id) {
  return page.evaluate(async (id) => window.__firstTicketStore.store.read(id, 'BOARD.md'), id);
}

test('the landing page is the site entry and shares its heading, actions and aliases', async ({ page }) => {
  await open(page, '/pwa/');
  await expect(page).toHaveTitle('LedgerBoard · Put the diagram on the ticket.');
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /Kanban board.*diagram/i);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', /Put the diagram on the ticket/);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Put the diagram on the ticket.');
  await expect(landing(page).getByRole('link', { name: 'Try the sample board' })).toBeVisible();
  await expect(landing(page).getByRole('link', { name: 'Get it for VS Code', exact: true })).toHaveAttribute('href', 'https://marketplace.visualstudio.com/items?itemName=ricky-g.ledgerboard');
  await expect(landing(page).getByText('Free and open source. No account.')).toBeVisible();
  await expect(landing(page).getByRole('button', { name: 'New board' })).toBeVisible();
  await expect(landing(page).getByRole('button', { name: 'New diagram' })).toBeVisible();
  await expect(landing(page).getByRole('button', { name: 'open your own' })).toBeVisible();
  await page.locator('#landingOpenMenuButton').click();
  const chooser = page.getByRole('dialog', { name: 'Open a project' });
  await expect(chooser).toBeVisible();
  await expect(chooser.getByRole('button', { name: /This computer/ })).toBeVisible();
  await expect(chooser.getByRole('button', { name: /OneDrive/ }).first()).toBeVisible();
  await expect(chooser.getByRole('button', { name: /GitHub/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#landingOpenMenuButton')).toBeFocused();
  await expect(page.locator('#appShell')).toBeHidden();
  await expect(page.locator('#marketing')).toHaveCount(0);
  await expect(page.locator('#start-flow-art')).toHaveCount(0);

  await page.goto('/pwa/about/');
  await expect(landing(page)).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://ledgerboard.app/');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '../manifest.webmanifest');
  await page.goto('/pwa/about/index.html');
  await expect(page).toHaveURL(/\/pwa\/about\/$/);
  await expect(landing(page)).toBeVisible();
  for (const [hash, id] of [['about', 'startWelcome'], ['tour', 'tour'], ['files', 'files'], ['faq', 'faq'], ['together', 'together'], ['home', 'startWelcome']]) {
    await page.goto(`/pwa/#${hash}`);
    await expect(page.locator(`#${id}`)).toBeFocused();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://ledgerboard.app/');
  }
  await page.goto('/pwa/diagram/');
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://ledgerboard.app/diagram/');
});

test('landing pictures place every symbol in its complete, centred viewBox in both themes', async ({ page }) => {
  for (const width of [390, 768, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const color of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: color });
      await open(page);
      const pictures = await page.locator('#startHome svg[data-landing-art]').evaluateAll((svgs) => svgs.map((svg) => ({
        id: svg.dataset.landingArt,
        viewBox: svg.getAttribute('viewBox'),
        uses: [...svg.querySelectorAll('use')].map((use) => {
          const symbol = document.getElementById(use.getAttribute('href').slice(1));
          return { symbol: symbol?.getAttribute('viewBox'), x: use.getAttribute('x'), y: use.getAttribute('y'),
            width: use.getAttribute('width'), height: use.getAttribute('height'), records: symbol?.children.length };
        }),
      })));
      expect(pictures.length).toBeGreaterThan(10);
      for (const { id, viewBox, uses } of pictures) {
        const [x, y, width, height] = viewBox.split(' ');
        for (const use of uses) {
          expect(use, `${id} at ${width}px ${color}`).toMatchObject({ symbol: viewBox, x, y, width, height });
          expect(use.records, `${id} has drawing records`).toBeGreaterThan(0);
        }
      }
    }
  }
});

test('the first picture uses real cards and links and moves by pointer and keyboard without fighting the visitor', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await expect(hero(page)).toBeVisible();
  await expect(board(page).locator('.landing-column')).toHaveCount(3);
  await expect(board(page).locator('.landing-card')).toHaveCount(7);
  await expect(board(page).locator('[data-demo-card-id="AO-006"] .card-description')).toHaveText('Show a confirmation after each successful submission.');
  await expect(board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-007"]) .card-linked-preview')).toHaveCount(1);
  await expect(board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-004"]) .diagram-picture-art')).toHaveAttribute('data-thumb', 'drawing');
  await expect(board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-006"]) .card-linked-preview')).toHaveCount(0);
  const tray = page.locator('#landingTray');
  await expect(tray.locator('[data-landing-diagram]')).toHaveCount(3);
  const source = tray.locator('[data-landing-diagram="signup-flow"]');
  await expect(source).toHaveAccessibleDescription(/Alt \+ Left or Right/);
  await expect(source.locator('[data-landing-tray-link]')).toBeHidden();
  await source.focus();
  await page.keyboard.press('Enter');
  const target = board(page).locator('[data-demo-card-id="AO-006"]');
  await target.focus();
  await page.keyboard.press('Enter');
  await expect(board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-006"]) .card-linked-preview')).toBeVisible();
  await expect(board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-006"]) .diagram-picture-art')).toHaveAttribute('data-thumb', 'drawing');
  await expect(source.locator('[data-landing-tray-link]')).toHaveText('On AO-006');
  await expect(source.locator('[data-landing-tray-link]')).toBeVisible();
  await expect.poll(() => board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-006"])').evaluate((shell) => {
    const art = shell.querySelector('.card-demo-picture');
    const space = shell.querySelector('.card-linked-space');
    const action = shell.querySelector('.card-linked-preview');
    const description = shell.querySelector('.card-description');
    const card = shell.querySelector('.landing-card');
    const stage = document.querySelector('#landingStage');
    return { gap: art.getBoundingClientRect().top - space.getBoundingClientRect().top,
      clear: description.getBoundingClientRect().top - action.getBoundingClientRect().bottom,
      bottom: stage.getBoundingClientRect().bottom - card.getBoundingClientRect().bottom };
  })).toMatchObject({ gap: 0, clear: expect.any(Number), bottom: expect.any(Number) });
  const geometry = await board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-006"])').evaluate((shell) => ({
    clear: shell.querySelector('.card-description').getBoundingClientRect().top - shell.querySelector('.card-linked-preview').getBoundingClientRect().bottom,
    bottom: document.querySelector('#landingStage').getBoundingClientRect().bottom - shell.querySelector('.landing-card').getBoundingClientRect().bottom,
  }));
  expect(geometry.clear).toBeGreaterThanOrEqual(0);
  expect(geometry.bottom).toBeGreaterThanOrEqual(8);
  await target.focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(board(page).locator('[data-column="next"] [data-demo-card-id="AO-006"]')).toBeVisible();
  await page.keyboard.press('Alt+ArrowRight');
  await expect(board(page).locator('[data-column="doing"] [data-demo-card-id="AO-006"]')).toBeVisible();
  await expect(page.locator('#landingAnnouncement')).toContainText('AO-006');
  await page.keyboard.press('Escape');
  await expect(board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-006"]) .card-linked-preview')).toHaveCount(1);
  await page.reload();
  await expect(board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-006"]) .card-linked-preview')).toHaveCount(0);
  await expect(source.locator('[data-landing-tray-link]')).toBeHidden();
  await page.evaluate(() => {
    const source = document.querySelector('#landingTray [data-landing-diagram="site-map"]');
    const target = document.querySelector('#landingBoard [data-demo-card-id="AO-006"]');
    const transfer = new DataTransfer();
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await expect(board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-006"]) .card-linked-preview')).toContainText('Site map');
});

test('a link clears both selections and pressing a selected ticket again clears it', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const ticket = board(page).locator('[data-demo-card-id="AO-009"]');
  const site = page.locator('#landingTray [data-landing-diagram="site-map"]');
  const newsletter = page.locator('#landingTray [data-landing-diagram="newsletter-on-aws"]');
  const preview = board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-009"]) .card-linked-preview');
  await ticket.click();
  await expect(ticket).toHaveClass(/is-selected/);
  await site.click();
  await expect(preview).toContainText('Site map');
  await expect(ticket).not.toHaveClass(/is-selected/);
  await expect(site).toHaveAttribute('aria-pressed', 'false');
  await newsletter.click();
  await expect(newsletter).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toContainText('Site map');
  await ticket.locator('h3').click();
  await expect(preview).toContainText('Newsletter on AWS');
  await expect(ticket).not.toHaveClass(/is-selected/);
  await expect(newsletter).toHaveAttribute('aria-pressed', 'false');
  const other = board(page).locator('[data-demo-card-id="AO-010"]');
  await other.click();
  await expect(other).toHaveClass(/is-selected/);
  await other.click();
  await expect(other).not.toHaveClass(/is-selected/);
});

test('tickets drop at the board insertion line in both examples and update the real Markdown order', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  for (const [scope, column, id, before] of [[board(page), 'next', 'AO-011', 'AO-009'], [files(page), 'doing', 'AO-006', 'AO-007']]) {
    const source = scope.locator(`[data-demo-card-id="${id}"]`);
    const target = scope.locator(`[data-demo-card-id="${before}"]`);
    await source.scrollIntoViewIfNeeded();
    await target.scrollIntoViewIfNeeded();
    const from = await source.boundingBox();
    const to = await target.boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + 15);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + 3, { steps: 8 });
    const indicator = scope.locator('.drop-indicator');
    await expect(indicator).toHaveCount(1);
    await expect(indicator).toHaveAttribute('data-drop-index', '0');
    await expect(indicator.locator('.drop-indicator-label')).toHaveText('Drop ticket here');
    await page.mouse.up();
    await expect(page.locator('#landingAnnouncement')).toContainText(`${id} moved to`);
    await expect(scope.locator(`[data-column="${column}"] .landing-card`).first()).toHaveAttribute('data-demo-card-id', id);
    await expect(indicator).toHaveCount(0);
  }
  const text = await page.locator('#landingFileText').textContent();
  expect(text.indexOf('AO-006')).toBeLessThan(text.indexOf('AO-007'));
});

test('the tray tells touch visitors to tap instead of drag', async ({ browser, page }) => {
  await open(page);
  await expect(page.locator('#landingTrayHint .landing-pointer')).toBeVisible();
  await expect(page.locator('#landingTrayHint .landing-touch')).toBeHidden();
  const touch = await browser.newPage({ baseURL: 'http://127.0.0.1:4173', hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  try {
    await open(touch);
    await expect(touch.locator('#landingTrayHint .landing-touch')).toHaveText('Tap one, then a ticket.');
    await expect(touch.locator('#landingTrayHint .landing-touch')).toBeVisible();
    await expect(touch.locator('#landingTrayHint .landing-pointer')).toBeHidden();
  } finally {
    await touch.close();
  }
});

test('the one automatic link runs once and stops on interaction or under reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page);
  await expect(board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-006"]) .card-linked-preview')).toBeVisible({ timeout: 7000 });
  await expect(page.locator('[data-landing-tray-link="signup-flow"]')).toHaveText('On AO-006');
  await expect(page.locator('#landingStage')).toHaveAttribute('data-played', 'true');
  await page.locator('#landingOpenMenuButton').click();
  await page.keyboard.press('Escape');
  await expect(board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-006"]) .card-linked-preview')).toHaveCount(1);
  await page.reload();
  await page.locator('#landingOpenMenuButton').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#landingStage')).toHaveAttribute('data-played', 'true');
  await expect(board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-006"]) .card-linked-preview')).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-006"]) .card-linked-preview')).toHaveCount(0);
});

test('cloud diagrams, real file writers, places and templates remain useful without a board', async ({ page }) => {
  await open(page);
  const canvas = page.locator('#landingCanvas');
  await expect(canvas.locator('svg')).toHaveCount(1);
  await expect(canvas.locator('[data-object-id="api"]')).toHaveCount(1);
  const frame = canvas.locator('[data-object-id="all"] text');
  await expect(frame).toHaveAttribute('text-anchor', 'start');
  const inset = await frame.evaluate((node) => {
    const [, x, y] = node.parentElement.querySelector('g[transform]').getAttribute('transform').match(/translate\(([-\d.]+) ([-\d.]+)\)/);
    return [Number(node.getAttribute('x')) - Number(x), Number(node.getAttribute('y')) - Number(y)];
  });
  expect(inset[0]).toBe(13);
  expect(inset[1]).toBeCloseTo(17.8, 3);
  const gateway = async () => {
    const line = canvas.locator('[data-object-id="gateway-pages"] path.diagram-hit');
    const path = await line.getAttribute('d');
    const points = [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((match) => [Number(match[1]), Number(match[2])]);
    expect(points).toHaveLength(8);
    expect(path.match(/Q/g)).toHaveLength(2);
    expect(points[0][1]).toBe(points[1][1]);
    expect(points[1][1]).toBe(points[2][1]);
    expect(points[2][0]).toBe(points[3][0]);
    expect(points[3][0]).toBe(points[4][0]);
    expect(points[4][0]).toBe(points[5][0]);
    expect(points[5][1]).toBe(points[6][1]);
    expect(points[6][1]).toBe(points[7][1]);
  };
  await gateway();
  await expect(canvas.locator('[data-object-id="net-secrets"] > [stroke="#85808f"][stroke-dasharray="8 5"]')).toHaveCount(1);
  await expect(canvas.locator('[data-object-id="net-monitor"] > [stroke="#85808f"][stroke-dasharray="8 5"]')).toHaveCount(1);
  const object = canvas.locator('[data-object-id="api"]');
  const before = await object.evaluate((node) => node.getBoundingClientRect().x);
  await object.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => object.evaluate((node) => node.getBoundingClientRect().x)).toBeGreaterThan(before);
  await page.locator('[data-landing-cloud="aws"]').click();
  await expect(canvas).toHaveAttribute('data-cloud', 'aws');
  await expect(page.locator('[data-landing-cloud="aws"]')).toBeFocused();
  await expect(canvas.locator('[data-object-id="api"]')).toHaveCount(1);
  await gateway();
  await page.locator('[data-landing-cloud="gcp"]').click();
  await expect(canvas).toHaveAttribute('data-cloud', 'gcp');
  await expect(canvas.locator('[data-object-id="edge"] text tspan')).toHaveText(['Edge', 'Cloud CDN + Armor']);
  await expect(canvas.locator('[data-object-id="mailer"] text tspan')).toHaveText(['Email sender', 'Cloud Run functions']);
  await gateway();
  await page.locator('[data-landing-cloud="flow"]').click();
  await expect(canvas).toHaveAttribute('data-cloud', 'flow');
  await expect(canvas.locator('[data-object-id="ok"]')).toHaveCount(1);
  await page.locator('[data-landing-template="site-map"]').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#studioScene')).toContainText('Features');
  await page.locator('#startHomeLink').click();
  await expect(landing(page)).toBeVisible();

  for (const [place, expected] of [['onedrive', 'OneDrive'], ['github', 'GitHub'], ['computer', 'Documents']]) {
    await page.locator(`[data-landing-place="${place}"]`).click();
    await expect(page.locator('#landingPath')).toContainText(expected);
    if (place === 'github') {
      await expect(page.locator('#landingPlaceNote')).toHaveText('Keep the board, diagrams and their links in a GitHub repository. Sign in when asked; the project saves in one commit after a pause.');
    }
  }
  await expect(page.locator('#landingFolder')).toContainText('BOARD.md');
  await expect(page.locator('#landingFolder')).toContainText('KANBAN-CONFIG.md');
  await expect(page.locator('#landingFolder')).toContainText('KANBAN-HISTORY.md');
  await expect(page.locator('#landingFolder .landing-figure')).toHaveCount(6);
  await expect(page.locator('#landingTemplates button')).toHaveText([
    'Site map', 'Hub and spoke network', 'AKS baseline', 'Three-tier web app', 'Event-driven app', 'Data pipeline',
  ]);

  const text = page.locator('#landingFileText');
  await expect(page.locator('.landing-file-tabs button svg')).toHaveCount(2);
  await expect(text.locator('span').first()).toHaveText('## Doing <!-- ledgerboard-column:doing -->');
  await expect(text).toContainText('## Doing <!-- ledgerboard-column:doing -->');
  await expect(board(page).getByRole('region', { name: 'Doing', exact: true })).toHaveCount(1);
  await expect(files(page).getByRole('region', { name: 'Doing, text example', exact: true })).toHaveCount(1);
  await expect(files(page).locator('.card-linked-preview')).toHaveCount(0);
  await expect(files(page).locator('.card-description')).toHaveCount(0);
  await expect(text).toContainText('- [ ] AO-007');
  await move(page, files(page), 'AO-007', 'done');
  await expect(text).toContainText('- [x] AO-007');
  await expect(text.locator('.is-new')).toContainText('AO-007');
  await move(page, files(page), 'AO-007', 'doing');
  await expect(text).toContainText('- [ ] AO-007');
  await page.locator('[data-landing-file="draw"]').click();
  await expect(text).toContainText('["ledgerdraw",2,');
  await expect(text).toContainText('["page","p1","Page 1"]');
  await expect(text).toContainText('["s","start"');
  await expect(page.locator('#faq details')).toHaveCount(5);
  await expect(page.locator('#faq details').nth(2)).toContainText('Import makes a copy');
  await expect(page.locator('#faq details').nth(3)).toContainText('both can live in the same project');
  await page.locator('#faq summary').first().click();
  await expect(page.locator('#faq details').first()).toHaveAttribute('open', '');
  await expect(page.locator('.landing-footer')).toContainText('MIT licence');
  await expect(page.locator('.landing-footer')).toContainText('Font licences');
  const footer = page.locator('.landing-footer');
  await expect(footer.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', 'https://github.com/LedgerBoardApp/ledgerboard/blob/main/docs/web-privacy.md');
  await expect(footer.getByRole('link', { name: 'Report a problem' })).toHaveAttribute('href', 'https://github.com/LedgerBoardApp/ledgerboard/issues/new/choose');
  for (const name of ['Privacy', 'Report a problem']) {
    await expect(footer.getByRole('link', { name })).toHaveAttribute('target', '_blank');
    await expect(footer.getByRole('link', { name })).toHaveAttribute('rel', 'noopener noreferrer');
  }
  await page.locator('#tourBuildButton').click();
  await expect(page.getByRole('dialog', { name: 'About LedgerBoard' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#tourBuildButton')).toBeFocused();
});

test('a cloud service can be moved with a real mouse drag', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await open(page);
  const canvas = page.locator('#landingCanvas');
  const shape = canvas.locator('[data-object-id="api"]');
  const hit = shape.locator(':scope > rect[pointer-events="all"]');
  await expect(shape).toBeVisible();
  await expect(shape).toHaveAttribute('tabindex', '0');
  await expect(hit).toBeVisible();
  await canvas.scrollIntoViewIfNeeded();
  await hit.hover({ position: { x: 8, y: 8 } });
  const before = await shape.evaluate((node) => node.getBoundingClientRect().x);
  const bounds = await hit.boundingBox();
  await page.mouse.down();
  await page.mouse.move(bounds.x + 8 + 33, bounds.y + 8 + 14, { steps: 7 });
  await page.mouse.up();
  await expect.poll(() => shape.evaluate((node) => node.getBoundingClientRect().x)).toBeGreaterThan(before + 15);
  expect(errors).toEqual([]);
});

test('all four live landing drawings keep rounded right angles when a shape moves with the keyboard', async ({ page }) => {
  await open(page);
  const canvas = page.locator('#landingCanvas');
  for (const [tab, shape, edge] of [['azure', 'api', 'gateway-api'], ['aws', 'api', 'gateway-api'],
    ['gcp', 'api', 'gateway-api'], ['flow', 'ok', 'ok-hello']]) {
    await page.locator(`[data-landing-cloud="${tab}"]`).click();
    const node = canvas.locator(`[data-object-id="${shape}"]`);
    await expect(node).toHaveAttribute('tabindex', '0');
    await node.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await expect(node).toHaveAttribute('data-selected', 'true');
    const path = canvas.locator(`[data-object-id="${edge}"] path.diagram-hit`);
    await expect(path).toHaveAttribute('d', /Q/);
    const points = await path.evaluate((element) => {
      const commands = element.getAttribute('d').match(/[MLQ]|-?[\d.]+/g);
      const pairs = [];
      for (let index = 0; index < commands.length; index += 1) {
        if (/[MLQ]/.test(commands[index])) {
          const end = commands[index] === 'Q' ? index + 3 : index + 1;
          pairs.push([commands[index], Number(commands[end]), Number(commands[end + 1])]);
          index = end + 1;
        }
      }
      return pairs;
    });
    expect(points.some(([command]) => command === 'Q'), `${tab} has rounded corners`).toBe(true);
    for (let index = 1; index < points.length; index += 1) {
      const previous = points[index - 1];
      const current = points[index];
      if (current[0] !== 'L') continue;
      expect(previous[1] === current[1] || previous[2] === current[2], `${tab} has only horizontal or vertical straight sections`).toBe(true);
    }
  }
});

test('touch moves a live cloud shape without turning its lines diagonal', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Real touch dispatch is supplied by Chromium.');
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const canvas = page.locator('#landingCanvas');
  const shape = canvas.locator('[data-object-id="api"]');
  await expect(shape).toHaveAttribute('tabindex', '0');
  await canvas.scrollIntoViewIfNeeded();
  const target = shape.locator(':scope > rect[pointer-events="all"]');
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const x = box.x + 8;
  const y = box.y + 8;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 28, y: y + 18 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await expect(shape).toHaveAttribute('data-selected', 'true');
  await expect(canvas.locator('[data-object-id="gateway-api"] path.diagram-hit')).toHaveAttribute('d', /Q/);
});

test('the first-screen note starts under the first button and commas have no extra gap', async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    const geometry = await page.evaluate(() => {
      const sample = document.querySelector('#landingSample').getBoundingClientRect();
      const fine = document.querySelector('.landing-fine').getBoundingClientRect();
      const board = document.querySelector('#startNewBoardButton');
      const comma = document.createRange();
      comma.setStart(board.nextSibling, 0);
      comma.setEnd(board.nextSibling, 1);
      const entry = document.querySelector('.landing-entry > span').getBoundingClientRect();
      const stage = document.querySelector('#landingStage').getBoundingClientRect();
      return { fine: fine.left - sample.left, comma: comma.getBoundingClientRect().left - board.getBoundingClientRect().right, gap: stage.top - entry.bottom };
    });
    expect(geometry.fine).toBe(0);
    expect(Math.abs(geometry.comma)).toBeLessThanOrEqual(1);
    expect(geometry.gap).toBeGreaterThanOrEqual(22);
    expect(geometry.gap).toBeLessThanOrEqual(30);
  }
});

test('the FAQ stays small near the footer', async ({ page }) => {
  for (const [width, max] of [[390, 380], [1280, 340]]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    const height = await page.locator('#faq').evaluate((node) => node.getBoundingClientRect().height);
    expect(height).toBeLessThanOrEqual(max);
  }
});

test('the tablet keeps three readable columns and the tray below them', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await open(page);
  const geometry = await page.evaluate(() => {
    const columns = [...document.querySelectorAll('#landingBoard .landing-column')].map((node) => node.getBoundingClientRect());
    const tray = document.querySelector('.landing-stage-diagrams').getBoundingClientRect();
    return { widths: columns.map((column) => column.width), bottom: Math.max(...columns.map((column) => column.bottom)), tray: tray.top };
  });
  expect(geometry.widths).toHaveLength(3);
  for (const width of geometry.widths) expect(width).toBeGreaterThanOrEqual(210);
  expect(geometry.tray).toBeGreaterThanOrEqual(geometry.bottom);
});

test('the phone shows the complete starter names without truncation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const title = page.locator('#landingTemplates [data-landing-template="company-network"] strong');
  await expect(title).toHaveText('Hub and spoke network');
  const geometry = await title.evaluate((node) => ({ width: node.clientWidth, content: node.scrollWidth, wrap: getComputedStyle(node).whiteSpace }));
  expect(geometry.wrap).toBe('normal');
  expect(geometry.content).toBeLessThanOrEqual(geometry.width);
});

test('small pictures keep their connector and outline floors in every surface', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const targets = [
    ['#landingBoard .kanban-card-shell:has([data-demo-card-id="AO-007"]) .card-demo-picture', 'start-ready', 'start'],
    ['#landingTray [data-diagram-file="signup-flow"]', 'form-email', 'form'],
    ['#landingTemplates [data-diagram-file="site-map"]', 'home-features', 'home'],
    ['#landingFigures [data-diagram-file="launch-flow"]', 'start-ready', 'start'],
  ];
  for (const [host, edge, shape] of targets) {
    const art = page.locator(host);
    await expect(art).toHaveAttribute('data-thumb', 'drawing');
    const stroke = await art.evaluate((node, { edge, shape }) => {
      const hidden = document.documentElement.classList.contains('dark') ? 'landing-art-light' : 'landing-art-dark';
      const use = [...node.querySelectorAll('use[href^="#landing-art-"]')].find((item) => !item.classList.contains(hidden));
      const source = use ? document.querySelector(use.getAttribute('href')) : node;
      const connector = source.querySelector(`[data-object-id="${edge}"] polyline, [data-object-id="${edge}"] path`);
      const outline = source.querySelector(`[data-object-id="${shape}"] rect, [data-object-id="${shape}"] path`);
      return [connector, outline].map((item) => ({
        width: parseFloat(getComputedStyle(item).strokeWidth), vector: getComputedStyle(item).vectorEffect,
      }));
    }, { edge, shape });
    expect(stroke[0].width).toBeGreaterThanOrEqual(1.2);
    expect(stroke[1].width).toBeGreaterThanOrEqual(1);
    expect(stroke.map(({ vector }) => vector)).toEqual(['non-scaling-stroke', 'non-scaling-stroke']);
  }
});

test('compact service icons stay readable and dark drawings put a tile behind them', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await open(page);
  await selectTheme(page, 'dark');
  const canvas = page.locator('#landingCanvas [data-object-id="api"]');
  const picture = page.locator('#landingFigures [data-diagram-file="hosting-on-azure"]');
  await expect(canvas.locator('[data-icon-tile]')).toHaveCount(1);
  await expect(canvas.locator('[data-icon-tile]')).toHaveCSS('fill', 'oklch(0.985 0.003 290)');
  await picture.scrollIntoViewIfNeeded();
  await expect(picture).toHaveAttribute('data-thumb', 'drawing');
  await expect(picture.locator('[data-object-id="api"] [data-icon-tile]')).toHaveCount(1);
  await expect(picture.locator('[data-object-id="api"] text')).toHaveCount(0);
  await expect(picture.locator('[data-object-id="api"] path[transform]').first()).toHaveAttribute('transform', /scale\(1\.4\)/);
  await expect(picture.locator('[data-object-id="api"] path[transform]').first()).not.toHaveAttribute('vector-effect');
  await expect(picture.locator('[data-object-id="api"] path[transform]').first()).toHaveAttribute('stroke-width', '2.6');
  await page.locator('#startThemeButton').click();
  await expect(canvas.locator('[data-icon-tile]')).toHaveCount(0);
  await picture.scrollIntoViewIfNeeded();
  await expect(picture.locator('[data-object-id="api"] [data-icon-tile]')).toHaveCount(0);
});

test('the hero and plain-text cards retain the board surfaces in both themes', async ({ page }) => {
  for (const color of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: color, reducedMotion: 'reduce' });
    await open(page);
    await selectTheme(page, color);
    await expect(page.locator('#landingCanvas svg')).toHaveCount(1);
    const surfaces = await page.evaluate(() => [...document.querySelectorAll('#landingBoard .landing-card, #landingFilesBoard .landing-card')].map((card) => {
      const style = getComputedStyle(card);
      return { fill: style.backgroundColor, padding: parseFloat(style.paddingLeft), radius: parseFloat(style.borderRadius), gap: parseFloat(getComputedStyle(card.closest('.card-list')).gap) };
    }));
    expect(surfaces.every(({ fill, padding, radius, gap }) => fill !== 'rgba(0, 0, 0, 0)' && padding >= 12 && radius >= 8 && gap >= 8)).toBe(true);
    expect(new Set(surfaces.map(({ fill }) => fill)).size).toBe(1);
    const card = board(page).locator('.kanban-card-shell:has([data-demo-card-id="AO-007"])');
    const picture = await card.locator('.card-demo-picture').boundingBox();
    const button = await card.locator('.landing-card').boundingBox();
    expect(picture.width).toBeGreaterThan(button.width - 34);
  }
});

test('the landing route never loads diagram assets before first paint, and does not send network requests', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => { if (new URL(request.url()).origin !== 'http://127.0.0.1:4173') requests.push(request.url()); });
  await page.addInitScript(() => {
    window.__landingStartup = [];
    const observer = new window.PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__landingStartup.push([entry.name, entry.startTime, entry.detail]);
    });
    observer.observe({ entryTypes: ['mark', 'paint'] });
  });
  await open(page);
  await expect(page.locator('#landingCanvas svg')).toHaveCount(1);
  expect(requests).toEqual([]);
  const marks = await page.evaluate(() => window.__landingStartup);
  expect(marks.find(([name]) => name === 'first-paint')).toBeTruthy();
  expect(marks.find(([name]) => name === 'ledgerboard:landing-diagrams')).toBeTruthy();
  expect(marks.find(([name]) => name === 'first-paint')[1]).toBeLessThanOrEqual(marks.find(([name]) => name === 'ledgerboard:landing-diagrams')[1]);
  expect(marks.find(([name]) => name === 'ledgerboard:landing-diagrams')[2]).toBe(false);
});

for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1280, height: 900 }, { width: 1920, height: 1080 }]) {
  for (const color of ['light', 'dark']) {
    test(`landing has no overflow or accessibility violations at ${viewport.width} in ${color}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: color, reducedMotion: 'reduce' });
      await open(page);
      await selectTheme(page, color);
      await expect(page.locator('#landingCanvas svg')).toHaveCount(1);
      await expect(page.locator('#landingFolder .landing-figure')).toHaveCount(6);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      const heading = await page.locator('#startWelcome').boundingBox();
      expect(heading.x).toBeGreaterThanOrEqual(12);
      expect(heading.width).toBeLessThanOrEqual(viewport.width - 24);
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(results.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }))).toEqual([]);
    });
  }
}

test('sample and returning to the landing page preserve the real workspace', async ({ page }) => {
  await open(page);
  await page.locator('#landingSample').click();
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  await returnFromSample(page);
  await expect(landing(page)).toBeVisible();
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await expect(page.locator('#boardActionsToggle')).toBeEnabled();
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startContinue')).toContainText('Continue Untitled project');
  await expect(page.locator('#landingSample')).toHaveText('Try the sample board');
  await page.locator('#startContinue').click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await expect(page.locator('#boardActionsToggle')).toBeEnabled();
});

test('the hosted landing alias, PWA assets and legacy anchors remain available offline', async ({ page, context }) => {
  const requests = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname.endsWith('/manifest.webmanifest') || url.pathname.endsWith('/sw.js')) requests.push(url.pathname);
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, '/pwa/#about');
  await expect(page).toHaveURL(/\/pwa\/#about$/);
  await expect(page.locator('#startWelcome')).toBeFocused();
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', './manifest.webmanifest');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', /^data:image\/png;base64,/);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.goto('/pwa/about/');
  await expect(landing(page)).toBeVisible();
  await expect(page.locator('#startWelcome')).toBeFocused();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://ledgerboard.app/');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '../manifest.webmanifest');
  await expect.poll(() => page.locator('link[rel="manifest"]').evaluate((link) => new URL(link.href).pathname))
    .toBe('/pwa/manifest.webmanifest');
  expect(requests.some((path) => path === '/pwa/about/sw.js' || path === '/pwa/about/manifest.webmanifest')).toBe(false);
  await context.setOffline(true);
  await page.reload();
  await expect(landing(page)).toBeVisible();
  await expect(page.locator('#ledgerboardOfflineNotice')).toBeVisible();
  await page.goto('/pwa/about/index.html');
  await expect(page).toHaveURL(/\/pwa\/about\/$/);
  await page.goto('/pwa/about/#files');
  await expect(page.locator('#files')).toBeFocused();
  await move(page, files(page), 'AO-007', 'done');
  await expect(page.locator('#landingFileText')).toContainText('- [x] AO-007');
  await page.goto('/pwa/#faq');
  await expect(page.locator('#faq')).toBeFocused();
  await page.locator('#faq summary').nth(3).click();
  await page.locator('#faq').getByRole('link', { name: 'Open the diagram editor' }).click();
  await expect(page.locator('#diagramsView')).toBeVisible();
  await context.setOffline(false);
});

test('landing preserves a real board and diagram across the sample and Back/Forward', async ({ page }) => {
  await slowProcessor(page);
  await open(page);
  await page.locator('#startNewBoardButton').click();
  await quickAdd(page, 'Draft that belongs to this tab');
  await page.locator('#startHomeLink').click();
  await page.locator('#startNewDiagramButton').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await drawRectangle(page, [0, 0], [120, 60], 'Real diagram draft');
  await page.locator('#startHomeLink').click();
  await page.locator('#landingSample').click();
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  await page.locator('[data-sample-link="AO-007"]').click();
  await expect(page.locator('#studioScene')).toContainText('Ready?');
  await expect(page.locator('#studioScene')).not.toContainText(/Real\s*diagram\s*draft/);
  await page.goBack();
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  await page.goForward();
  await expect(page.locator('#studioScene')).toContainText('Ready?');
  await returnFromSample(page);
  await expect(page.locator('#studioScene')).toContainText(/Real\s*diagram\s*draft/);
  await page.locator('#startBoardLink').click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Draft that belongs to this tab');
});

test('the first ticket survives a column press while a new board is opening', async ({ page }) => {
  await holdProjectCreation(page);
  await open(page);
  await page.evaluate(() => window.__firstTicketStore.arm());
  await page.locator('#startNewBoardButton').click();
  await expect.poll(() => projectCreationCalls(page)).toBe(1);
  await page.getByRole('button', { name: 'Add ticket to Doing' }).click();
  await page.keyboard.type('The first ticket stays');
  await expect(page.locator('#quickAddComposer textarea')).toHaveValue('The first ticket stays');
  await releaseProjectCreation(page);
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await expect(page.locator('#quickAddComposer')).toHaveAttribute('data-column', 'doing');
  await page.keyboard.press('Enter');
  const ticket = page.locator('#column-doing [data-card-id="AO-001"]');
  await expect(ticket).toContainText('The first ticket stays');
  await releaseProjectCreation(page, 1);
  await expect.poll(() => projects(page)).toEqual([expect.objectContaining({ kind: 'board' })]);
  await expect(ticket).toContainText('The first ticket stays');
  expect(await projectCreationCalls(page)).toBe(1);
});

test('repeated New board presses share one project and a queued ticket', async ({ page }) => {
  await holdProjectCreation(page);
  await open(page);
  await page.evaluate(() => window.__firstTicketStore.arm());
  await page.evaluate(() => {
    const button = document.getElementById('startNewBoardButton');
    button.click();
    button.click();
  });
  await expect.poll(() => projectCreationCalls(page)).toBe(1);
  await page.evaluate(() => window.acquireVsCodeApi().postMessage({ type: 'newBoard' }));
  await page.getByRole('button', { name: 'New ticket' }).click();
  await page.keyboard.type('Queued while opening');
  await page.keyboard.press('Enter');
  await releaseProjectCreation(page);
  await expect(page.locator('#column-inbox [data-card-id="AO-001"]')).toContainText('Queued while opening');
  await releaseProjectCreation(page, 1);
  await expect.poll(() => projects(page)).toEqual([expect.objectContaining({ kind: 'board' })]);
  expect(await projectCreationCalls(page)).toBe(1);
});

for (const trigger of ['invitation', 'N']) {
  test(`the ${trigger} opens a ticket while a new board is opening`, async ({ page }) => {
    await holdProjectCreation(page);
    await open(page);
    await page.evaluate(() => window.__firstTicketStore.arm());
    await page.locator('#startNewBoardButton').click();
    await expect.poll(() => projectCreationCalls(page)).toBe(1);
    if (trigger === 'invitation') await page.locator('#column-inbox .draft-first-ticket').click();
    else await page.keyboard.press('n');
    await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
    await page.keyboard.type(`From ${trigger}`);
    await releaseProjectCreation(page);
    await expect(page.locator('#quickAddComposer textarea')).toHaveValue(`From ${trigger}`);
    await page.keyboard.press('Enter');
    await expect(page.locator('#column-inbox [data-card-id="AO-001"]')).toContainText(`From ${trigger}`);
    await expect.poll(() => projects(page)).toEqual([expect.objectContaining({ kind: 'board' })]);
    expect(await projectCreationCalls(page)).toBe(1);
  });
}

test('letters typed immediately after New board are kept in the first column', async ({ page }) => {
  await holdProjectCreation(page);
  await open(page);
  await page.evaluate(() => window.__firstTicketStore.arm());
  await page.locator('#startNewBoardButton').click();
  await expect.poll(() => projectCreationCalls(page)).toBe(1);
  await page.keyboard.type('Typed without waiting');
  await expect(page.locator('#quickAddComposer textarea')).toHaveValue('Typed without waiting');
  await releaseProjectCreation(page);
  await expect(page.locator('#quickAddComposer')).toHaveAttribute('data-column', 'inbox');
  await page.keyboard.press('Enter');
  await expect(page.locator('#column-inbox [data-card-id="AO-001"]')).toContainText('Typed without waiting');
  expect(await projectCreationCalls(page)).toBe(1);
});

test('a diagram project opens its board once even when ticket and project requests overlap', async ({ page }) => {
  await holdProjectCreation(page);
  await open(page);
  await page.locator('#startNewDiagramButton').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect.poll(() => projects(page)).toEqual([expect.objectContaining({ kind: 'diagram' })]);
  const [project] = await projects(page);
  await page.locator('#startBoardLink').click();
  await page.evaluate(() => window.__firstTicketStore.arm('board'));
  await page.getByRole('button', { name: 'Add ticket to Doing' }).click();
  await expect.poll(() => projectBoardUpdates(page)).toBe(1);
  await page.evaluate(() => window.acquireVsCodeApi().postMessage({
    type: 'projectEnsure', kind: 'board', requestId: 'first-ticket-diagram-ensure',
  }));
  await page.keyboard.type('The diagram keeps its project');
  await expect(page.locator('#quickAddComposer textarea')).toHaveValue('The diagram keeps its project');
  await releaseProjectBoardUpdate(page);
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('#column-doing [data-card-id="AO-001"]')).toContainText('The diagram keeps its project');
  await expect.poll(() => projects(page)).toEqual([{ id: project.id, kind: 'board' }]);
  expect(await projectBoardUpdates(page)).toBe(1);
  expect(await projectCreationCalls(page)).toBe(0);
});

for (const origin of ['menu', 'start']) {
  test(`New board immediately replaces the old board and keeps its first ticket in the chosen column (${origin})`, async ({ page }) => {
    await holdProjectCreation(page);
    await open(page);
    await page.locator('#startNewBoardButton').click();
    await quickAdd(page, 'Old board ticket');
    await expect.poll(() => projects(page)).toEqual([expect.objectContaining({ kind: 'board' })]);
    const [old] = await projects(page);
    await expect.poll(() => savedProjectTicket(page, old.id)).toContain('Old board ticket');
    if (origin === 'start') await page.locator('#startHomeLink').click();
    await page.evaluate(() => {
      window.__firstTicketStore.arm();
      window.__firstTicketStore.delayMessages();
    });
    if (origin === 'start') await page.locator('#startNewBoardButton').click();
    else {
      await page.locator('#boardActionsToggle').click();
      await page.locator('#newBoardButton').click();
    }
    await expect.poll(() => projectCreationCalls(page)).toBe(1);
    await expect(page.locator('.kanban-card').filter({ hasText: 'Old board ticket' })).toBeHidden();
    await page.getByRole('button', { name: 'Add ticket to Doing' }).click();
    await page.keyboard.type('New board ticket');
    await page.keyboard.press('Enter');
    await releaseProjectCreation(page);
    await expect.poll(() => projects(page)).toHaveLength(2);
    await page.evaluate(() => window.__firstTicketStore.releaseMessages());
    await expect(page.locator('#column-doing .kanban-card').filter({ hasText: 'New board ticket' })).toHaveCount(1);
    await expect(page.locator('.kanban-card').filter({ hasText: 'Old board ticket' })).toHaveCount(0);
    const records = await projects(page);
    const next = records.find((record) => record.id !== old.id);
    await expect.poll(() => savedProjectTicket(page, next.id)).toContain('New board ticket');
    await expect.poll(() => savedProjectTicket(page, old.id)).not.toContain('New board ticket');
    expect(await savedProjectTicket(page, old.id)).toContain('Old board ticket');
  });
}

test('New board ignores an old project that finishes resuming while it opens', async ({ page, context }) => {
  await holdProjectCreation(page);
  await open(page);
  await page.locator('#startNewBoardButton').click();
  await quickAdd(page, 'The project being resumed');
  const [old] = await projects(page);
  await expect.poll(() => savedProjectTicket(page, old.id)).toContain('The project being resumed');
  const second = await context.newPage();
  await holdProjectCreation(second, 'active');
  await open(second);
  await expect.poll(() => activeProjectReads(second)).toBe(1);
  await second.locator('#startNewBoardButton').click();
  await expect(second.locator('#boardActionsToggle')).toBeDisabled();
  await second.evaluate(() => window.__firstTicketStore.arm());
  await releaseActiveProjectRead(second);
  await expect.poll(() => projectCreationCalls(second)).toBe(1);
  await expect(second.locator('#boardActionsToggle')).toBeDisabled();
  await expect(second.locator('.kanban-card').filter({ hasText: 'The project being resumed' })).toHaveCount(0);
  await releaseProjectCreation(second);
  await expect.poll(() => projects(second)).toHaveLength(2);
  await expect(second.locator('#boardActionsToggle')).toBeEnabled();
  await expect(second.locator('.kanban-card').filter({ hasText: 'The project being resumed' })).toHaveCount(0);
  await quickAdd(second, 'The second project ticket', { column: 'doing' });
  const next = (await projects(second)).find((project) => project.id !== old.id);
  await expect.poll(() => savedProjectTicket(second, next.id)).toContain('The second project ticket');
  expect(await savedProjectTicket(second, old.id)).not.toContain('The second project ticket');
});

test('New board keeps unfinished work on the old board before switching', async ({ page }) => {
  await holdProjectCreation(page);
  await open(page);
  await page.locator('#startNewBoardButton').click();
  await quickAdd(page, 'Already saved');
  const [old] = await projects(page);
  await expect.poll(() => savedProjectTicket(page, old.id)).toContain('Already saved');
  await page.evaluate((id) => window.__firstTicketStore.arm('save', id), old.id);
  await quickAdd(page, 'Still being saved');
  await expect.poll(() => heldProjectSaves(page)).toBe(1);
  await page.locator('#boardActionsToggle').click();
  await page.locator('#newBoardButton').click();
  await expect(page.locator('#column-doing .column-add-button')).toBeVisible();
  await expect(page.locator('#boardActionsToggle')).toBeDisabled();
  await expect(page.locator('.kanban-card').filter({ hasText: 'Still being saved' })).toHaveCount(0);
  expect(await projects(page)).toEqual([old]);
  await releaseProjectSave(page);
  await expect.poll(() => projects(page)).toHaveLength(2);
  await expect.poll(() => savedProjectTicket(page, old.id)).toContain('Still being saved');
  expect(await page.evaluate(() => window.__firstTicketStore.events)).toEqual([`save:${old.id}`, 'create:board']);
  await expect(page.locator('.kanban-card').filter({ hasText: 'Still being saved' })).toHaveCount(0);
  const next = (await projects(page)).find((project) => project.id !== old.id);
  expect(await savedProjectTicket(page, next.id)).not.toContain('Still being saved');
});

test('a failed New board restores the old board and leaves it usable', async ({ page }) => {
  await holdProjectCreation(page);
  await open(page);
  await page.locator('#startNewBoardButton').click();
  await quickAdd(page, 'Still on the old board');
  const [old] = await projects(page);
  await expect.poll(() => savedProjectTicket(page, old.id)).toContain('Still on the old board');
  await page.evaluate(() => {
    window.__firstTicketStore.arm();
    window.__firstTicketStore.delayMessages();
  });
  await page.locator('#boardActionsToggle').click();
  await page.locator('#newBoardButton').click();
  await expect.poll(() => projectCreationCalls(page)).toBe(1);
  await page.getByRole('button', { name: 'Add ticket to Doing' }).click();
  await page.keyboard.type('Not saved to either board');
  await releaseProjectCreation(page, 0, true);
  await expect(page.locator('#statusMessage')).toContainText('Project creation was interrupted.');
  await expect(page.locator('.kanban-card').filter({ hasText: 'Still on the old board' })).toBeVisible();
  await expect(page.locator('#boardView')).toHaveJSProperty('inert', false);
  await expect.poll(() => projects(page)).toEqual([old]);
  expect(await page.evaluate(async () => (await window.__firstTicketStore.store.active()).id)).toBe(old.id);
  await page.evaluate(() => window.__firstTicketStore.releaseMessages());
  await expect(page.locator('.kanban-card').filter({ hasText: 'Still on the old board' })).toBeVisible();
  await page.locator('#boardActionsToggle').click();
  await page.locator('#newBoardButton').click();
  await expect.poll(() => projectCreationCalls(page)).toBe(2);
  await page.getByRole('button', { name: 'Add ticket to Doing' }).click();
  await page.keyboard.type('A fresh attempt');
  await page.keyboard.press('Enter');
  await releaseProjectCreation(page, 1);
  await expect(page.locator('#column-doing .kanban-card').filter({ hasText: 'A fresh attempt' })).toHaveCount(1);
  await expect.poll(() => projects(page)).toHaveLength(2);
  expect(await savedProjectTicket(page, old.id)).not.toContain('A fresh attempt');
});

test('another project leaves the old board visible but inert until it opens', async ({ page }) => {
  await holdProjectCreation(page);
  await open(page);
  await page.locator('#startNewBoardButton').click();
  await quickAdd(page, 'First project ticket');
  const [first] = await projects(page);
  await expect.poll(() => savedProjectTicket(page, first.id)).toContain('First project ticket');
  await page.locator('#startHomeLink').click();
  await page.locator('#startNewBoardButton').click();
  await expect.poll(() => projects(page)).toHaveLength(2);
  const second = (await projects(page)).find((project) => project.id !== first.id);
  await page.evaluate((id) => window.__firstTicketStore.store.update(id, { name: 'Second project' }), second.id);
  await page.locator('#boardActionsToggle').click();
  await page.locator('#connectButton').click();
  const dialog = page.getByRole('dialog', { name: 'Open a project' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /Untitled project/ }).click();
  await expect(page.locator('.kanban-card').filter({ hasText: 'First project ticket' })).toBeVisible();
  await page.locator('#boardActionsToggle').click();
  await page.locator('#connectButton').click();
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.__firstTicketStore.arm('activate'));
  await dialog.getByRole('button', { name: /Second project/ }).click();
  await expect.poll(() => projectActivations(page)).toBe(1);
  await expect(page.locator('#boardView')).toHaveJSProperty('inert', true);
  await expect(page.locator('#boardToolGroup')).toHaveJSProperty('inert', true);
  await expect(page.locator('.kanban-card').filter({ hasText: 'First project ticket' })).toBeVisible();
  await releaseProjectActivation(page);
  await expect(dialog).toBeHidden();
  await expect(page.locator('#boardView')).toHaveJSProperty('inert', false);
  await expect(page.locator('.kanban-card').filter({ hasText: 'First project ticket' })).toHaveCount(0);
  await expect(page.locator('#projectName')).toHaveText('Second project');
});

test('failed board creation allows a fresh attempt without losing typed text', async ({ page }) => {
  await holdProjectCreation(page);
  await open(page);
  await page.evaluate(() => window.__firstTicketStore.arm());
  await page.locator('#startNewBoardButton').click();
  await expect.poll(() => projectCreationCalls(page)).toBe(1);
  await page.getByRole('button', { name: 'Add ticket to Doing' }).click();
  await page.keyboard.type('Still here after retry');
  await expect(page.locator('#quickAddComposer textarea')).toHaveValue('Still here after retry');
  await releaseProjectCreation(page, 0, true);
  await releaseProjectCreation(page, 1, true);
  await expect(page.locator('#welcomeCopy')).toHaveText('Project creation was interrupted.');
  await page.getByRole('button', { name: 'New board', exact: true }).click();
  await expect.poll(() => projectCreationCalls(page)).toBe(2);
  await releaseProjectCreation(page, 1);
  await expect(page.locator('#quickAddComposer')).toHaveAttribute('data-column', 'doing');
  await expect(page.locator('#quickAddComposer textarea')).toHaveValue('Still here after retry');
  await page.keyboard.press('Enter');
  await expect(page.locator('#column-doing [data-card-id="AO-001"]')).toContainText('Still here after retry');
  await expect.poll(() => projects(page)).toEqual([expect.objectContaining({ kind: 'board' })]);
});

test('landing footer returns to the top and focuses the heading repeatedly on phones', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, '/pwa/about/');
  for (let index = 0; index < 2; index += 1) {
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await page.locator('.landing-footer .start-brand').click();
    await expect(page.locator('#startWelcome')).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  }
  await page.reload();
  await expect(page.locator('#startWelcome')).toBeFocused();
});
