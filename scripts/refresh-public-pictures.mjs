#!/usr/bin/env node
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { buildWebviewHtml } = require('./build-webview.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targets = {
  board: path.join(root, 'images', 'board.png'),
  diagram: path.join(root, 'images', 'diagram.png'),
  ticket: path.join(root, 'images', 'ticket-diagram.png'),
  social: path.join(root, '.github', 'pages', 'social.png'),
};
const limit = 400 * 1024;

async function serve(html) {
  const server = createServer((request, response) => {
    if (request.url === '/favicon.ico') { response.writeHead(204); response.end(); return; }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(html);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }) };
}

async function sample(browser, url, viewport = { width: 1280, height: 820 }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${url}#example`, { waitUntil: 'load' });
  await page.waitForFunction(() => globalThis.document.getElementById('boardTitle')?.textContent === 'Website launch');
  await page.locator('[data-sample-link="AO-007"] svg[viewBox]').waitFor({ state: 'visible' });
  await page.evaluate(() => globalThis.document.fonts.ready);
  await page.waitForFunction(() => !globalThis.document.querySelector('#toastRegion')?.textContent.trim());
  return { context, page };
}

async function columnEdge(page, card, preferred) {
  const columns = await page.locator('.kanban-column').evaluateAll((nodes) => nodes.map((node) => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x, right: rect.right };
  }));
  if (card) {
    const x = await card.evaluate((node) => node.closest('.kanban-column')?.getBoundingClientRect().x);
    if (Number.isFinite(x)) return Math.max(0, Math.ceil(x));
  }
  const column = columns.filter((entry) => entry.x < preferred + 180)
    .sort((left, right) => Math.abs(left.x - preferred) - Math.abs(right.x - preferred))[0];
  if (!column) throw new Error('The sample board column could not be found for the public picture.');
  return Math.max(0, Math.ceil(column.x));
}

async function picture(page, target, options = {}) {
  const image = await page.screenshot({ animations: 'disabled', caret: 'hide', ...options });
  if (image.length >= limit) {
    const scaled = await page.evaluate(async ({ source, scales }) => {
      const image = new globalThis.Image();
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const canvas = globalThis.document.createElement('canvas');
      return scales.map((scale) => {
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png').split(',')[1];
      });
    }, { source: image.toString('base64'), scales: [.9, .82, .75, .68] });
    for (const value of scaled) {
      const smaller = Buffer.from(value, 'base64');
      if (smaller.length < limit) return smaller;
    }
    throw new Error(`${target} is ${Buffer.from(scaled.at(-1), 'base64').length} bytes; it must be under 400 KB.`);
  }
  return image;
}

