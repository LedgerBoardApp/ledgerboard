import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGzip, constants } from 'node:zlib';

import { expect, test } from '@playwright/test';

import { makeZip } from '../../fixtures/project-files.js';
import { createBundle } from '../harness/bundle.mjs';
import { quickAdd, saveNow } from './helpers.mjs';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { createPagesArtifact } = require(join(root, 'scripts', 'pages-site.js'));
const model = require(join(root, 'src', 'webview', 'board-model.js'));
const pages = new Map(createPagesArtifact().map(({ name, content }) => [name, content]));
const media = readFileSync(join(root, 'media', 'index.html'), 'utf8');
const client = readFileSync(join(root, 'test', 'webview', 'harness', 'client.js'), 'utf8');
const nonce = 'ledgerboard-webview-harness';

async function split({ host = false, theme = '', hero = false, demo = false, continuePaint = false, board = false, app = false } = {}) {
  let gate = Promise.withResolvers();
  let sent = false;
  const bundle = JSON.stringify(createBundle(model, 'default')).replaceAll('<', '\\u003c');
  const harness = `<script type="application/json" id="harnessBundle" nonce="${nonce}">${bundle}</script>\n<script nonce="${nonce}">${client.replaceAll('</script', '<\\/script')}</script>`;
  const editor = media.replaceAll('bGVkZ2VyYm9hcmQ', nonce)
    .replace(/<body([^>]*)>/, (_, attributes) => `<body${attributes.replace(/ data-ledgerboard-host="[^"]*"/, '')} data-ledgerboard-host="vscode"${theme ? ` class="vscode-${theme}"` : ''}>`)
    .replace('<!-- LEDGERBOARD_HOST -->', harness);
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const path = url.pathname === '/' ? 'index.html' : `${url.pathname.slice(1)}${url.pathname.endsWith('/') ? 'index.html' : ''}`;
    const asset = host ? (path === 'index.html' ? editor : null) : pages.get(path);
    if (asset === null || asset === undefined) { response.writeHead(404); response.end(); return; }
    if (!path.endsWith('.html')) {
      response.writeHead(200, { 'Content-Type': path.endsWith('.webmanifest') ? 'application/manifest+json' : 'application/javascript' });
      response.end(asset);
      return;
    }
    if (path === '404.html') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(asset);
      return;
    }
    const html = asset.toString();
    const boundary = app ? html.search(/<script nonce="[^"]+" data-ledgerboard-module="app">/)
      : board ? html.lastIndexOf('<style', html.indexOf('.board-symbols{'))
        : hero ? html.indexOf('<div class="landing-entry"')
          : demo ? html.indexOf('<div class="landing-stage"')
            : continuePaint ? html.indexOf('<script nonce=', html.indexOf('id="startResume"'))
              : html.indexOf('</dialog>', html.indexOf('id="projectPlaceDialog"'));
    if (boundary < 0) throw new Error('The split fixture could not find the end of the landing page.');
    const end = hero || demo || continuePaint || board || app ? boundary : boundary + 9;
    const finish = continuePaint ? html.indexOf('</dialog>', html.indexOf('id="projectPlaceDialog"')) + 9 : html.length;
    const first = html.slice(0, end);
    const second = html.slice(end, finish);
    const current = gate;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store' });
    const gzip = createGzip();
    gzip.on('data', (chunk) => response.write(chunk));
    gzip.on('end', () => response.end());
    gzip.write(first);
    gzip.flush(constants.Z_SYNC_FLUSH, () => { sent = true; });
    void current.promise.then(() => gzip.end(second));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    sent: () => sent,
    hold: () => { gate = Promise.withResolvers(); sent = false; },
    release: () => gate.resolve(),
    close: async () => {
      gate.resolve();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function held(page, fixture, path = '') {
  await page.goto(`${fixture.url}${path}`, { waitUntil: 'commit' });
  await expect.poll(fixture.sent).toBe(true);
  await expect(page.locator('#startHome')).toHaveCount(1);
}

async function geometry(page) {
  return page.evaluate(() => Object.fromEntries(['startHeader', 'startWelcome', 'landingSample', 'landingStage', 'tour', 'landingCanvas', 'landingTemplates', 'files', 'landingFolder', 'landingFigures', 'landingFiles', 'landingFilesBoard', 'landingFileText', 'ways', 'faq']
    .map((id) => {
      const rect = document.getElementById(id).getBoundingClientRect();
      return [id, [rect.x, rect.y, rect.width, rect.height]];
    })));
}

async function folder(page) {
  const bundle = createBundle(model, 'default');
  const config = model.parseConfig(bundle.configSource);
  config.workspace.boardTitle = 'Garden plan';
  bundle.configSource = model.serializeConfig(bundle.configSource, config);
  await page.addInitScript((bundle) => {
    Object.defineProperty(navigator, 'serviceWorker', { value: undefined });
    window.FileSystemDirectoryHandle.prototype.queryPermission = async function () {
      if (window.sessionStorage.getItem('ledgerboard-test-hold-folder')) {
        window.__startupGate.reached = true;
        await window.__startupGate.promise;
        window.__startupGate.finished = true;
      }
      return 'granted';
    };
    const getFileHandle = window.FileSystemDirectoryHandle.prototype.getFileHandle;
    window.FileSystemDirectoryHandle.prototype.getFileHandle = function (name, options) {
      if (this.name === 'Folder name' && window.sessionStorage.getItem('ledgerboard-test-folder-away')) {
        return Promise.reject(new window.DOMException('Folder unavailable', 'NotFoundError'));
      }
      return getFileHandle.call(this, name, options);
    };
    const entries = window.FileSystemDirectoryHandle.prototype.entries;
    window.FileSystemDirectoryHandle.prototype.entries = function () {
      if (this.name === 'Folder name' && window.sessionStorage.getItem('ledgerboard-test-folder-away')) {
        return { next: () => Promise.reject(new window.DOMException('Folder unavailable', 'NotFoundError')) };
      }
      return entries.call(this);
    };
    window.showDirectoryPicker = async () => {
      window.sessionStorage.setItem('ledgerboard-test-folder-choosers', String(Number(window.sessionStorage.getItem('ledgerboard-test-folder-choosers') || 0) + 1));
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle('Folder name', { create: true });
      if (!window.sessionStorage.getItem('ledgerboard-test-folder')) {
        for (const [name, source] of Object.entries({ 'BOARD.md': bundle.boardSource, 'KANBAN-CONFIG.md': bundle.configSource, 'KANBAN-HISTORY.md': bundle.historySource })) {
          const handle = await directory.getFileHandle(name, { create: true });
          const writable = await handle.createWritable();
          await writable.write(source);
          await writable.close();
        }
        window.sessionStorage.setItem('ledgerboard-test-folder', 'true');
      }
      return directory;
    };
  }, bundle);
}

async function startupGate(page) {
  await page.addInitScript(() => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    window.__startupGate = { reached: false, finished: false, ready: false, promise: gate, release };
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'entryReady' && event.data.opening === false) window.__startupGate.ready = true;
    });
    let storage;
    Object.defineProperty(window, 'LedgerBoardProjectStorage', {
      configurable: true,
      get() { return storage; },
      set(value) {
        if (!value?.createStore) { storage = value; return; }
        const createStore = value.createStore;
        storage = { ...value, createStore(...args) {
          const store = createStore(...args);
          const hold = async (record) => {
            if (record && window.sessionStorage.getItem('ledgerboard-test-hold-project')) {
              window.__startupGate.reached = true;
              await window.__startupGate.promise;
              window.__startupGate.finished = true;
            }
          };
          return { ...store, get persistent() { return store.persistent; }, async active() {
            const record = await store.active();
            await hold(record);
            return record;
          }, async list(id) {
            const records = await store.list(id);
            if (id) await hold(records[0]);
            return records;
          } };
        } };
      },
    });
  });
}

async function connectFolder(page) {
  await page.locator('#landingOpenMenuButton').click();
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectName')).toHaveText('Garden plan');
}

