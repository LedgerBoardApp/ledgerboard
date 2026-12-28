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
  assert.match(field(form, 'version').attributes.description, /About LedgerBoard/);
  assert.equal(field(form, 'version').validations.required, true);
  assert.match(field(form, 'environment').attributes.label, /browser|VS Code/i);
  assert.match(field(form, 'environment').attributes.description, /operating system/i);
  assert.equal(field(form, 'environment').validations.required, true);
  assert.equal(field(form, 'steps').validations.required, true);
  assert.equal(field(form, 'actual').validations.required, true);
  assert.equal(field(form, 'expected').validations.required, true);
  assert.equal(field(form, 'validation').validations?.required ?? false, false);
  assert.doesNotMatch(read('.github/ISSUE_TEMPLATE/bug.yml'), /:\s+Result of LedgerBoard: Validate Board Bundle\./);
  assert.match(read('SUPPORT.md'), /About LedgerBoard/);
  assert.match(read('SUPPORT.md'), /About this build/);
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

test('the short README uses sharp, light-theme product pictures that stay out of the extension', () => {
  const readme = read('README.md');
  assert.ok(readme.trimEnd().split('\n').length <= 120);
  for (const name of ['board.png', 'diagram.png', 'ticket-diagram.png']) {
    assert.match(readme, new RegExp(`!\\[[^\\]]+\\]\\(images/${name.replace('.', '\\.')}\\)`));
    const image = fs.readFileSync(repositoryPath('images', name));
    assert.equal(image.readUInt32BE(0), 0x89504e47);
    assert.ok(image.readUInt32BE(16) >= 1000, `${name} must be sharp on a high-density screen`);
    assert.ok(image.length < 400 * 1024, `${name} is too large`);
  }
  assert.match(readme, /Secrets service selected and the Azure shapes tab open/);
  const refresh = read('scripts/refresh-public-pictures.mjs');
  assert.match(refresh, /data-object-id="secrets"/);
  assert.match(refresh, /selection\.includes\('secrets'\)/);
  assert.match(readme, /https:\/\/github\.com\/LedgerBoardApp\/ledgerboard\/issues\/new\/choose/);
  assert.doesNotMatch(readme, /canonical application URL|product-origin runbook/);
});

test('cloud guides distinguish web projects from VS Code diagram copies and describe local fallback', () => {
  const cloud = read('docs/diagram-cloud-storage.md');
  assert.match(cloud, /In the web app, whole projects can live in OneDrive or GitHub\./);
  assert.match(cloud, /In VS Code, separate copies of a\s+drawing can live in OneDrive;\s+a cloned repository is just files\./);
  assert.match(read('docs/diagrams/README.md'), /If GitHub sign-in is switched off or cannot be reached,\s+your work stays on this device\./);
});

test('README guides and the starting-points link resolve to committed documentation', () => {
  const readme = read('README.md');
  for (const [, target] of readme.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    if (/^https?:/.test(target)) continue;
    const [relative, anchor] = target.split('#');
    const file = repositoryPath(...relative.split('/'));
    assert.ok(fs.existsSync(file), `README target is missing: ${target}`);
    if (anchor) {
      const contents = fs.readFileSync(file, 'utf8');
      const headings = [...contents.matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => heading.toLowerCase()
        .replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-'));
      assert.ok(headings.includes(anchor), `README heading is missing: ${target}`);
    }
  }
  assert.match(read('docs/diagrams/packs.md'), /\]\(README\.md#starting-points\)/);
  assert.match(read('docs/diagrams/README.md'), /^### Starting points$/m);
  assert.match(read('docs/releasing.md'), /node scripts\/refresh-public-pictures\.mjs/);
});

test('the public 404 is small, self-contained and links from any depth in both themes', () => {
  const files = new Map(createPagesArtifact().map(({ name, content }) => [name, content]));
  const html = files.get('404.html').toString();
  assert.ok(Buffer.byteLength(html) < 20_000);
  assert.match(html, /<title>Page not found · LedgerBoard<\/title>/);
  assert.match(html, /<h1[^>]*>[^<]*not[^<]*<\/h1>/i);
  assert.match(html, /prefers-color-scheme:\s*dark/);
  assert.match(html, /font-weight:\s*400 900/);
  assert.match(html, /h1[^}]*font-weight:\s*820/);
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
  const errorPage = () => new globalThis.Response('Page not found', { headers: { 'Content-Type': 'text/html' } });
  const known = new globalThis.Response('Known page');
  vm.runInNewContext(files.get('sw.js').toString(), {
    Object, URL, Promise, Response: globalThis.Response, Set,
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