async function social(browser, board) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1, colorScheme: 'light', reducedMotion: 'reduce' });
  const page = await context.newPage();
  const font = (await readFile(path.join(root, 'fonts', 'SchibstedGrotesk-latin.woff2'))).toString('base64');
  const logo = await readFile(path.join(root, 'images', 'icon.svg'), 'utf8');
  await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
    @font-face{font-family:Schibsted;src:url(data:font/woff2;base64,${font}) format("woff2");font-weight:100 900}
    *{box-sizing:border-box}body{margin:0}#social{position:relative;width:1200px;height:630px;overflow:hidden;background:#fff;color:#231f2e;font-family:Schibsted,sans-serif}
    .brand{position:absolute;left:56px;top:44px;display:flex;gap:13px;align-items:center;font-size:29px;font-weight:750;letter-spacing:-.025em}
    .brand svg{width:46px;height:46px}
    h1{position:absolute;left:52px;top:151px;margin:0;font-size:66px;font-weight:820;line-height:.99;letter-spacing:-.045em}
    .fine{position:absolute;left:56px;bottom:72px;margin:0;color:#595365;font-size:22px;font-weight:550}
    .board{position:absolute;left:430px;top:123px;width:720px;height:472px;overflow:hidden;border-radius:20px;border:1px solid #e4dfe9;box-shadow:0 15px 40px -14px #30283c3d;background:#fff}
    .board img{display:block;width:100%;height:100%;object-fit:cover}
  </style></head><body><main id="social"><div class="brand">${logo}<span>LedgerBoard</span></div><h1>Put the<br>diagram on<br>the ticket.</h1><p class="fine">Free and open source.</p><div class="board"><img alt="" src="data:image/png;base64,${board.toString('base64')}"></div></main></body></html>`);
  await page.evaluate(() => globalThis.document.fonts.ready);
  const image = await page.locator('#social').screenshot({ animations: 'disabled', caret: 'hide' });
  await context.close();
  if (image.length >= 300 * 1024) throw new Error(`social.png is ${image.length} bytes; it must be under 300 KB.`);
  return image;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if ([...args].some((arg) => !['--social', '--pictures'].includes(arg)) || (args.has('--social') && args.has('--pictures'))) {
    throw new Error('Use no flags for all pictures, --social for the shared picture, or --pictures for the README pictures.');
  }
  const onlySocial = args.has('--social');
  const onlyPictures = args.has('--pictures');
  const preview = await serve(buildWebviewHtml());
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const board = await sample(browser, preview.url);
    try {
      if (!onlySocial) await writeFile(targets.board, await picture(board.page, 'board.png'));
      if (!onlyPictures) {
        const element = board.page.locator('[data-card-id="AO-007"]');
        const card = await element.boundingBox();
        const x = await columnEdge(board.page, element);
        const y = Math.max(100, Math.floor(card.y - 60));
        const crop = await board.page.screenshot({ clip: { x, y, width: Math.min(640, 1280 - x), height: 420 }, animations: 'disabled', caret: 'hide' });
        await writeFile(targets.social, await social(browser, crop));
      }
    } finally { await board.context.close(); }
    if (!onlySocial) {
      const studio = await sample(browser, preview.url, { width: 1100, height: 740 });
      try {
        await studio.page.goto(`${preview.url}#sample/diagram/hosting-on-azure`);
        const selected = studio.page.locator('#studioScene [data-object-id="secrets"]');
        await selected.waitFor({ state: 'visible' });
        const azure = studio.page.locator('#studioLibraryPanel [data-provider="azure"]');
        await azure.click();
        await azure.getAttribute('aria-selected').then((selected) => {
          if (selected !== 'true') throw new Error('The Azure shape tab did not open for the public picture.');
        });
        const icon = await studio.page.evaluate(() => {
          const store = globalThis.window.LedgerBoardStudio.store;
          const box = store.getState().page.objects.secrets.box;
          const size = Math.min(box[2], box[3] * 64 / 104);
          return store.canvas.worldToClient(box[0] + box[2] / 2, box[1] + size / 2);
        });
        await studio.page.mouse.click(...icon);
        await studio.page.waitForFunction(() => globalThis.window.LedgerBoardStudio.store.getState().selection.includes('secrets'));
        await studio.page.locator('#studioSelectionToolbar').waitFor({ state: 'visible' });
        await studio.page.evaluate(() => globalThis.document.fonts.ready);
        await writeFile(targets.diagram, await picture(studio.page, 'diagram.png'));
      } finally { await studio.context.close(); }
      const ticket = await sample(browser, preview.url);
      try {
        await ticket.page.locator('[data-card-id="AO-006"] h3').click();
        await ticket.page.locator('#cardDiagramChoose').click();
        await ticket.page.locator('#cardDiagramPicker').waitFor({ state: 'visible' });
        await ticket.page.locator('#cardDiagramChoices .card-diagram-choice').first().waitFor({ state: 'visible' });
        await ticket.page.locator('#cardDiagramSearch').scrollIntoViewIfNeeded();
        await ticket.page.evaluate(() => globalThis.window.scrollTo(0, 0));
        const panel = await ticket.page.locator('#cardDialog').boundingBox();
        const x = await columnEdge(ticket.page, null, panel.x - 360);
        const y = Math.max(0, Math.floor(panel.y - 8));
        const clip = { x, y, width: Math.min(1280 - x, Math.ceil(panel.x + panel.width - x)), height: Math.min(820 - y, Math.ceil(panel.height + 8)) };
        await writeFile(targets.ticket, await picture(ticket.page, 'ticket-diagram.png', { clip }));
      } finally { await ticket.context.close(); }
    }
    console.log(`Public pictures refreshed: ${Object.entries(targets).filter(([name]) => !onlySocial || name === 'social').filter(([name]) => !onlyPictures || name !== 'social').map(([name]) => name).join(', ')}`);
  } finally {
    await browser?.close();
    await preview.close();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