async function viewport(page, width) {
  await page.setViewportSize({ width, height: 900 });
  await expect.poll(() => page.evaluate(() => [
    window.innerWidth, window.matchMedia('(max-width: 720px)').matches, window.matchMedia('(max-width: 1290px)').matches,
  ])).toEqual([width, width <= 720, width <= 1290]);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function heroButtons(page) {
  return page.evaluate(() => Object.fromEntries([
    ['resume', document.getElementById('startResume')],
    ['sample', document.getElementById('landingSample')],
    ['vscode', document.querySelector('#landingHero a[href*="marketplace"]')],
  ].map(([name, element]) => {
    const rect = element.getBoundingClientRect();
    const precise = (value) => Math.round(value * 1000) / 1000;
    return [name, [rect.x + window.scrollX, rect.y + window.scrollY, rect.width, rect.height].map(precise)];
  })));
}

async function continueControl(page) {
  return page.locator('#startContinue').evaluate((link) => {
    const label = link.querySelector('span');
    const rect = label.getBoundingClientRect();
    return {
      text: label.textContent, href: link.getAttribute('href'),
      icon: [...link.querySelectorAll('use')].find((node) => getComputedStyle(node).display !== 'none')?.getAttribute('href'),
      x: Math.round((rect.x + window.scrollX) * 1000) / 1000,
    };
  });
}

async function demos(page) {
  return page.evaluate(() => {
    const board = (id) => [...document.querySelectorAll(`#${id} .landing-column`)].map((column) => ({
      title: column.querySelector('h2').textContent,
      cards: [...column.querySelectorAll('.landing-card')].map((card) => [card.dataset.demoCardId, card.querySelector('h3').textContent, card.querySelector('.card-priority')?.textContent]),
    }));
    const art = (node) => {
      const svg = node.querySelector('svg');
      const use = svg?.querySelector('use');
      const target = use ? document.querySelector(use.getAttribute('href')) : svg;
      return { viewBox: svg?.getAttribute('viewBox'), paths: target?.querySelectorAll('path').length ?? 0 };
    };
    const tiles = (host, selector) => [...document.querySelectorAll(`#${host} ${selector}`)].map((node) => ({
      id: node.dataset.landingDiagram || node.dataset.landingTemplate || node.querySelector('[data-diagram-file]')?.dataset.diagramFile,
      title: node.querySelector('strong, b')?.textContent,
      ...art(node),
    }));
    return {
      board: board('landingBoard'), files: board('landingFilesBoard'), tray: tiles('landingTray', '.landing-picture-control'),
      templates: tiles('landingTemplates', '.landing-picture-control'), figures: tiles('landingFigures', '.landing-figure'),
      file: document.getElementById('landingFileText').textContent,
      cloud: [...document.querySelectorAll('#landingCanvas [data-object-id]')].map((node) => node.getAttribute('data-object-id')),
      cloudBox: document.querySelector('#landingCanvas > svg')?.getAttribute('viewBox'),
    };
  });
}

async function ticketDetails(page) {
  return page.locator('#landingBoard').evaluate((host) => {
    const details = (node) => {
      if (!node) return null;
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return [rect.x, rect.y, rect.width, rect.height, style.display, style.visibility, style.opacity, style.color, style.backgroundColor, style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight, style.whiteSpace, style.alignItems, style.justifyItems, style.appearance, style.textRendering, style.fontSynthesis, style.fontKerning, style.fontOpticalSizing, style.fontVariant, style.letterSpacing];
    };
    return [...host.querySelectorAll('.landing-card')].map((card) => ({
      id: card.dataset.demoCardId,
      card: details(card),
      heading: details(card.closest('.landing-column').querySelector('h2')),
      title: details(card.querySelector('h3')),
      entity: details(card.querySelector('.card-entity')),
      swatch: details(card.querySelector('.entity-swatch')),
      ticket: details(card.querySelector('.card-id')),
      footer: details(card.querySelector('.card-footer')),
      priority: details(card.querySelector('.card-priority')),
      priorityText: details(card.querySelector('.card-priority > span:last-child')),
      priorityBars: details(card.querySelector('.priority-bars')),
      bars: [...card.querySelectorAll('.priority-bars i')].map(details),
      avatar: details(card.querySelector('.person-avatar')),
      avatarText: card.querySelector('.person-avatar') && getComputedStyle(card.querySelector('.person-avatar'), '::before').font,
      initials: card.querySelector('.person-avatar') && getComputedStyle(card.querySelector('.person-avatar'), '::before').content,
      art: details(card.closest('.kanban-card-shell')?.querySelector('.card-demo-picture')),
      artSvg: details(card.closest('.kanban-card-shell')?.querySelector('.card-demo-picture svg')),
      preview: details(card.closest('.kanban-card-shell')?.querySelector('.card-linked-preview')),
      caption: details(card.closest('.kanban-card-shell')?.querySelector('.diagram-picture-caption')),
      captionIcon: details(card.closest('.kanban-card-shell')?.querySelector('.diagram-picture-caption svg')),
      space: details(card.closest('.kanban-card-shell')?.querySelector('.card-linked-space')),
    }));
  });
}

async function ticketColours(page) {
  return page.locator('#landingBoard').evaluate((host) => {
    const style = (node) => getComputedStyle(node);
    const colour = (value) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d');
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    const card = (id) => host.querySelector(`[data-demo-card-id="${id}"]`);
    const ticket = card('AO-007');
    const bars = (id) => [...card(id).querySelectorAll('.priority-bars i')].map((bar) => [style(bar).height, bar.classList.contains('on')]);
    return {
      label: style(ticket.querySelector('.card-entity')).backgroundColor,
      swatch: style(ticket.querySelector('.entity-swatch')).backgroundColor,
      face: style(ticket.querySelector('.person-avatar')).backgroundColor,
      icon: colour(style(ticket.closest('.landing-column').querySelector('.column-status')).color),
      p1: bars('AO-009'), p2: bars('AO-007'), p3: bars('AO-011'),
      inline: host.querySelectorAll('.landing-card[style], .landing-column[style], .priority-bars i[style], .person-avatar[style]').length,
    };
  });
}

async function sampleTicket(page, selector) {
  return page.locator(selector).evaluate((card) => {
    const style = (node, omit = []) => {
      const computed = getComputedStyle(node);
      return Object.fromEntries(['backgroundColor', 'color', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'marginTop', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'gap', 'width', 'height', 'borderRadius', 'textAlign', 'whiteSpace'].filter((key) => !omit.includes(key)).map((key) => [key, computed[key]]));
    };
    return {
      label: style(card.querySelector('.card-entity')), swatch: style(card.querySelector('.entity-swatch')),
      number: [card.querySelector('.card-id').textContent, style(card.querySelector('.card-id'))],
      title: [card.querySelector('h3').textContent, style(card.querySelector('h3'), ['width'])],
      priority: card.querySelector('.card-priority').dataset.priority,
      bars: [...card.querySelectorAll('.priority-bars i')].map((bar) => [style(bar).height, style(bar).width, style(bar).backgroundColor, bar.classList.contains('on')]),
      face: style(card.querySelector('.person-avatar')), initials: card.querySelector('.person-avatar').dataset.initials,
      footer: style(card.querySelector('.card-footer'), ['width']),
    };
  });
}

async function ticketTypography(page, selector) {
  return page.locator(selector).evaluate((card) => {
    const properties = ['fontFamily', 'fontSize', 'lineHeight', 'fontWeight', 'letterSpacing'];
    const style = (selector, pseudo) => {
      const node = card.querySelector(selector);
      if (!node) throw new Error(`Ticket typography is missing ${selector}.`);
      const computed = getComputedStyle(node, pseudo);
      return Object.fromEntries(properties.map((key) => [key, computed[key]]));
    };
    return {
      number: style('.card-id'), title: style('h3'), label: style('.card-entity'),
      labelText: style('.card-entity > span:last-child'),
      priority: style('.card-priority'), priorityText: style('.card-priority > span:last-child'),
      person: style('.card-assignee'), personName: style('.person-short-name'),
      personInitials: style('.person-avatar'), personInitialsText: style('.person-avatar', '::before'),
    };
  });
}

async function linkedTicketGaps(page) {
  return page.locator('#landingBoard .kanban-card-shell:has(.card-linked-preview)').evaluateAll((shells) => shells.map((shell) => {
    const rect = (selector) => shell.querySelector(selector)?.getBoundingClientRect();
    const art = rect('.card-demo-picture');
    const action = rect('.card-linked-preview');
    const caption = rect('.diagram-picture-caption');
    const space = rect('.card-linked-space');
    const title = rect('h3');
    const top = rect('.card-topline');
    const description = rect('.card-description');
    const footer = rect('.card-footer');
    const card = rect('.landing-card');
    return {
      id: shell.querySelector('.landing-card').dataset.demoCardId,
      art: art.height, space: space.height, caption: caption.height, action: action.height,
      topGap: art.top - space.top,
      titleGap: art.top - title.bottom,
      toplineGap: title.top - top.bottom,
      captionGap: caption.top - art.bottom,
      nextGap: (description ?? footer).top - action.bottom,
      footerGap: description ? footer.top - description.bottom : null,
      bottomGap: card.bottom - footer.bottom,
    };
  }));
}

function expectLinkedTickets(gaps) {
  for (const ticket of gaps) {
    expect(ticket.space, ticket.id).toBeCloseTo(ticket.art + ticket.caption, 0);
    expect(ticket.action, ticket.id).toBeCloseTo(ticket.art + ticket.caption, 0);
    expect(ticket.topGap, ticket.id).toBeCloseTo(0, 0);
    expect(ticket.titleGap, ticket.id).toBeGreaterThanOrEqual(8);
    expect(ticket.toplineGap, ticket.id).toBeGreaterThanOrEqual(8);
    expect(ticket.captionGap, ticket.id).toBeGreaterThanOrEqual(0);
    expect(ticket.nextGap, ticket.id).toBeGreaterThanOrEqual(8);
    if (ticket.footerGap !== null) expect(ticket.footerGap, ticket.id).toBeGreaterThanOrEqual(8);
    expect(ticket.bottomGap, ticket.id).toBeGreaterThanOrEqual(8);
  }
}

async function demoPicture(page) {
  const rect = await page.evaluate(async () => {
    const host = document.getElementById('landingBoard');
    host.scrollLeft = 0; host.scrollTop = 0;
    const notice = document.getElementById('ledgerboardPreviewNotice');
    if (notice) notice.style.visibility = 'hidden';
    window.scrollTo(0, 0);
    await Promise.all([400, 520, 620, 640, 680].map((weight) => document.fonts.load(`${weight} 16px Schibsted`)));
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const box = host.getBoundingClientRect();
    return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
  });
  const image = await page.screenshot({ fullPage: true });
  const cropped = await page.evaluate(async ({ source, rect }) => {
    const image = new window.Image();
    image.src = `data:image/png;base64,${source}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(rect.width); canvas.height = Math.ceil(rect.height);
    canvas.getContext('2d').drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png').split(',')[1];
  }, { source: image.toString('base64'), rect });
  return Buffer.from(cropped, 'base64');
}

async function waiting(page) {
  await expect(page.locator('#entryWaiting')).toBeVisible();
  await expect(page.locator('#startHome')).toBeHidden();
  await expect(page.locator('#appShell')).toBeHidden();
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('#entryWaiting').getByRole('button')).toHaveCount(0);
  await expect(page.locator('#entryWaiting').getByRole('navigation')).toHaveCount(0);
  await expect(page.locator('#entryWaiting')).not.toContainText(/No board open yet|Open folder|LedgerBoard/);
}

async function noToast(page) {
  await expect(page.locator('#toastRegion')).toBeEmpty();
}

test('the site paints the complete start page before the second half, in both sizes', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers both sizes.');
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
    const fixture = await split();
    try {
      await held(page, fixture);
      const errorPage = await page.request.get(`${fixture.url}404.html`);
      expect(errorPage.status()).toBe(200);
      expect(await errorPage.text()).toContain('Page not found');
      await expect(page.locator('#startHeader')).toBeVisible();
      await expect(page.locator('#startWelcome')).toBeVisible();
      await expect(page.locator('#landingSample')).toBeVisible();
      await expect(page.locator('#landingStage')).toBeVisible();
      await expect(page.locator('#appShell')).toBeHidden();
      await expect(page.locator('#entryWaiting')).toBeHidden();
      await expect(page.locator('#startHome')).toContainText('Do I need an account?');
      await page.evaluate(() => document.fonts.ready);
      const first = await geometry(page);
      fixture.release();
      await expect.poll(() => page.evaluate(() => window.LedgerBoardStart?.create !== undefined)).toBe(true);
      await expect(page.locator('#landingBoard .landing-card').first()).toBeVisible();
      expect(await geometry(page)).toEqual(first);
      await expect(page.locator('#landingStage')).toHaveAttribute('data-played', 'true');
      expect(await geometry(page)).toEqual(first);
    } finally { await fixture.close(); }
  }
});

test('the site declares its icon in the head and never requests favicon.ico in either half', async ({ page }) => {
  const requests = [];
  const errors = [];
  page.on('request', (request) => { if (new URL(request.url()).pathname.endsWith('/favicon.ico')) requests.push(request.url()); });
  page.on('console', (message) => { if (message.type() === 'error' && /favicon\.ico/i.test(message.text())) errors.push(message.text()); });
  const fixture = await split();
  try {
    await held(page, fixture);
    await expect(page.locator('head link[rel="icon"]')).toHaveCount(1);
    await expect(page.locator('head link[rel="icon"]')).toHaveAttribute('href', /^data:image\/svg\+xml,/);
    await expect(page.locator('head link[rel="apple-touch-icon"]')).toHaveCount(1);
    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
    fixture.release();
    await expect(page.locator('#landingBoard button.landing-card').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await fixture.close(); }
});

test('hidden symbol definitions still draw the static art and the offscreen canvas keeps its place', async ({ page }) => {
  const fixture = await split();
  try {
    await held(page, fixture);
    const art = () => page.evaluate(() => ['#startBrand svg use', '#landingBoard [data-diagram-file] svg use',
      '#landingTemplates [data-diagram-file="aks-baseline"] svg use', '#landingFigures [data-diagram-file="company-network"] svg use']
      .map((selector) => {
        const box = document.querySelector(selector).getBBox();
        return [box.width, box.height];
      }));
    const canvas = () => page.locator('#landingCanvas').evaluate((node) => {
      const box = node.getBoundingClientRect();
      return [box.width, box.height, box.y + window.scrollY];
    });
    const first = await art();
    expect(first.every(([width, height]) => width > 0 && height > 0)).toBe(true);
    const position = await canvas();
    await page.locator('#landingCanvas').scrollIntoViewIfNeeded();
    await expect.poll(() => page.locator('#landingCanvas').evaluate((node) => node.getBoundingClientRect().height)).toBe(position[1]);
    expect(await canvas()).toEqual(position);
    fixture.release();
    await expect(page.locator('#landingBoard button.landing-card').first()).toBeAttached();
    expect(await art()).toEqual(first);
    expect(await canvas()).toEqual(position);
  } finally { await fixture.close(); }
});

test('a remembered name is in the first hero, before the rest of the landing page arrives', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers both sizes.');
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
    const fixture = await split({ hero: true });
    try {
      await page.addInitScript(() => localStorage.setItem('ledgerboard.start.project', 'Morning project'));
      await held(page, fixture);
      await expect(page.locator('#startWelcome')).toBeVisible();
      await expect(page.locator('#startContinue')).toHaveText('Continue Morning project');
      await expect(page.locator('#startContinue')).toBeVisible();
      await expect(page.locator('#landingStage')).toHaveCount(0);
      fixture.release();
      await expect(page.locator('#landingStage')).toBeVisible();
    } finally { await fixture.close(); }
  }
});

test('the ticket font is ready after the opening text and before the demo arrives', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix checks the early font paint.');
  const fixture = await split({ demo: true });
  try {
    await held(page, fixture);
    await expect(page.locator('#startWelcome')).toBeVisible();
    await expect(page.locator('#landingSample')).toBeVisible();
    await expect(page.locator('.landing-entry')).toBeVisible();
    await expect(page.locator('#landingStage')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => [...document.fonts].some((font) => font.family.replaceAll('"', '') === 'Atkinson Mono' && font.status === 'loaded'))).toBe(true);
    fixture.release();
    await expect(page.locator('#landingBoard [data-demo-card-id="AO-007"]')).toBeVisible();
    await expect.poll(async () => (await ticketTypography(page, '#landingBoard [data-demo-card-id="AO-007"]')).number.fontFamily).toContain('Atkinson Mono');
  } finally { await fixture.close(); }
});

test('the tickets do not jump when the general styles arrive before the board styles', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers the intermediate stylesheet paint.');
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
    const fixture = await split({ board: true });
    try {
      await held(page, fixture);
      await expect(page.locator('#landingBoard .landing-card').first()).toBeVisible();
      const first = await ticketDetails(page);
      fixture.release();
      await expect(page.locator('#landingBoard button.landing-card').first()).toBeVisible();
      const last = await ticketDetails(page);
      expect(last.map(({ footer, priority, priorityText, priorityBars, bars }) => ({ footer, priority, priorityText, priorityBars, bars })))
        .toEqual(first.map(({ footer, priority, priorityText, priorityBars, bars }) => ({ footer, priority, priorityText, priorityBars, bars })));
    } finally { await fixture.close(); }
  }
});

test('the desktop header stays put while the embedded font arrives', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers header font takeover.');
  await page.setViewportSize({ width: 1280, height: 720 });
  const fixture = await split();
  try {
    await held(page, fixture);
    const header = () => page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return Object.fromEntries(['startBrand', 'site-links', 'startThemeButton', 'landingOpenApp', 'site-diagrams', 'site-files', 'site-github'].map((id) => {
        if (['site-diagrams', 'site-files', 'site-github'].includes(id)) {
          const node = document.querySelectorAll('#site-links a')[['site-diagrams', 'site-files', 'site-github'].indexOf(id)];
          const box = node.getBoundingClientRect();
          return [id, [box.x, box.y, box.width, box.height]];
        }
        const box = document.getElementById(id).getBoundingClientRect();
        return [id, [box.x, box.y, box.width, box.height]];
      }));
    });
    await page.evaluate(() => document.documentElement.style.setProperty('--font', 'monospace'));
    const fallback = await header();
    expect(fallback.startBrand[2]).toBe(170);
    expect(fallback.landingOpenApp[2]).toBe(127);
    expect([fallback['site-diagrams'][2], fallback['site-files'][2], fallback['site-github'][2]]).toEqual([87, 85, 68]);
    await page.evaluate(async () => {
      document.documentElement.style.removeProperty('--font');
      await document.fonts.ready;
    });
    expect(await header()).toEqual(fallback);
  } finally { await fixture.close(); }
});

test('the site links and header controls can grow when only their text is enlarged', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix checks enlarged header text.');
  await page.setViewportSize({ width: 1280, height: 720 });
  const fixture = await split();
  try {
    await held(page, fixture);
    const links = page.locator('#site-links a');
    const geometry = () => links.evaluateAll((links) => links.map((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = node.getBoundingClientRect();
      const text = range.getBoundingClientRect();
      return { width: box.width, text: text.width, right: box.right, textRight: text.right };
    }));
    const normal = await geometry();
    expect(normal.map(({ width }) => width)).toEqual([87, 85, 68]);
    const controls = page.locator('#startBrand, #landingOpenApp');
    const controlWidths = () => controls.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().width));
    expect(await controlWidths()).toEqual([170, 127]);
    await links.evaluateAll((links) => links.forEach((node) => { node.style.fontSize = '24px'; }));
    await controls.evaluateAll((nodes) => nodes.forEach((node, index) => { node.style.fontSize = index ? '24px' : '30px'; }));
    const enlarged = await geometry();
    const widths = await controlWidths();
    expect(widths[0]).toBe(255);
    expect(widths[1]).toBeCloseTo(203.2, 1);
    for (const [index, link] of enlarged.entries()) {
      expect(link.width, `link ${index}`).toBeGreaterThan(normal[index].width);
      expect(link.width, `link ${index}`).toBeGreaterThanOrEqual(link.text + 18);
      expect(link.textRight, `link ${index}`).toBeLessThanOrEqual(link.right - 8);
      if (index) expect(link.textRight - link.text, `link ${index}`).toBeGreaterThan(enlarged[index - 1].right);
    }
    const boxes = await page.locator('#startBrand, #site-links a, #landingOpenApp').evaluateAll((nodes) => nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return [box.left, box.right];
    }));
    for (let index = 1; index < boxes.length; index++) expect(boxes[index][0]).toBeGreaterThan(boxes[index - 1][1]);
  } finally { await fixture.close(); }
});

test('the phone header fits and stays put with a wider fallback font', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers the phone header.');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const fixture = await split();
    try {
      await held(page, fixture);
      const boxes = () => page.locator('#startBrand, #startThemeButton, #landingOpenApp').evaluateAll((nodes) => nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return [box.left, box.right, box.width];
      }));
      const normal = await boxes();
      await page.evaluate(() => document.documentElement.style.setProperty('--font', 'monospace'));
      expect(await boxes()).toEqual(normal);
      expect(normal[0][0]).toBeGreaterThanOrEqual(0);
      expect(normal[0][1]).toBeLessThan(normal[1][0]);
      expect(normal[1][1]).toBeLessThan(normal[2][0]);
      expect(normal[2][1]).toBeLessThanOrEqual(width);
    } finally { await fixture.close(); }
  }
});

test('a remembered Continue is visible and sized before its markup script arrives', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers the early Continue paint.');
  await page.addInitScript(() => localStorage.setItem('ledgerboard.start.project', 'Garden plan'));
  for (const width of [320, 390, 480, 768, 1280]) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 720 });
    const fixture = await split({ continuePaint: true });
    try {
      await held(page, fixture);
      await expect(page.locator('#startResume')).toBeVisible();
      const link = page.locator('#startContinue');
      await expect(page.getByRole('link', { name: 'Continue Garden plan' })).toBeVisible();
      const buttons = await heroButtons(page);
      if (width < 480) {
        expect(buttons.resume[0]).toBe(buttons.sample[0]);
        expect(buttons.resume[2]).toBe(buttons.sample[2]);
        expect(buttons.sample[1]).toBeGreaterThan(buttons.resume[1] + buttons.resume[3]);
        expect(buttons.vscode[1]).toBeGreaterThan(buttons.sample[1] + buttons.sample[3]);
        const label = await link.locator('span').evaluate((node) => ({
          width: node.getBoundingClientRect().width, scroll: node.scrollWidth,
          overflow: getComputedStyle(node).textOverflow, text: getComputedStyle(node, '::before').content,
        }));
        expect(label.scroll).toBeLessThanOrEqual(label.width + 1);
        expect(label.overflow).toBe('clip');
        expect(label.text).toContain('Continue Garden plan');
      } else {
        expect(buttons.resume[1]).toBe(buttons.sample[1]);
        expect(buttons.resume[0] + buttons.resume[2]).toBeLessThan(buttons.sample[0]);
        expect(buttons.vscode[1]).toBeGreaterThan(buttons.resume[1] + buttons.resume[3]);
        expect(buttons.vscode[3]).toBeLessThan(30);
      }
      if (width >= 480) {
        const note = await page.locator('.hero-secondary').evaluate((node) => ({
          text: node.textContent, link: node.querySelector('a')?.textContent,
          line: node.querySelector('p')?.getBoundingClientRect().top,
          linkLine: node.querySelector('a')?.getBoundingClientRect().top,
        }));
        expect(note.text.trim()).toBe('Free and open source. No account. Get it for VS Code');
        expect(note.link).toBe('Get it for VS Code');
        expect(Math.abs(note.line - note.linkLine)).toBeLessThan(5);
      }
      const geometry = () => link.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        const wrap = node.parentElement.getBoundingClientRect();
        return [rect.width, rect.height, wrap.width, wrap.height, getComputedStyle(node).backgroundColor, getComputedStyle(node.querySelector('span'), '::before').content];
      });
      const first = await geometry();
      expect(first[5]).toContain('Continue Garden plan');
      fixture.release();
      await expect(link).toHaveText('Continue Garden plan');
      expect((await geometry()).slice(0, 5)).toEqual(first.slice(0, 5));
      expect(await heroButtons(page)).toEqual(buttons);
      expect(await page.locator('#landingSample').evaluate((sample) => getComputedStyle(sample).backgroundColor !== getComputedStyle(document.getElementById('startContinue')).backgroundColor)).toBe(true);
    } finally { await fixture.close(); }
  }
});

test('a remembered diagram has its own symbol before the Continue markup script arrives', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers the early diagram symbol.');
  await page.addInitScript(() => {
    localStorage.setItem('ledgerboard.start.project', 'Sketch plan');
    localStorage.setItem('ledgerboard.start.project-kind', 'diagrams');
  });
  const fixture = await split({ continuePaint: true });
  try {
    await held(page, fixture);
    const link = page.locator('#startContinue');
    await expect(link).toBeVisible();
    expect(await continueControl(page)).toMatchObject({ icon: '#start-diagram-icon' });
    expect(await link.locator('span').evaluate((node) => getComputedStyle(node, '::before').content)).toContain('Continue Sketch plan');
    fixture.release();
    await expect(link).toHaveText('Continue Sketch plan');
    expect(await continueControl(page)).toMatchObject({ icon: '#start-diagram-icon' });
  } finally { await fixture.close(); }
});

test('a real Continue press survives a matching project update between down and up', async ({ page }) => {
  await startupGate(page);
  await page.addInitScript(() => Object.defineProperty(navigator, 'serviceWorker', { value: undefined }));
  const fixture = await split();
  try {
    await held(page, fixture);
    fixture.release();
    await page.locator('#startNewBoardButton').click();
    await expect(page.locator('#draftBoardHeading')).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBe('Untitled project');
    await page.locator('#startHomeLink').click();
    await page.evaluate(() => window.sessionStorage.setItem('ledgerboard-test-hold-project', 'true'));
    fixture.hold();
    await held(page, fixture, '?press=1');
    const link = page.locator('#startContinue');
    await expect(link).toHaveText('Continue Untitled project');
    await expect(link).toBeVisible();
    fixture.release();
    await expect.poll(() => page.evaluate(() => window.__startupGate.reached)).toBe(true);
    await page.evaluate(() => {
      const link = document.getElementById('startContinue');
      window.__continueText = link.querySelector('span').firstChild;
      window.__continueDown = null;
      window.__continueClicks = 0;
      link.addEventListener('pointerdown', (event) => { window.__continueDown = event.target.id; }, { once: true });
      link.addEventListener('click', () => { window.__continueClicks++; });
    });
    const label = await link.locator('span').boundingBox();
    await page.mouse.move(label.x + label.width / 2, label.y + label.height / 2);
    await page.mouse.down();
    await page.evaluate(() => window.__startupGate.release());
    await expect.poll(() => page.evaluate(() => window.__startupGate.ready)).toBe(true);
    await page.mouse.up();
    await expect(page.locator('#boardView')).toBeVisible();
    expect(await page.evaluate(() => window.__continueDown)).toBe('startContinue');
    expect(await page.evaluate(() => window.__continueClicks)).toBe(1);
    expect(await page.evaluate(() => document.getElementById('startContinue').querySelector('span').firstChild === window.__continueText)).toBe(true);
  } finally { await fixture.close(); }
});

for (const [width, theme] of [[390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']]) {
  test(`ticket details and the demo picture stay dressed through takeover at ${width}px in ${theme}`, async ({ page, browserName }, testInfo) => {
    test.skip(browserName !== 'chromium', 'The Chromium matrix covers both sizes and themes.');
    await page.addInitScript(() => {
      const theme = new URL(window.location.href).searchParams.get('theme');
      if (theme) localStorage.setItem('ledgerboard.start.theme', theme);
    });
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const fixture = await split();
    try {
      await held(page, fixture, `?theme=${theme}`);
      await expect(page.locator('#landingBoard .landing-card').first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const firstDetails = await ticketDetails(page);
      const first = await demoPicture(page);
      fixture.release();
      await expect(page.locator('#landingBoard button.landing-card').first()).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.LedgerBoardDiagram?.listPacks?.().some((pack) => pack.id === 'basic'))).toBe(true);
      await expect(page.locator('#landingBoard [data-diagram-file="launch-flow"] svg')).toHaveAttribute('data-landing-art', 'launch-flow');
      const secondDetails = await ticketDetails(page);
      expect(secondDetails).toEqual(firstDetails);
      const second = await demoPicture(page);
      if (Buffer.compare(first, second) !== 0) {
        writeFileSync(testInfo.outputPath(`static-${width}-${theme}.png`), first);
        writeFileSync(testInfo.outputPath(`started-${width}-${theme}.png`), second);
      }
      expect(Buffer.compare(first, second)).toBe(0);
    } finally { await fixture.close(); }
  });
}

for (const width of [320, 390, 768, 1280]) {
  test(`linked demo drawings never cover a ticket at ${width}px, even after linking by hand`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'The Chromium matrix covers all four linked-ticket widths.');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    const fixture = await split();
    try {
      await held(page, fixture);
      const first = await linkedTicketGaps(page);
      expect(first.map(({ id }) => id).sort()).toEqual(['AO-004', 'AO-007']);
      expectLinkedTickets(first);
      fixture.release();
      await expect(page.locator('#landingBoard button.landing-card').first()).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.LedgerBoardDiagram?.listPacks?.().some((pack) => pack.id === 'basic'))).toBe(true);
      const started = await linkedTicketGaps(page);
      expect(started).toEqual(first);
      expectLinkedTickets(started);
      await page.locator('#landingTray [data-landing-diagram="signup-flow"]').click();
      await page.locator('#landingBoard [data-demo-card-id="AO-006"]').click();
      const linked = page.locator('#landingBoard .kanban-card-shell:has([data-demo-card-id="AO-006"]) .card-demo-picture');
      await expect(linked).toHaveAttribute('data-thumb', 'drawing');
      const after = await linkedTicketGaps(page);
      expect(after.map(({ id }) => id).sort()).toEqual(['AO-004', 'AO-006', 'AO-007']);
      expectLinkedTickets(after);
    } finally { await fixture.close(); }
  });
}

for (const [width, theme] of [[390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']]) {
  test(`the start page has no console errors and ticket colours and priorities survive both halves at ${width}px in ${theme}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'The Chromium matrix covers both themes.');
    const errors = [];
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
      const theme = new URL(window.location.href).searchParams.get('theme');
      if (theme) localStorage.setItem('ledgerboard.start.theme', theme);
    });
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const fixture = await split();
    try {
      await held(page, fixture, `?theme=${theme}`);
      const first = await ticketColours(page);
      fixture.release();
      await expect(page.locator('#landingBoard button.landing-card').first()).toBeVisible();
      const second = await ticketColours(page);
      expect(second).toEqual(first);
      expect(first.inline).toBe(0);
      expect(first.label).not.toBe('rgba(0, 0, 0, 0)');
      expect(first.swatch).not.toBe('rgba(0, 0, 0, 0)');
      expect(first.face).not.toBe('rgba(0, 0, 0, 0)');
      expect(first.icon[3]).toBe(255);
      expect(first.p1).toEqual([['4px', true], ['7px', true], ['10px', true], ['13px', true]]);
      expect(first.p2).toEqual([['4px', true], ['7px', true], ['10px', true], ['13px', false]]);
      expect(first.p3).toEqual([['4px', true], ['7px', true], ['10px', false], ['13px', false]]);
      expect(errors).toEqual([]);
    } finally { await fixture.close(); }
  });
}

