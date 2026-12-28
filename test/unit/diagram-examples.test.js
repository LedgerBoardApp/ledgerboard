'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const modules = Promise.all([
  import('../../src/webview/diagram-examples.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
  import('../../src/webview/diagram-codec.mjs'),
  import('../../src/webview/diagram-routing.mjs'),
  import('../../src/webview/diagram-layout.mjs'),
  import('../../src/webview/diagram-tidy.mjs'),
  import('../../src/webview/diagram-catalog.mjs'),
  import('../../src/webview/diagram-render.mjs'),
  import('../../src/webview/diagram-geometry.mjs'),
  import('../../src/webview/diagram-containers.mjs'),
  import('../../src/webview/diagram-edits.mjs'),
]).then(entries => Object.assign({}, ...entries));

function moved(document, changes) {
  return { ...document, pages: { ...document.pages, p1: { ...document.pages.p1, objects: Object.fromEntries(
    Object.entries(document.pages.p1.objects).map(([id, object]) => {
      const change = changes[id];
      return [id, change ? { ...object, box: [object.box[0] + change[0], object.box[1] + change[1], ...object.box.slice(2)] } : object];
    }),
  ) } } };
}

test('the starting points are ordered and each drawing uses rounded elbows even when aligned', async () => {
  const D = await modules;
  assert.deepEqual(D.diagramStartingPoints.map(item => item.id), [
    'launch-flow', 'swimlanes', 'decision-tree', 'sequence', 'org-chart', 'site-map', 'screen-sketch',
    'hosting-on-azure', 'company-network', 'aks-baseline', 'chat-with-data', 'hosting-on-aws',
    'three-tier', 'newsletter-on-aws', 'hosting-on-gcp', 'signup-reporting',
  ]);
  for (const { id } of D.diagramStartingPoints) {
    const drawing = D.exampleDiagram(id);
    const page = drawing.pages.p1;
    const arrows = Object.entries(page.objects).filter(([, object]) => object.kind === 'arrow' || object.kind === 'line');
    assert.ok(arrows.length, `${id} has arrows`);
    for (const [key, arrow] of arrows) {
      assert.equal(arrow.style.routing, 'elbow', `${id}: ${key}`);
      assert.equal(arrow.style.cornerRadius, 8, `${id}: ${key}`);
    }
    assert.deepEqual(D.readDiagram(D.writeDiagram(drawing)).document, drawing, `${id} round-trips`);
  }
});

test('cloud starting points keep built-in art unless official icons are explicitly selected', async () => {
  const D = await modules;
  for (const [template, provider, id, expected] of [
    ['hosting-on-azure', 'azure', 'key-vault', 'secrets'], ['hosting-on-aws', 'aws', 's3', 'site'],
    ['hosting-on-gcp', 'google', 'pub-sub', 'events'],
  ]) {
    const drawing = D.exampleDiagram(template);
    assert.equal(D.cloudTemplateProvider(template), provider);
    assert.ok(drawing.pages.p1.objects[expected].shape.startsWith('services.'));
    const available = [{ id: `${provider}-icons`, shapes: [{ id, name: id }] }];
    const changed = D.officialExampleIcons(drawing, template, available);
    assert.equal(changed.pages.p1.objects[expected].shape, `${provider}-icons.${id}`);
    assert.ok(drawing.pages.p1.objects[expected].shape.startsWith('services.'));
    assert.equal(changed.pages.p1.objects.visitors.shape, 'services.people');
  }
  assert.equal(D.cloudTemplateProvider('launch-flow'), null);
});

