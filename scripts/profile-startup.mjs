#!/usr/bin/env node
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import { startHarness } from '../test/webview/harness/server.mjs';

const options = new Map(process.argv.slice(2).map((argument) => {
  const [name, value] = argument.split('=');
  return [name.replace(/^--/, ''), value ?? 'true'];
}));
if (options.has('help')) {
  process.stdout.write('Usage: node scripts/profile-startup.mjs [--repeat=5] [--cards=100] [--cpu=1]\n');
  process.exit(0);
}
const repeat = Number(options.get('repeat') ?? 5);
const cards = Number(options.get('cards') ?? 100);
const cpu = Number(options.get('cpu') ?? 1);
if (!Number.isInteger(repeat) || repeat < 1 || repeat > 50 || !Number.isInteger(cards) || cards < 0 || cards > 10_000
    || !Number.isInteger(cpu) || cpu < 1 || cpu > 20) {
  throw new Error('Use --repeat=1..50, --cards=0..10000 and --cpu=1..20.');
}

const html = readFileSync(new URL('../media/index.html', import.meta.url));
const harness = await startHarness();
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const samples = [];
  for (let index = 0; index < repeat; index += 1) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
      globalThis.ledgerboardStartupProfile = true;
      globalThis.__ledgerboardLongTasks = [];
      if (globalThis.PerformanceObserver) {
        new globalThis.PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            globalThis.__ledgerboardLongTasks.push({ startTime: entry.startTime, duration: entry.duration });
          }
        }).observe({ type: 'longtask', buffered: true });
      }
    });
    if (cpu !== 1) {
      const session = await context.newCDPSession(page);
      await session.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    }
    const started = performance.now();
    await page.goto(`${harness.url}?scenario=cold-start&cards=${cards}`, { waitUntil: 'load' });
    await page.locator('#addCardButton').waitFor({ state: 'visible' });
    await page.waitForFunction(() => performance.getEntriesByName('ledgerboard:first-action-ready').length > 0);
    const navigation = await page.evaluate(() => {
      const marks = Object.fromEntries(performance.getEntriesByType('mark')
        .filter(({ name }) => name.startsWith('ledgerboard:'))
        .map(({ name, startTime }) => [name.slice('ledgerboard:'.length), startTime]));
      const nav = performance.getEntriesByType('navigation')[0];
      return {
        marks,
        navigation: { response: nav.responseEnd, domContentLoaded: nav.domContentLoadedEventEnd, load: nav.loadEventEnd },
      };
    });
    const actionStarted = performance.now();
    await page.locator('#addCardButton').click();
    await page.locator('#cardDialog').waitFor({ state: 'visible' });
    const actionMs = performance.now() - actionStarted;
    const wallMs = performance.now() - started;
    const afterAction = await page.evaluate(() => ({
      firstAction: performance.getEntriesByName('ledgerboard:first-action')[0]?.startTime ?? null,
      longTasks: globalThis.__ledgerboardLongTasks,
    }));
    await page.locator('#cardDialog [aria-label="Close"]').click();
    const warmStarted = performance.now();
    await page.locator('#addCardButton').click();
    await page.locator('#cardDialog').waitFor({ state: 'visible' });
    const warmMs = performance.now() - warmStarted;
    if (errors.length) throw new Error(`Cold-start browser errors: ${errors.join('; ')}`);
    samples.push({ ...navigation, ...afterAction, actionMs, warmMs, wallMs });
    await context.close();
  }
  const keys = [...new Set(samples.flatMap((sample) => Object.keys(sample.marks)))];
  const values = (key) => samples.map((sample) => sample.marks[key]).filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  const median = (list) => list.length ? list[Math.floor(list.length / 2)] : null;
  const rounded = (number) => number === null ? null : Number(number.toFixed(1));
  const stages = Object.fromEntries(keys.map((key) => [key, {
    samples: values(key).length,
    medianMs: rounded(median(values(key))),
  }]));
  const elapsed = (start, end) => {
    const durations = samples.filter((sample) => Number.isFinite(sample.marks[start]) && Number.isFinite(sample.marks[end]))
      .map((sample) => sample.marks[end] - sample.marks[start]).sort((a, b) => a - b);
    return rounded(median(durations));
  };
  const metric = (name) => rounded(median(samples.map((sample) => sample[name]).sort((a, b) => a - b)));
  const navigation = (name) => rounded(median(samples.map((sample) => sample.navigation[name]).sort((a, b) => a - b)));
  const result = {
    repeat, cards, cpu, htmlBytes: html.byteLength, stages,
    navigation: { response: navigation('response'), domContentLoaded: navigation('domContentLoaded'), load: navigation('load') },
    boardFirstAction: stages['first-action-ready']?.medianMs ?? null,
    firstActionEvent: metric('firstAction'),
    webviewInitMs: elapsed('webview-start', 'webview-ready'),
    hiddenDiagramsMs: elapsed('diagrams-start', 'diagrams-ready'),
    hostDataMs: elapsed('host-data-start', 'host-data-ready'),
    boardDataMs: elapsed('board-load-start', 'board-parsed'),
    boardRenderMs: elapsed('board-parsed', 'board-rendered'),
    analyticsMs: elapsed('analytics-start', 'analytics-ready'),
    firstActionMs: metric('actionMs'),
    warmActionMs: metric('warmMs'),
    wallMs: metric('wallMs'),
    longTasks: samples.map((sample) => sample.longTasks),
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} finally {
  await browser?.close();
  await harness.close();
}