for (const theme of ['light', 'dark']) {
  test(`the demo ticket matches AO-007 on the sample and a ticket on a new board of your own in ${theme}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'The Chromium matrix compares all ticket surfaces in both themes.');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addInitScript(() => {
      const theme = new URL(window.location.href).searchParams.get('theme');
      if (theme) localStorage.setItem('ledgerboard.start.theme', theme);
    });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const fixture = await split();
    try {
      await held(page, fixture, `?theme=${theme}`);
      const first = await sampleTicket(page, '#landingBoard [data-demo-card-id="AO-007"]');
      const firstType = await ticketTypography(page, '#landingBoard [data-demo-card-id="AO-007"]');
      fixture.release();
      await expect(page.locator('#landingBoard button.landing-card').first()).toBeVisible();
      const started = await sampleTicket(page, '#landingBoard [data-demo-card-id="AO-007"]');
      expect(started).toEqual(first);
      expect(await ticketTypography(page, '#landingBoard [data-demo-card-id="AO-007"]')).toEqual(firstType);
      const responsiveDemo = new Map();
      for (const width of [390, 768, 1440]) {
        await viewport(page, width);
        await expect(page.locator('#landingBoard [data-demo-card-id="AO-007"] h3')).toHaveCSS('font-size', width === 768 ? '15px' : '16px');
        const demo = await ticketTypography(page, '#landingBoard [data-demo-card-id="AO-007"]');
        responsiveDemo.set(width, demo);
        expect(demo.title.fontSize).toBe(width === 768 ? '15px' : '16px');
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.locator('#landingSample').click();
      await expect(page.locator('#kanbanBoard [data-card-id="AO-007"]')).toBeVisible();
      const real = await sampleTicket(page, '#kanbanBoard [data-card-id="AO-007"]');
      const realType = await ticketTypography(page, '#kanbanBoard [data-card-id="AO-007"]');
      expect(first.label).toEqual(real.label);
      expect(first.swatch).toEqual(real.swatch);
      expect(first.number).toEqual(real.number);
      expect(first.title).toEqual(real.title);
      expect(first.priority).toBe(real.priority);
      expect(first.bars).toEqual(real.bars);
      expect(first.face).toEqual(real.face);
      expect(first.initials).toBe(real.initials);
      expect(first.footer).toEqual(real.footer);
      expect(firstType).toEqual(realType);
      expect(firstType.number).toEqual({ fontFamily: '"Atkinson Mono", ui-monospace, Consolas, monospace', fontSize: '12px', lineHeight: '16.8px', fontWeight: '400', letterSpacing: 'normal' });
      expect(firstType.title).toEqual({ fontFamily: 'Schibsted, "Segoe UI", system-ui, sans-serif', fontSize: '15px', lineHeight: '20.25px', fontWeight: '640', letterSpacing: '-0.285px' });
      expect(parseFloat(first.number[1].width)).toBeGreaterThan(0);
      expect(first.number[1].width).toBe(real.number[1].width);
      for (const width of [390, 768, 1440]) {
        await viewport(page, width);
        await expect(page.locator('#kanbanBoard [data-card-id="AO-007"] h3')).toHaveCSS('font-size', width === 768 ? '15px' : '16px');
        expect(await ticketTypography(page, '#kanbanBoard [data-card-id="AO-007"]'), `sample ticket at ${width}px`).toEqual(responsiveDemo.get(width));
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.locator('#sampleStartOwnButton').click();
      await expect(page.locator('#draftBoardHeading')).toBeVisible();
      await page.locator('#boardActionsToggle').click();
      await page.locator('#boardSettingsButton').click();
      await page.locator('#settingsPeopleTab').click();
      await page.locator('#addPersonButton').click();
      const person = page.locator('#peopleList > *').last();
      await person.getByLabel('Person name').fill('Sam Lee');
      await person.getByLabel('Person ID').fill('sam-lee');
      await person.getByLabel('Person ID').press('Tab');
      await page.locator('#settingsCloseButton').click();
      const ownId = await quickAdd(page, 'Map launch flow', { priority: 'P2', assignee: 'sam-lee' });
      const own = page.locator(`#kanbanBoard [data-card-id="${ownId}"]`);
      await expect(own.locator('.person-avatar')).toHaveAttribute('data-initials', 'SL');
      expect(await ticketTypography(page, `#kanbanBoard [data-card-id="${ownId}"]`)).toEqual(realType);
      expect(await own.locator('.card-id').evaluate((node) => getComputedStyle(node).width)).toBe(real.number[1].width);
    } finally { await fixture.close(); }
  });
}