test('every cloud template maps its official counterparts and leaves only unavailable artwork built in', async () => {
  const D = await modules;
  const mappings = {
    'hosting-on-azure': ['azure', { visitors: 'users', edge: 'front-door', site: 'static-web-apps', signin: 'external-identities', gateway: 'api-management', pages: 'container-apps', api: 'container-apps', replica: 'postgresql', accounts: 'postgresql', events: 'service-bus', mailer: 'function-app', secrets: 'key-vault', monitor: 'application-insights', emails: 'storage-account' }],
    'company-network': ['azure', { onprem: 'expressroute-circuits', vpn: 'virtual-network-gateways', fw: 'firewall', bastion: 'bastions', dns: 'dns-private-resolver', agw: 'application-gateway', aks: 'aks', vm: 'virtual-machine', sql: 'sql-managed-instance' }],
    'aks-baseline': ['azure', { user: 'users', agw: 'application-gateway', aks: 'aks', fw: 'firewall', acr: 'container-registry', kv: 'key-vault', sql: 'sql-database', mon: 'monitor' }],
    'chat-with-data': ['azure', { user: 'users', app: 'app-service', agent: 'foundry-agent-service', model: 'foundry', search: 'ai-search', cosmos: 'cosmos-db', blob: 'storage-account', kv: 'key-vault' }],
    'hosting-on-aws': ['aws', { visitors: 'users', edge: 'cloudfront', site: 's3', signin: 'cognito', gateway: 'api-gateway', pages: 'fargate', api: 'fargate', replica: 'aurora', accounts: 'aurora', events: 'sqs', mailer: 'lambda', secrets: 'secrets-manager', monitor: 'cloudwatch', emails: 's3' }],
    'three-tier': ['aws', { user: 'users', dns: 'route-53', elb: 'application-load-balancer', a1: 'fargate', a2: 'fargate', d1: 'aurora', d2: 'aurora' }],
    'newsletter-on-aws': ['aws', { site: 'users', api: 'api-gateway', fn: 'lambda', bus: 'eventbridge', q: 'sqs', sfn: 'step-functions', sns: 'sns', ddb: 'dynamodb' }],
    'hosting-on-gcp': ['google', { edge: 'cloud-cdn', site: 'cloud-storage', signin: 'identity-platform', gateway: 'apigee', pages: 'gke', api: 'gke', replica: 'alloydb', accounts: 'alloydb', events: 'pub-sub', mailer: 'run-functions', secrets: 'secret-manager', monitor: 'monitoring', emails: 'cloud-storage' }],
    'signup-reporting': ['google', { ps: 'pub-sub', df: 'dataflow', bq: 'bigquery', lk: 'looker', vx: 'vertex-ai', gcs: 'cloud-storage', obs: 'monitoring' }],
  };
  for (const [id, [provider, expected]] of Object.entries(mappings)) {
    const document = D.exampleDiagram(id);
    const shapes = [...new Set(Object.values(expected))].map(id => ({ id, name: id }));
    const changed = D.officialExampleIcons(document, id, [{ id: `${provider}-icons`, shapes }]);
    for (const [key, object] of Object.entries(changed.pages.p1.objects)) {
      if (object.kind !== 'shape' || !object.shape.startsWith('services.')) {
        if (expected[key]) assert.equal(object.shape, `${provider}-icons.${expected[key]}`, `${id}: ${key}`);
        continue;
      }
      assert.equal(expected[key], undefined, `${id}: ${key} has an official counterpart`);
    }
    if (id === 'aks-baseline') assert.equal(changed.pages.p1.objects.mi.shape, 'services.shield');
    if (provider === 'google') assert.equal(changed.pages.p1.objects[id === 'hosting-on-gcp' ? 'visitors' : 'site'].shape, 'services.people');
  }
});

test('moving an aligned cloud or flow shape keeps its line orthogonal without changing existing drawings', async () => {
  const D = await modules;
  for (const [id, edge, shape] of [['hosting-on-azure', 'visitors-edge', 'edge'], ['launch-flow', 'start-ready', 'ready'],
    ['sequence', 'm1', 'api-line']]) {
    const document = D.exampleDiagram(id);
    const original = document.pages.p1;
    const { x, y } = D.connectorGeometry(original, edge).end;
    assert.ok(Number.isFinite(x) && Number.isFinite(y), `${id}: ${edge} renders`);
    const object = original.objects[shape];
    const moved = D.applyTransaction(document, [{ op: 'putObject', page: 'p1', id: shape,
      object: { ...object, box: [object.box[0], object.box[1] + 31, ...object.box.slice(2)] } }]).document;
    const geometry = D.connectorGeometry(moved.pages.p1, edge);
    assert.ok(geometry.points.every((point, index) => !index || point.x === geometry.points[index - 1].x
      || point.y === geometry.points[index - 1].y), `${id}: ${edge} stays orthogonal`);
    assert.equal(D.connectorGeometry(original, edge).routing, 'elbow');
  }
  const existing = D.exampleDiagram('launch-flow');
  existing.pages.p1.objects['start-ready'].style.routing = 'straight';
  assert.equal(D.connectorGeometry(existing.pages.p1, 'start-ready').routing, 'straight');
});

