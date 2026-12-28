const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const test = require('node:test');
const vm = require('node:vm');

const { repositoryPath } = require('../helpers/repository.js');
const { createPagesArtifact } = require('../../scripts/pages-site.js');

const yaml = createRequire(require.resolve('mocha'))('js-yaml');

function read(relative) {
  return fs.readFileSync(repositoryPath(...relative.split('/')), 'utf8');
}

function field(form, id) {
  return form.body.find((item) => item.id === id);
}

test('the bug form parses and lets web and VS Code users report without VS Code-only requirements', () => {
  const form = yaml.load(read('.github/ISSUE_TEMPLATE/bug.yml'));
  assert.equal(form.name, 'Bug report');
  assert.deepEqual(form.labels, ['bug']);
  assert.equal(field(form, 'where').type, 'dropdown');
  assert.deepEqual(field(form, 'where').attributes.options, ['ledgerboard.app', 'VS Code']);
  assert.equal(field(form, 'where').validations.required, true);
  assert.match(field(form, 'version').attributes.description, /About this build/);
  assert.equal(field(form, 'version').validations.required, true);
  assert.match(field(form, 'environment').attributes.label, /browser|VS Code/i);
  assert.match(field(form, 'environment').attributes.description, /operating system/i);
  assert.equal(field(form, 'environment').validations.required, true);
  assert.equal(field(form, 'steps').validations.required, true);
  assert.equal(field(form, 'actual').validations.required, true);
  assert.equal(field(form, 'expected').validations.required, true);
  assert.equal(field(form, 'validation').validations?.required ?? false, false);
  assert.doesNotMatch(read('.github/ISSUE_TEMPLATE/bug.yml'), /:\s+Result of LedgerBoard: Validate Board Bundle\./);
});

test('the public descriptions and share metadata agree across the start, diagram and about pages', () => {
  const files = new Map(createPagesArtifact().map(({ name, content }) => [name, content]));
  const manifest = JSON.parse(files.get('manifest.webmanifest').toString());
  const description = 'LedgerBoard is a Kanban board and a diagram studio. Use either one on its own, or link the two so a ticket shows its drawing.';
  assert.equal(manifest.description, description);
  for (const name of ['index.html', 'diagram/index.html', 'about/index.html']) {
    const html = files.get(name).toString();
    const value = (pattern) => html.match(pattern)?.[1];
    const canonical = name === 'diagram/index.html' ? 'https://ledgerboard.app/diagram/' : 'https://ledgerboard.app/';
    assert.equal(value(/<meta name="description" content="([^"]+)"/), description);
    assert.equal(value(/<meta property="og:description" content="([^"]+)"/), description);
    assert.equal(value(/<meta property="og:url" content="([^"]+)"/), canonical);
    assert.equal(value(/<meta name="twitter:card" content="([^"]+)"/), 'summary_large_image');
    assert.equal(value(/<meta property="og:image" content="([^"]+)"/), 'https://ledgerboard.app/social.png');
    assert.equal(value(/<meta property="og:image:width" content="([^"]+)"/), '1200');
    assert.equal(value(/<meta property="og:image:height" content="([^"]+)"/), '630');
    assert.match(value(/<meta property="og:image:alt" content="([^"]+)"/) ?? '', /board.*diagram|diagram.*board/i);
  }
  assert.ok(files.has('social.png'));
  const social = files.get('social.png');
  assert.equal(social.readUInt32BE(16), 1200);
  assert.equal(social.readUInt32BE(20), 630);
  assert.ok(social.length < 300 * 1024);
});

test('the public 404 is small, self-contained and links from any depth in both themes', () => {
  const files = new Map(createPagesArtifact().map(({ name, content }) => [name, content]));
  const html = files.get('404.html').toString();
  assert.ok(Buffer.byteLength(html) < 20_000);
  assert.match(html, /<title>[^<]*404[^<]*<\/title>/i);
  assert.match(html, /<h1[^>]*>[^<]*not[^<]*<\/h1>/i);
  assert.match(html, /prefers-color-scheme:\s*dark/);
  assert.doesNotMatch(html, /<script\b|<link[^>]+(?:stylesheet|preload)|<img\b[^>]+src="https?:/i);
  const links = [...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(links, ['/', '/#board']);
  assert.match(html, /start page/i);
  assert.match(html, /open the app/i);
});

test('the service worker keeps real routes and serves a 404 offline for unknown deep addresses', async () => {
  const files = new Map(createPagesArtifact().map(({ name, content }) => [name, content]));
  const handlers = {};
  const calls = [];
  const errorPage = () => new Response('Page not found', { headers: { 'Content-Type': 'text/html' } });
  const known = new Response('Known page');
  vm.runInNewContext(files.get('sw.js').toString(), {
    Object, URL, Promise, Response, Set,
    caches: { match: async (url) => {
      calls.push(url);
      if (url.endsWith('/404.html')) return errorPage();
      return known;
    } },
    fetch: async (request) => { throw new Error(`Offline: ${request.url}`); },
    self: { addEventListener: (name, handler) => { handlers[name] = handler; }, registration: { scope: 'https://ledgerboard.app/' } },
  });
  const navigate = async (pathname) => {
    let response;
    handlers.fetch({ request: { method: 'GET', mode: 'navigate', url: `https://ledgerboard.app${pathname}` },
      respondWith: (promise) => { response = promise; } });
    return response;
  };
  for (const route of ['/', '/index.html', '/diagram/', '/diagram/index.html', '/about/', '/about/index.html', '/draw/']) {
    assert.equal(await navigate(route), known);
  }
  for (const route of ['/missing', '/missing/deep/page', '/404.html']) {
    const response = await navigate(route);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), 'Page not found');
  }
  assert.ok(calls.includes('https://ledgerboard.app/404.html'));
  assert.ok(calls.includes('https://ledgerboard.app/diagram/index.html'));
  assert.ok(calls.includes('https://ledgerboard.app/about/index.html'));
});