test('the preview notice reserves mobile tab space before the app starts without appearing while waiting', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers the mobile preview layout.');
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await split({ app: true });
  try {
    await held(page, fixture, '#example');
    await waiting(page);
    const notice = page.locator('#ledgerboardPreviewNotice');
    await expect(notice).toHaveCount(1);
    await expect(notice).toBeHidden();
    const space = await page.evaluate(() => document.body.style.getPropertyValue('--ledgerboard-pwa-notice-space'));
    expect(parseFloat(space)).toBeGreaterThan(0);
    fixture.release();
    await expect(page.locator('#kanbanBoard [data-card-id="AO-007"]')).toBeVisible();
    await expect(notice).toBeVisible();
    await expect(page.locator('#mobileColumnTabs')).toBeVisible();
    expect(await page.locator('#mobileColumnTabs').evaluate((tabs) => getComputedStyle(tabs).bottom)).toBe(space);
  } finally { await fixture.close(); }
});

test('the static demos and pictures match the same data and renderer when the page starts', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix compares static and interactive rendering.');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const fixture = await split();
  try {
    await held(page, fixture);
    const first = await demos(page);
    expect(first.board.map((column) => column.title)).toEqual(['Next', 'Doing', 'Review / Blocked']);
    expect(first.board.flatMap((column) => column.cards).map(([id]) => id)).toEqual(['AO-009', 'AO-010', 'AO-011', 'AO-007', 'AO-006', 'AO-004', 'AO-005']);
    expect(first.files.flatMap((column) => column.cards).map(([id]) => id)).toEqual(['AO-007', 'AO-006', 'AO-003']);
    expect(first.tray.map(({ title }) => title)).toEqual(['Sign-up flow', 'Site map', 'Newsletter on AWS']);
    expect(first.templates).toHaveLength(6);
    expect(first.figures).toHaveLength(6);
    expect(first.cloud.length).toBeGreaterThan(10);
    expect(first.cloudBox).toBeTruthy();
    for (const tile of [...first.tray, ...first.templates, ...first.figures]) {
      expect(tile.viewBox).toBeTruthy();
      expect(tile.paths).toBeGreaterThan(0);
    }
    await expect(page.locator('#landingBoard [data-demo-card-id="AO-007"] + .card-linked-action + .card-demo-picture svg')).toBeVisible();
    const computed = await page.evaluate(() => {
      const svg = document.querySelector('#landingBoard [data-diagram-file="launch-flow"] svg');
      const use = svg.querySelector('use');
      const target = use ? document.querySelector(use.getAttribute('href')) : svg;
      return [svg.getAttribute('viewBox'), target.querySelectorAll('path').length];
    });
    fixture.release();
    await expect(page.locator('#landingBoard button.landing-card').first()).toBeVisible();
    await expect(page.locator('#landingCanvas svg')).toHaveAttribute('role', 'group');
    await expect.poll(() => page.evaluate(() => window.LedgerBoardDiagram?.listPacks?.().some((pack) => pack.id === 'basic'))).toBe(true);
    expect(await demos(page)).toEqual(first);
    const rendered = await page.evaluate(() => {
      const D = window.LedgerBoardDiagram;
      const paths = (records) => records.reduce((total, record) => total + Number(record.tag === 'path') + paths(record.children ?? []), 0);
      const target = (node) => {
        const use = node.matches('use') ? node : node.querySelector('use');
        return use?.getAttribute('href')?.startsWith('#landing-art-') ? document.querySelector(use.getAttribute('href')) : node;
      };
      const ids = [...new Set([...document.querySelectorAll('#startHome [data-diagram-file]')].map((node) => node.dataset.diagramFile))];
      return ids.map((id) => {
        const source = D.writeDiagram(window.LedgerBoardSample.diagram(D, id));
        const svg = document.querySelector(`#startHome [data-diagram-file="${id}"] svg[data-landing-art]`);
        const variants = [false, true].map((dark) => {
          const value = window.LedgerBoardDiagramLinks.describeThumbnail(source, dark, { boundaryFill: 'var(--card)', stroke: 'var(--wire)', text: 'var(--ink)' });
          if (value.kind !== 'drawing') throw new Error(`The ${dark ? 'dark' : 'light'} picture ${id} could not be rendered.`);
          const group = target(svg.querySelector(`.landing-art-${dark ? 'dark' : 'light'}`) ?? svg);
          return [svg.getAttribute('viewBox'), group.querySelectorAll('path').length, group.textContent, value.viewBox, paths(value.records),
            value.records.map(function text(record) { return [record.text ?? '', ...(record.children ?? []).map(text)]; }).flat(Infinity).join('')];
        });
        return [id, ...variants];
      });
    });
    expect(rendered.find(([id]) => id === 'launch-flow')[1].slice(0, 3)).toEqual([computed[0], computed[1], expect.any(String)]);
    for (const [, light, dark] of rendered) {
      expect(light.slice(0, 3)).toEqual(light.slice(3));
      expect(dark.slice(0, 3)).toEqual(dark.slice(3));
    }
  } finally { await fixture.close(); }
});