test('the hand-drawn sequence, swimlanes and sketch hold together under tidy and automatic layout', async () => {
  const D = await modules;
  for (const id of ['sequence', 'swimlanes', 'screen-sketch']) {
    const drawing = D.exampleDiagram(id);
    assert.deepEqual(D.tidyDiagram(drawing, 'p1').operations, [], id);
    assert.deepEqual(D.diagramLayout(drawing, 'p1').operations, [], id);
    const groups = Object.values(drawing.pages.p1.objects).filter(object => object.kind === 'group');
    assert.ok(groups.length, `${id} has a group`);
  }
});

test('close starting-point shapes find right-angled routes without a fallback warning', async () => {
  const D = await modules;
  for (const [id, edge, changes] of [
    ['site-map', 'pricing-plans', { plans: [-60, -48], contact: [16, 68] }],
    ['hosting-on-azure', 'net-secrets', { gateway: [36, 48], secrets: [-8, 4] }],
    ['hosting-on-azure', 'gateway-pages', { monitor: [32, -20], signin: [40, -4] }],
  ]) {
    const page = moved(D.exampleDiagram(id), changes).pages.p1;
    const route = D.connectorRoutes(page).get(edge);
    assert.equal(route.fallback, false, `${id}: ${edge} has room to route`);
    assert.ok(route.points.every((point, index) => !index || point[0] === route.points[index - 1][0]
      || point[1] === route.points[index - 1][1]), `${id}: ${edge} stays at right angles`);
  }
});

test('a flowchart label stays near its line instead of crossing the diamond or moving to the other shape', async () => {
  const D = await modules;
  for (const shift of [[12, 0], [12, 4]]) {
    const page = moved(D.exampleDiagram('launch-flow'), { ready: shift }).pages.p1;
    const geometry = D.connectorGeometry(page, 'ready-launch');
    const label = D.connectorLabelBox(page, 'ready-launch');
    const [x, y] = [label.x + label.width / 2, label.y + label.height / 2];
    assert.ok(Math.hypot(x - geometry.label.x, y - geometry.label.y) < 40, `Yes stays beside its line after ${shift}`);
    const leader = D.renderObject(page, 'ready-launch').children.find(child => child.attrs?.['data-label-leader'] === 'true');
    assert.equal(leader, undefined, `the label needs no helper through Ready? after ${shift}`);
  }
});

test('short labels find clear room beside close shapes instead of covering them', async () => {
  const D = await modules;
  const measure = (text, options) => text.length * (options?.fontSize ?? 16) * 0.55;
  for (const [id, edge, changes, shapes] of [
    ['launch-flow', 'ready-launch', { refine: [-44, -20], launch: [-36, 4] }, ['ready', 'launch']],
    ['swimlanes', 'intime-pay', { intime: [-36, 48] }, ['intime', 'pay']],
  ]) {
    const page = moved(D.exampleDiagram(id), changes).pages.p1;
    const label = D.connectorLabelBox(page, edge, { measure });
    const bounds = [label.x, label.y, label.x + label.width, label.y + label.height];
    for (const shape of shapes) {
      assert.equal(D.polygonIntersectsBounds(D.nodeOutline(page.objects[shape]), bounds), false,
        `${id}: ${edge} does not cover ${shape}`);
    }
  }
});

test('starter boundaries stay put when a member moves inside and grow only across an edge', async () => {
  const D = await modules;
  for (const [id, member, frame] of [['swimlanes', 'pay', 'finance'], ['three-tier', 'elb', 'pub'],
    ['hosting-on-azure', 'api', 'app'], ['hosting-on-aws', 'api', 'app'], ['hosting-on-gcp', 'api', 'app']]) {
    const document = D.exampleDiagram(id);
    const page = document.pages.p1;
    const group = Object.entries(page.objects).find(([, object]) => D.containerOf(object)?.frame === frame);
    assert.equal(D.containerOf(group[1]).fit, false, `${id}: ${frame} has a fixed size`);
    const old = page.objects[frame].box;
    const object = page.objects[member];
    const change = (dx, dy) => D.applyTransaction(document, D.moveEdit(document, 'p1', [member], dx, dy).operations).document;
    assert.equal(change(8, 4).pages.p1.objects[frame].box.join(','), old.join(','),
      `${id}: ${frame} does not shrink or move for an internal change`);
    const dx = old[0] + old[2] - object.box[0] - object.box[2] + 8;
    const grown = change(dx, 0).pages.p1.objects[frame].box;
    assert.ok(grown[0] + grown[2] > old[0] + old[2], `${id}: ${frame} grows when its member crosses the edge`);
  }
});