test('the start page is also readable without JavaScript at root and about', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers no JavaScript.');
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    for (const path of ['', 'about/']) {
      const fixture = await split();
      try {
        await held(page, fixture, path);
        await expect(page.locator('#startWelcome')).toBeVisible();
        await expect(page.locator('#startHome')).toContainText('Can I draw without a board?');
        await expect(page.locator('#startHome')).toContainText('BOARD.md');
        await expect(page.locator('#appShell')).toBeHidden();
        await expect(page.locator('#entryWaiting')).toBeHidden();
        await expect(page.locator('#startNewBoardButton')).toBeHidden();
        await expect(page.locator('#startNewDiagramButton')).toBeHidden();
        await expect(page.locator('#startThemeButton')).toBeHidden();
        await expect(page.locator('#landingSample')).toBeVisible();
        await expect(page.locator('#landingBoard .landing-card')).toHaveCount(7);
        await expect(page.locator('#landingCanvas svg')).toBeVisible();
        await expect(page.locator('.landing-nojs')).toHaveCSS('margin-top', '16px');
        await page.setViewportSize({ width: 1280, height: 720 });
        await page.locator('#site-links').getByRole('link', { name: 'Your files' }).click();
        await expect(page).toHaveURL(/#files$/);
        await expect(page.locator('#landingFolder')).toBeVisible();
        fixture.release();
        await page.setViewportSize({ width: 390, height: 844 });
      } finally { await fixture.close(); }
    }
  } finally { await context.close(); }
});

test('the diagram route without JavaScript explains how to reach Home', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const fixture = await split();
  try {
    await held(page, fixture, 'diagram/');
    await expect(page.locator('#entryWaiting')).toBeVisible();
    await expect(page.locator('.entry-waiting-fallback')).toContainText('The editor needs JavaScript.');
    const link = page.locator('[data-entry-home]');
    await expect(link).toHaveText('See what LedgerBoard does');
    await expect(link).toBeVisible();
    expect(await link.evaluate((node) => new URL(node.href).pathname)).toBe('/');
    fixture.release();
    await page.waitForLoadState('load');
    await link.click();
    await expect(page.locator('#startWelcome')).toBeVisible();
    await expect(page.locator('#entryWaiting')).toBeHidden();
  } finally { await fixture.close(); await context.close(); }
});

for (const path of ['#board', '#diagrams', '#diagram', '#example', '#flow', '#example/diagrams', '#example/analytics', '#sample/diagram/signup-flow', '#board/anything', '#/board/anything', '#d=launch-flow', 'diagram/', 'diagram/#d=launch-flow']) {
  test(`only the quiet waiting state is visible at ${path}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'The Chromium matrix covers every app address.');
    const fixture = await split();
    try {
      await held(page, fixture, path);
      await waiting(page);
      await expect(page.locator('#entryWaiting')).toHaveCSS('height', '56px');
      const box = await page.locator('#entryWaiting svg').boundingBox();
      expect(box.x).toBe(14);
      expect(Math.abs(box.y - 11)).toBeLessThanOrEqual(.5);
      expect(box.width).toBe(34);
      expect(box.height).toBe(34);
    } finally { await fixture.close(); }
  });
}

test('unsupported ticket and diagram aliases stay on Home while a board path opens only the board', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers unsupported address variants.');
  for (const path of ['#ticket/AO-007', '#tickets/AO-007', '#ticket=AO-007', '#diagrams/launch-flow', '#diagram/launch-flow']) {
    const fixture = await split();
    try {
      await held(page, fixture, path);
      await expect(page.locator('#startWelcome')).toBeVisible();
      await expect(page.locator('#entryWaiting')).toBeHidden();
      await expect(page.locator('#appShell')).toBeHidden();
    } finally { await fixture.close(); }
  }
  const fixture = await split();
  try {
    await held(page, fixture, '#board/anything');
    await waiting(page);
    fixture.release();
    await expect(page.locator('#kanbanBoard')).toBeVisible();
    await expect(page.locator('#cardDialog')).toBeHidden();
  } finally { await fixture.close(); }
});

test('waiting adds a calm explanation only after about a second and a half', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers delayed waiting messages.');
  await page.addInitScript(() => localStorage.setItem('ledgerboard.start.project', 'Garden plan'));
  for (const [path, text] of [['#example', 'Opening the sample…'], ['#diagrams', 'Opening your diagrams…'], ['#board', 'Opening Garden plan…'], ['#settings', 'Opening…']]) {
    const fixture = await split();
    try {
      await held(page, fixture, path);
      await expect(page.locator('#entryWaitingLabel')).toBeHidden();
      await expect(page.locator('#entryWaitingLabel')).toHaveText(text);
      await expect(page.locator('#entryWaitingLabel')).toBeVisible();
      await expect(page.locator('#entryWaitingLabel')).toHaveCSS('text-align', 'center');
      await expect(page.locator('#entryWaitingLabel')).toHaveCSS('position', 'fixed');
    } finally { await fixture.close(); }
  }
});

test('the main route paints home first and carries an early sample press through startup', async ({ page }) => {
  const fixture = await split();
  try {
    await held(page, fixture);
    await expect(page.locator('#startWelcome')).toBeVisible();
    await expect(page.locator('#appShell')).toBeHidden();
    await page.locator('#landingSample').click();
    await expect(page.locator('#landingSample')).toHaveAttribute('aria-busy', 'true');
    fixture.release();
    await expect(page.locator('#boardTitle')).toHaveText('Website launch');
    await expect(page.locator('#boardTopbar')).toBeVisible();
    await expect(page.locator('#startHome')).toBeHidden();
  } finally { await fixture.close(); }
});

for (const [id, target] of [['startNewBoardButton', '#draftBoardHeading'], ['startNewDiagramButton', '#studioCanvas'], ['startContinue', '#draftBoardHeading'], ['landingOpenMenuButton', '#projectPlaceDialog']]) {
  test(`an early ${id} press is acknowledged and carried through startup`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'The Chromium matrix covers every early action.');
    if (id === 'startContinue') {
      await page.addInitScript(() => window.localStorage.setItem('ledgerboard.start.project', 'Morning project'));
    }
    const fixture = await split();
    try {
      await held(page, fixture);
      if (id === 'startContinue') {
        await expect(page.locator('#startContinue')).toHaveText('Continue Morning project');
        await expect(page.locator('#startContinue')).toBeVisible();
      }
      await page.locator(`#${id}`).click();
      await expect(page.locator(`#${id}`)).toHaveAttribute('aria-busy', 'true');
      if (id === 'landingOpenMenuButton') {
        await expect(page.locator('#projectPlaceDialog')).toBeVisible();
        await expect(page.locator('#projectPlaceCopy')).toHaveText('The board, its diagrams and their links all open together.');
        await expect(page.locator('#projectPlaceComputer')).toContainText('Pick the folder it is in.');
        await expect(page.locator('#projectPlaceZipRow')).toBeVisible();
        await expect(page.locator('#projectPlaceOneDrive')).toContainText('Sign in to see your projects.');
        await expect(page.locator('#projectPlaceGithub')).toContainText('Sign in and pick a repository.');
      }
      fixture.release();
      if (id === 'startContinue') {
        await expect(page.locator('#appShell')).toBeVisible();
        await expect(page.locator('#startHome')).toBeHidden();
      } else await expect(page.locator(target)).toBeVisible();
    } finally { await fixture.close(); }
  });
}

test('the latest early action wins and a remembered dark theme is present before release', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers competing early actions.');
  await page.addInitScript(() => window.localStorage.setItem('ledgerboard.start.theme', 'dark'));
  const fixture = await split();
  try {
    await held(page, fixture);
    await expect(page.locator('html')).toHaveClass('dark');
    await expect(page.locator('#startThemeButton')).toHaveAttribute('aria-label', 'Light mode');
    await page.locator('#landingSample').click();
    await page.locator('#startNewBoardButton').click();
    await expect(page.locator('#landingSample')).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('#startNewBoardButton')).toHaveAttribute('aria-busy', 'true');
    fixture.release();
    await expect(page.locator('#draftBoardHeading')).toBeVisible();
    await expect(page.locator('body')).not.toHaveAttribute('data-sample', 'true');
  } finally { await fixture.close(); }
});

test('the early theme control changes and remembers the choice without waiting', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers early theme changes.');
  const fixture = await split();
  try {
    await held(page, fixture);
    await expect(page.locator('#startThemeButton')).toHaveAttribute('aria-label', 'Dark mode');
    await page.locator('#startThemeButton').click();
    await expect(page.locator('html')).toHaveClass('dark');
    await expect(page.locator('#startThemeButton')).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => localStorage.getItem('ledgerboard.start.theme'))).toBe('dark');
    await page.locator('#startThemeButton').click();
    await expect(page.locator('html')).not.toHaveClass('dark');
    expect(await page.evaluate(() => localStorage.getItem('ledgerboard.start.theme'))).toBe('light');
  } finally { await fixture.close(); }
});

test('a later theme press cancels an earlier navigation without losing the theme', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers competing early actions.');
  const fixture = await split();
  try {
    await held(page, fixture);
    await page.locator('#landingSample').click();
    await expect(page.locator('#landingSample')).toHaveAttribute('aria-busy', 'true');
    await page.locator('#startThemeButton').click();
    await expect(page.locator('#landingSample')).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('#startThemeButton')).toHaveAttribute('aria-pressed', 'true');
    fixture.release();
    await expect(page.locator('body')).toHaveAttribute('data-entry-ready', 'true');
    await expect(page.locator('#startHome')).toBeVisible();
    await expect(page.locator('#appShell')).toBeHidden();
    await expect(page.locator('html')).toHaveClass('dark');
  } finally { await fixture.close(); }
});

test('closing an early project dialog cancels its queued action instead of reopening it', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers competing early actions.');
  const fixture = await split();
  try {
    await held(page, fixture);
    await page.locator('#landingOpenMenuButton').click();
    await expect(page.locator('#projectPlaceDialog')).toBeVisible();
    await page.locator('#projectPlaceClose').click();
    await expect(page.locator('#projectPlaceDialog')).toBeHidden();
    await expect(page.locator('#landingOpenMenuButton')).not.toHaveAttribute('aria-busy', 'true');
    fixture.release();
    await expect(page.locator('body')).toHaveAttribute('data-entry-ready', 'true');
    await expect(page.locator('#projectPlaceDialog')).toBeHidden();
    await expect(page.locator('#startHome')).toBeVisible();
  } finally { await fixture.close(); }
});

test('an early folder action leaves a fresh press when the browser refuses a delayed chooser', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers chooser recovery.');
  await page.addInitScript(() => {
    window.__chooserCalls = 0;
    window.showDirectoryPicker = async () => {
      window.__chooserCalls += 1;
      if (window.__chooserCalls === 1) throw new window.DOMException('A fresh press is required.', 'NotAllowedError');
      return { name: 'Fresh folder' };
    };
  });
  const fixture = await split();
  try {
    await held(page, fixture);
    await page.locator('#landingOpenMenuButton').click();
    await page.locator('#projectPlaceComputer').click();
    await expect(page.locator('#projectPlaceComputer')).toHaveAttribute('aria-busy', 'true');
    fixture.release();
    await expect.poll(() => page.evaluate(() => window.__chooserCalls)).toBe(1);
    await expect(page.locator('#projectPlaceDialog')).toBeVisible();
    await expect(page.locator('#projectPlaceComputer')).toBeFocused();
    await page.locator('#projectPlaceComputer').click();
    await expect.poll(() => page.evaluate(() => window.__chooserCalls)).toBe(2);
  } finally { await fixture.close(); }
});

test('an early file drop is taken before the app script on Home, the board and diagrams', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers the held startup script.');
  const bundle = createBundle(model);
  const archive = [...makeZip([
    { name: 'BOARD.md', source: bundle.boardSource },
    { name: 'KANBAN-CONFIG.md', source: bundle.configSource },
    { name: 'KANBAN-HISTORY.md', source: bundle.historySource },
  ])];
  for (const route of ['', '#board', '#diagrams']) {
    const fixture = await split({ app: true });
    try {
      await held(page, fixture, route);
      expect(await page.evaluate((archive) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([new Uint8Array(archive)], 'early.zip', { type: 'application/zip' }));
        return ['dragenter', 'dragover', 'drop'].map((type) => {
          const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer });
          document.body.dispatchEvent(event);
          return event.defaultPrevented;
        });
      }, archive)).toEqual([true, true, true]);
      await expect(page.locator('body')).not.toHaveAttribute('data-entry-ready');
      fixture.release();
      await expect(page.locator('.kanban-card')).toHaveCount(6);
      await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
    } finally { await fixture.close(); }
  }
});

test('the editor waiting state uses its own theme and never shows the site or a routine toast', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers editor themes.');
  for (const theme of ['light', 'dark', 'high-contrast', 'high-contrast-light']) {
    const fixture = await split({ host: true, theme });
    try {
      await held(page, fixture);
      await expect(page.locator('#entryWaiting')).toBeVisible();
      await expect(page.locator('#startHeader')).toBeHidden();
      await expect(page.locator('#startHome')).toBeHidden();
      await expect(page.locator('#welcomePanel')).toBeHidden();
      await expect(page.locator('#entryWaiting')).toHaveCSS('height', '56px');
      expect(await page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor))
        .toBe(theme === 'dark' || theme === 'high-contrast' ? 'oklch(0.182 0.014 290)' : 'rgb(255, 255, 255)');
      fixture.release();
      await expect(page.locator('#appShell')).toBeVisible();
      await expect(page.locator('#welcomePanel')).toBeHidden();
      await expect(page.locator('[data-card-id="AO-001"]')).toBeVisible();
      await noToast(page);
      await expect(page.locator('#statusMessage')).toContainText('Board ready.');
      await expect(page.locator('#entryActionStatus')).toHaveText('');
    } finally { await fixture.close(); }
  }
});

test('the editor shows a calm delayed indicator without motion when requested', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers reduced motion.');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const fixture = await split({ host: true });
  try {
    await held(page, fixture);
    await waiting(page);
    await expect(page.locator('#entryWaiting')).toHaveAttribute('data-delayed', 'true');
    await expect(page.locator('#entryWaiting .entry-waiting-dot')).toHaveCSS('animation-name', 'none');
  } finally { await fixture.close(); }
});

test('a real project name is cached from the first paint, follows rename and clears when it is gone', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers project cache lifecycle.');
  await page.addInitScript(() => Object.defineProperty(navigator, 'serviceWorker', { value: undefined }));
  const fixture = await split();
  try {
    await held(page, fixture);
    fixture.release();
    await page.locator('#startNewBoardButton').click();
    await expect(page.locator('#draftBoardHeading')).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBeTruthy();
    await page.locator('#boardActionsToggle').click();
    await page.locator('#projectRenameButton').click();
    await page.locator('#projectRenameName').fill('Garden plan');
    await page.locator('#projectRenameForm').getByRole('button', { name: 'Rename' }).click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBe('Garden plan');
    await expect(page.locator('#projectRenameDialog')).toBeHidden();
    await expect.poll(() => page.evaluate(() => window.history.state?.ledgerboardOverlay)).toBeUndefined();
    fixture.hold();
    await held(page, fixture, '?return=1');
    await expect(page.locator('#startContinue')).toHaveText('Continue Garden plan');
    await expect(page.locator('#startContinue')).toBeVisible();
    fixture.release();
    await expect.poll(() => page.evaluate(() => window.LedgerBoardEntry?.recentKnown())).toBe(true);
    await expect(page.locator('#startContinue')).toHaveText('Continue Garden plan');
    await page.evaluate(async () => {
      const store = window.LedgerBoardProjectStorage.createStore();
      const active = await store.active();
      await store.erase(active.id);
      store.close();
    });
    await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBeNull();
    await page.evaluate(() => localStorage.setItem('ledgerboard.start.project', 'Garden plan'));
    fixture.hold();
    await held(page, fixture, '?gone=1');
    await expect(page.locator('#startContinue')).toHaveText('Continue Garden plan');
    fixture.release();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBeNull();
    await expect(page.locator('#startContinue')).toBeHidden();
  } finally { await fixture.close(); }
});

test('a folder project name is in the first row, follows rename and clears when disconnected', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers remembered folder handles.');
  await page.setViewportSize({ width: 390, height: 844 });
  await folder(page);
  const fixture = await split();
  try {
    await held(page, fixture);
    fixture.release();
    await connectFolder(page);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBe('Garden plan');
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
      fixture.hold();
      await held(page, fixture, `?return=${width}`);
      await expect(page.locator('#startContinue')).toHaveText('Continue Garden plan');
      await expect(page.locator('#startContinue')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const first = await heroButtons(page);
      fixture.release();
      await expect.poll(() => page.evaluate(() => window.LedgerBoardEntry?.recentKnown())).toBe(true);
      await expect(page.locator('#startContinue')).toHaveText('Continue Garden plan');
      expect(await heroButtons(page)).toEqual(first);
    }
    fixture.hold();
    await held(page, fixture, 'about/?early=1');
    await expect(page.locator('#startContinue')).toHaveText('Continue Garden plan');
    await page.locator('#startContinue').click();
    await expect(page.locator('#startContinue')).toHaveAttribute('aria-busy', 'true');
    fixture.release();
    await expect(page.locator('#projectName')).toHaveText('Garden plan');
    await expect(page.locator('#boardView')).toBeVisible();
    await expect(page.locator('#boardActionsToggle')).toBeVisible();
    await page.locator('#boardActionsToggle').click();
    await page.locator('#boardRenameButton').click();
    await page.locator('#configBoardTitle').fill('Garden revised');
    await page.locator('#configBoardTitle').blur();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBe('Garden revised');
    await saveNow(page);
    await page.locator('#settingsCloseButton').click();
    await page.locator('#startHomeLink').click();
    await expect(page.locator('#startContinue')).toHaveText('Continue Garden revised');
    fixture.hold();
    await held(page, fixture, '?renamed=1');
    await expect(page.locator('#startContinue')).toHaveText('Continue Garden revised');
    fixture.release();
    await page.locator('#startContinue').click();
    await page.locator('#boardActionsToggle').click();
    await page.locator('#disconnectBoardButton').click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBeNull();
    await page.locator('#startHomeLink').click();
    await expect(page.locator('#startResume')).toBeHidden();
  } finally { await fixture.close(); }
});

for (const kind of ['board', 'folder', 'diagram']) {
  for (const route of ['', 'about/', '#home', '#files']) {
    test(`Continue keeps the ${kind} project and opens it before, during and after startup at ${route || 'the start page'}`, async ({ page, browserName }) => {
      test.skip(kind === 'folder' && browserName !== 'chromium', 'Folder handles are covered in Chromium.');
      test.setTimeout(60_000);
      await page.setViewportSize({ width: 390, height: 844 });
      await startupGate(page);
      if (kind === 'folder') await folder(page);
      else await page.addInitScript(() => Object.defineProperty(navigator, 'serviceWorker', { value: undefined }));
      const fixture = await split();
      const address = (key) => route.startsWith('#') ? `?${key}=1${route}` : `${route}?${key}=1`;
      const title = kind === 'folder' ? 'Garden plan' : kind === 'diagram' ? 'Sketch plan' : 'Untitled project';
      const icon = kind === 'diagram' ? '#start-diagram-icon' : '#start-board-icon';
      try {
        await held(page, fixture);
        fixture.release();
        if (kind === 'folder') await connectFolder(page);
        else if (kind === 'diagram') {
          await page.locator('#startNewDiagramButton').click();
          await expect(page.locator('#studioCanvas')).toBeVisible();
          const input = page.getByTestId('topbar-title-input');
          await expect(input).toBeVisible();
          await input.fill(title);
          await input.press('Enter');
          await expect(page.getByTestId('topbar-title')).toHaveText(title);
          await expect.poll(() => page.evaluate(() => window.LedgerBoardProjectStorage.createStore().active().then((project) => project?.diagramTitle))).toBe(title);
        } else {
          await page.locator('#startNewBoardButton').click();
          await expect(page.locator('#draftBoardHeading')).toBeVisible();
        }
        await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBe(title);
        await expect.poll(() => page.evaluate(() => window.LedgerBoardEntry?.recentKnown())).toBe(true);
        if (kind !== 'folder') await expect.poll(() => page.evaluate(() => window.LedgerBoardProjectStorage.createStore().active().then((project) => project?.kind))).toBe(kind === 'diagram' ? 'diagram' : 'board');

        let baseline;
        for (const moment of ['early', 'immediate', 'late']) {
          await page.evaluate((kind) => {
            window.sessionStorage.setItem(kind === 'folder' ? 'ledgerboard-test-hold-folder' : 'ledgerboard-test-hold-project', 'true');
          }, kind);
          fixture.hold();
          await held(page, fixture, address(moment));
          const link = page.locator('#startContinue');
          await expect(link).toHaveText(`Continue ${title}`);
          await expect(link).toBeVisible();
          await page.evaluate(() => Promise.all([
            document.fonts.load('400 16px Schibsted'), document.fonts.load("400 16px 'Atkinson Mono'"),
          ]));
          const buttons = await heroButtons(page);
          const first = await continueControl(page);
          expect(first.text).toBe(`Continue ${title}`);
          expect(first.icon).toBe(icon);
          if (kind === 'diagram') expect(first.href).toMatch(/diagram\/|#diagrams$/);
          if (baseline) expect(buttons).toEqual(baseline);
          else baseline = buttons;
          if (moment === 'early') {
            await link.click();
            await expect(link).toHaveAttribute('aria-busy', 'true');
          }
          fixture.release();
          await expect.poll(() => page.evaluate(() => window.__startupGate.reached)).toBe(true);
          if (moment !== 'early') {
            await expect(link).toHaveText(`Continue ${title}`);
            await expect(link).toBeVisible();
            expect(await heroButtons(page)).toEqual(baseline);
            expect(await continueControl(page)).toEqual(first);
          }
          if (moment === 'immediate') await link.click();
          if (moment !== 'late') await expect(page.locator('#welcomeTitle')).toBeHidden();
          await page.evaluate(() => window.__startupGate.release());
          await expect.poll(() => page.evaluate(() => window.__startupGate.ready)).toBe(true);
          if (moment === 'late') {
            await expect(link).toHaveText(`Continue ${title}`);
            await expect(link).toBeVisible();
            expect(await heroButtons(page)).toEqual(baseline);
            expect(await continueControl(page)).toEqual(first);
            await link.click();
          }
          if (kind === 'diagram') {
            await expect(page.locator('#diagramsView')).toBeVisible();
            await expect(page.locator('#studioHome')).toBeVisible();
          } else {
            await expect(page.locator('#boardView')).toBeVisible();
            await expect(page.locator('#kanbanBoard')).toBeVisible();
            await expect(page.locator('#welcomeTitle')).toBeHidden();
            if (kind === 'folder') await expect(page.locator('#projectName')).toHaveText(title);
          }
          await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBe(title);
        }
      } finally { await fixture.close(); }
    });
  }
}

for (const [target, route] of ['BOARD.md', 'Folder name'].flatMap((target) =>
  ['', 'about/', '#home', '#files', '#board'].map((route) => [target, route]))) {
  test(`a temporarily missing ${target === 'BOARD.md' ? 'board file' : 'folder'} keeps Continue and retries at ${route || 'the start page'}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'The Chromium matrix covers remembered folder handles.');
    await startupGate(page);
    await folder(page);
    const fixture = await split();
    try {
      await held(page, fixture);
      fixture.release();
      await connectFolder(page);
      await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBe('Garden plan');
      const source = target === 'BOARD.md' ? await page.evaluate(async () => {
        const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('Folder name');
        return (await (await directory.getFileHandle('BOARD.md')).getFile()).text();
      }) : null;
      await page.evaluate(async (target) => {
        const root = await navigator.storage.getDirectory();
        if (target === 'Folder name') window.sessionStorage.setItem('ledgerboard-test-folder-away', 'true');
        else {
          const directory = await root.getDirectoryHandle('Folder name');
          await directory.removeEntry(target);
        }
      }, target);
      fixture.hold();
      const address = (key) => route.startsWith('#') ? `?${key}=1${route}` : `${route}?${key}=1`;
      await held(page, fixture, address('gone'));
      await expect(page.locator('#startContinue')).toHaveText('Continue Garden plan');
      if (route === '#board') await expect(page.locator('#entryWaiting')).toBeVisible();
      else await expect(page.locator('#startContinue')).toBeVisible();
      fixture.release();
      await expect.poll(() => page.evaluate(() => window.__startupGate.ready)).toBe(true);
      if (route !== '#board') {
        await expect(page.locator('#startHome')).toBeVisible();
        await expect(page.locator('#startContinue')).toHaveText('Continue Garden plan');
        await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
        await expect(page.locator('#toastRegion')).toHaveText('');
        await page.locator('#startContinue').click();
      }
      await expect(page.locator('#welcomePanel')).toBeVisible();
      await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
      await expect(page.locator('#welcomeTitle')).toHaveText(target === 'BOARD.md' ? 'BOARD.md is missing from Folder name' : 'Folder name cannot be found');
      await expect(page.locator(target === 'BOARD.md' ? '#welcomeRetryButton' : '#welcomeConnectButton'))
        .toHaveText(target === 'BOARD.md' ? 'Try again' : 'Choose the folder');
      await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBe('Garden plan');
      await page.evaluate(async ({ target, source }) => {
        if (target === 'Folder name') window.sessionStorage.removeItem('ledgerboard-test-folder-away');
        else {
          const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('Folder name');
          const handle = await directory.getFileHandle('BOARD.md', { create: true });
          const writable = await handle.createWritable();
          await writable.write(source);
          await writable.close();
        }
      }, { target, source });
      fixture.hold();
      await held(page, fixture, address('restored'));
      await expect(page.locator('#startContinue')).toHaveText('Continue Garden plan');
      if (route !== '#board') await expect(page.locator('#startContinue')).toBeVisible();
      fixture.release();
      if (route !== '#board') {
        await expect(page.locator('#startContinue')).toBeVisible();
        await page.locator('#startContinue').click();
      }
      await expect(page.locator('#projectName')).toHaveText('Garden plan');
      await expect(page.locator('#boardView')).toBeVisible();
      await expect(page.locator('#kanbanBoard .kanban-card')).toHaveCount(6);
      await expect.poll(() => page.evaluate(() => window.sessionStorage.getItem('ledgerboard-test-folder-choosers'))).toBe('1');
      await expect.poll(() => page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBe('Garden plan');
    } finally { await fixture.close(); }
  });
}

test('the sample diagram address finishes in the requested studio', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The Chromium matrix covers the final diagram address.');
  const fixture = await split();
  try {
    await held(page, fixture, '#sample/diagram/signup-flow');
    await waiting(page);
    fixture.release();
    await expect(page.locator('#studioCanvas')).toBeVisible();
    await expect(page.locator('#studioScene')).toContainText('Open form');
  } finally { await fixture.close(); }
});
