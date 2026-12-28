import { applyTransaction } from './diagram-transaction.mjs';
import { endpointPosition } from './diagram-geometry.mjs';

const cell = { x: 100, y: 80, dx: 168, dy: 142 };
const serviceSize = [112, 104];
const services = Object.freeze({
  'az-users': 'people', 'aws-users': 'people', 'g-users': 'people',
  'az-front': 'internet', 'aws-cf': 'internet', 'g-net': 'internet',
  'az-web': 'web-page', 'az-app': 'web-page', 'aws-s3': 'storage', 'g-storage': 'storage',
  'az-ext': 'shield', 'az-mi': 'shield', 'aws-cognito': 'shield', 'g-sec': 'shield',
  'az-apim': 'gateway', 'aws-apigw': 'gateway', 'g-apigee': 'gateway',
  'az-aca': 'container', 'aws-fargate': 'container', 'g-gke': 'container',
  'az-pg': 'database', 'aws-aurora': 'database', 'g-alloy': 'database',
  'az-bus': 'events', 'aws-sqs': 'queue', 'g-data': 'events',
  'az-func': 'function', 'aws-lambda': 'function', 'g-serverless': 'function',
  'az-kv': 'secret', 'aws-secrets': 'secret',
  'az-ai': 'monitor', 'aws-cw': 'monitor', 'g-obs': 'monitor', 'az-mon': 'monitor',
  'az-blob': 'storage', 'g-bq': 'database', 'g-looker': 'monitor', 'g-vertex': 'ai',
  'aws-eb': 'events', 'aws-sfn': 'function', 'aws-sns': 'email', 'aws-ddb': 'database',
  'az-er': 'internet', 'az-vpn': 'gateway', 'az-fw': 'shield', 'az-bastion': 'server',
  'az-dns': 'internet', 'az-agw': 'load-balancer', 'aws-elb': 'load-balancer',
  'az-aks': 'cluster', 'az-vm': 'server', 'az-sqlmi': 'database', 'az-sql': 'database',
  'az-acr': 'container', 'az-agent': 'ai', 'az-foundry': 'ai', 'az-search': 'database',
  'az-cosmos': 'database', 'aws-r53': 'internet',
});

const frameShapes = Object.freeze({
  'az-rg': 'azure-resource-group', 'az-vnet': 'azure-virtual-network', 'az-sn': 'azure-subnet',
  'aws-cloud': 'aws-cloud', 'aws-vpc': 'aws-vpc', 'aws-priv': 'aws-private-subnet', 'aws-pub': 'aws-public-subnet',
  'g-proj': 'google-project', 'g-region': 'google-region', 'g-sn': 'google-subnet',
});

const host = {
  azure: {
    name: 'Hosting on Azure',
    art: {
      visitors: ['az-users'], edge: ['az-front', 'Front Door + WAF'], site: ['az-web', 'Static Web Apps'],
      signin: ['az-ext', 'Entra External ID'], gateway: ['az-apim', 'API Management'], pages: ['az-aca', 'Container Apps'],
      api: ['az-aca', 'Container Apps'], replica: ['az-pg', 'PostgreSQL'], accounts: ['az-pg', 'PostgreSQL'],
      events: ['az-bus', 'Service Bus'], mailer: ['az-func', 'Functions'], secrets: ['az-kv', 'Key Vault'],
      monitor: ['az-ai', 'App Insights'], emails: ['az-blob', 'Blob Storage'],
    },
    frames: { all: ['rg-website-prod', 'az-rg'], net: ['VNet 10.20.0.0/16', 'az-vnet'], app: ['snet-apps', 'az-sn'], data: ['snet-data', 'az-sn'] },
  },
  aws: {
    name: 'Hosting on AWS',
    art: {
      visitors: ['aws-users'], edge: ['aws-cf', 'CloudFront + WAF'], site: ['aws-s3', 'S3 static site'],
      signin: ['aws-cognito', 'Cognito'], gateway: ['aws-apigw', 'API Gateway'], pages: ['aws-fargate', 'ECS on Fargate'],
      api: ['aws-fargate', 'ECS on Fargate'], replica: ['aws-aurora', 'Aurora'], accounts: ['aws-aurora', 'Aurora'],
      events: ['aws-sqs', 'SQS'], mailer: ['aws-lambda', 'Lambda'], secrets: ['aws-secrets', 'Secrets Manager'],
      monitor: ['aws-cw', 'CloudWatch'], emails: ['aws-s3', 'S3'],
    },
    frames: { all: ['AWS Cloud', 'aws-cloud'], net: ['VPC 10.20.0.0/16', 'aws-vpc'], app: ['App subnets', 'aws-priv'], data: ['Data subnets', 'aws-priv'] },
  },
  gcp: {
    name: 'Hosting on Google Cloud',
    art: {
      visitors: ['g-users'], edge: ['g-net', 'Cloud CDN + Armor'], site: ['g-storage', 'Cloud Storage'],
      signin: ['g-sec', 'Identity Platform'], gateway: ['g-apigee', 'Apigee'], pages: ['g-gke', 'GKE'],
      api: ['g-gke', 'GKE'], replica: ['g-alloy', 'AlloyDB'], accounts: ['g-alloy', 'AlloyDB'],
      events: ['g-data', 'Pub/Sub'], mailer: ['g-serverless', 'Cloud Run functions'], secrets: ['g-sec', 'Secret Manager'],
      monitor: ['g-obs', 'Cloud Monitoring'], emails: ['g-storage', 'Cloud Storage'],
    },
    frames: { all: ['Project: website-prod', 'g-proj'], net: ['Region europe-west1', 'g-region'], app: ['VPC subnet: apps', 'g-sn'], data: ['Private access', 'g-sn'] },
  },
};

const cloudTemplates = Object.freeze({
  'hosting-on-azure': 'azure', 'company-network': 'azure', 'aks-baseline': 'azure', 'chat-with-data': 'azure',
  'hosting-on-aws': 'aws', 'three-tier': 'aws', 'newsletter-on-aws': 'aws',
  'hosting-on-gcp': 'google', 'signup-reporting': 'google',
});
const hostOfficial = Object.freeze({
  azure: { visitors: 'users', edge: 'front-door', site: 'static-web-apps', signin: 'external-identities', gateway: 'api-management',
    pages: 'container-apps', api: 'container-apps', replica: 'postgresql', accounts: 'postgresql', events: 'service-bus',
    mailer: 'function-app', secrets: 'key-vault', monitor: 'application-insights', emails: 'storage-account' },
  aws: { visitors: 'users', edge: 'cloudfront', site: 's3', signin: 'cognito', gateway: 'api-gateway', pages: 'fargate', api: 'fargate',
    replica: 'aurora', accounts: 'aurora', events: 'sqs', mailer: 'lambda', secrets: 'secrets-manager', monitor: 'cloudwatch', emails: 's3' },
  google: { edge: 'cloud-cdn', site: 'cloud-storage', signin: 'identity-platform', gateway: 'apigee', pages: 'gke', api: 'gke',
    replica: 'alloydb', accounts: 'alloydb', events: 'pub-sub', mailer: 'run-functions', secrets: 'secret-manager', monitor: 'monitoring', emails: 'cloud-storage' },
});
const templateOfficial = Object.freeze({
  'hosting-on-azure': hostOfficial.azure, 'hosting-on-aws': hostOfficial.aws, 'hosting-on-gcp': hostOfficial.google,
  'company-network': { onprem: 'expressroute-circuits', vpn: 'virtual-network-gateways', fw: 'firewall', bastion: 'bastions',
    dns: 'dns-private-resolver', agw: 'application-gateway', aks: 'aks', vm: 'virtual-machine', sql: 'sql-managed-instance' },
  'aks-baseline': { user: 'users', agw: 'application-gateway', aks: 'aks', fw: 'firewall',
    acr: 'container-registry', kv: 'key-vault', sql: 'sql-database', mon: 'monitor' },
  'chat-with-data': { user: 'users', app: 'app-service', agent: 'foundry-agent-service', model: 'foundry',
    search: 'ai-search', cosmos: 'cosmos-db', blob: 'storage-account', kv: 'key-vault' },
  'three-tier': { user: 'users', dns: 'route-53', elb: 'application-load-balancer', a1: 'fargate', a2: 'fargate', d1: 'aurora', d2: 'aurora' },
  'newsletter-on-aws': { site: 'users', api: 'api-gateway', fn: 'lambda', bus: 'eventbridge', q: 'sqs',
    sfn: 'step-functions', sns: 'sns', ddb: 'dynamodb' },
  'signup-reporting': { ps: 'pub-sub', df: 'dataflow', bq: 'bigquery', lk: 'looker', vx: 'vertex-ai', gcs: 'cloud-storage', obs: 'monitoring' },
});

export function cloudTemplateProvider(id) {
  return cloudTemplates[id] ?? null;
}

export function officialExampleIcons(document, id, available) {
  const provider = cloudTemplateProvider(id);
  if (!provider) return document;
  const shapes = available?.find(pack => pack.id === `${provider}-icons`)?.shapes ?? [];
  if (!shapes.length) return document;
  const copy = structuredClone(document);
  const explicit = templateOfficial[id];
  for (const page of Object.values(copy.pages ?? {})) {
    for (const [key, object] of Object.entries(page.objects ?? {})) {
      if (object.kind !== 'shape' || !object.shape?.startsWith('services.')) continue;
      const match = explicit?.[key] ? shapes.find(shape => shape.id === explicit[key]) : null;
      if (match) object.shape = `${provider}-icons.${match.id}`;
    }
  }
  return copy;
}

const hostAt = {
  visitors: [0, 1, 'Visitors'], edge: [0.94, 1, 'Edge'], site: [0.94, 0, 'Website'],
  signin: [1.82, 0, 'Sign-in'], gateway: [1.82, 1, 'Public API'], pages: [3.06, 0, 'Account pages'],
  api: [3.06, 1, 'Sign-up API'], replica: [4.06, 0, 'Replica'], accounts: [4.06, 1, 'Accounts'],
  events: [3.06, 2.36, 'Sign-up events'], mailer: [4.06, 2.36, 'Email sender'], secrets: [5.16, 0, 'Secrets'],
  monitor: [5.16, 1, 'Monitoring'], emails: [5.16, 2.36, 'Email designs'],
};

const fills = { white: '#ffffff', butter: '#ffe298', mint: '#b6efd9', sky: '#cfe2ff', peach: '#ffd3c1', lilac: '#ddd5ff', ink: '#272437', none: 'none' };

function flowNode(id, [x, y, width, height, shape, text, fill, extra = {}]) {
  if (shape === 'text') {
    return [id, { kind: 'text', box: [x - width / 2, y - height / 2, width, height], text,
      style: { textColor: '#272437', fontSize: 16, ...extra } }];
  }
  if (shape === 'note') {
    return [id, { kind: 'shape', shape: 'annotation.note', box: [x - width / 2, y - height / 2, width, height], text,
      style: { fill: fills[fill], stroke: '#2c2941', strokeWidth: 2, textColor: '#272437', fontSize: 14, ...extra } }];
  }
  return [id, { kind: shape === 'pill' || shape === 'round' ? 'roundedRect' : shape === 'diamond' ? 'diamond' : 'rect',
    box: [x - width / 2, y - height / 2, width, height], text,
    style: { fill: fills[fill], stroke: '#2c2941', strokeWidth: 2, textColor: '#272437', fontSize: 16, fontWeight: 'bold',
      ...(shape === 'pill' ? { cornerRadius: height / 2 } : shape === 'rect' ? { cornerRadius: 8 } : {}), ...extra } }];
}

function flow(name, nodes, edges) {
  return { name, objects: Object.fromEntries([
    ...Object.entries(nodes).map(([id, value]) => flowNode(id, value)),
    ...edges.map(([from, to, label, options]) => connect(from, to, label, options)),
  ]) };
}

function port(value, fallback) {
  return ({ l: 'west', r: 'east', t: 'north', b: 'south' })[value] ?? fallback;
}

function connect(from, to, text, { as = 'r', bs = 'l', ...style } = {}) {
  return [`${Array.isArray(from) ? from[0] : from}-${Array.isArray(to) ? to[0] : to}`, {
    kind: 'arrow', from: Array.isArray(from) ? from : [from, port(as, 'east')],
    to: Array.isArray(to) ? to : [to, port(bs, 'west')], ...(text ? { text } : {}),
    style: { strokeWidth: 2, arrowEnd: 'arrow', routing: 'elbow', cornerRadius: 8,
      ...(text ? { fontSize: 14, fontFamily: 'sans' } : {}), ...style },
  }];
}

const launch = () => flow('Launch flow', {
  start: [89, 86, 104, 52, 'pill', 'Start', 'white'],
  ready: [251, 86, 138, 108, 'diamond', 'Ready?', 'butter'],
  launch: [429, 86, 108, 54, 'rect', 'Launch', 'mint'],
  refine: [251, 197, 122, 46, 'rect', 'Refine', 'white'],
}, [['start', 'ready'], ['ready', 'launch', 'Yes'], ['ready', 'refine', 'No', { as: 'b', bs: 't' }], ['refine', 'start', '', { as: 'l', bs: 'b' }]]);

const signup = () => flow('Sign-up flow', {
  form: [86, 90, 116, 52, 'pill', 'Open form', 'white'], email: [258, 90, 122, 54, 'rect', 'Enter email', 'sky'],
  ok: [446, 90, 142, 112, 'diamond', 'Email OK?', 'butter'], hello: [640, 90, 136, 54, 'rect', 'Send welcome', 'mint'],
  fix: [446, 212, 136, 48, 'rect', 'Show the error', 'peach'],
}, [['form', 'email'], ['email', 'ok'], ['ok', 'hello', 'Yes'],
  ['ok', 'fix', 'No', { as: 'b', bs: 't' }], ['fix', 'email', '', { as: 'l', bs: 'b' }]]);

const site = () => flow('Site map', {
  home: [326, 44, 112, 46, 'rect', 'Home', 'butter'], features: [80, 150, 124, 46, 'rect', 'Features', 'white'],
  pricing: [244, 150, 124, 46, 'rect', 'Pricing', 'white'], help: [408, 150, 124, 46, 'rect', 'Help', 'white'],
  blog: [572, 150, 124, 46, 'rect', 'Blog', 'white'], plans: [244, 250, 140, 46, 'rect', 'Compare plans', 'lilac'],
  contact: [408, 250, 124, 46, 'rect', 'Contact us', 'lilac'],
}, [['home', 'features', '', { as: 'b', bs: 't' }], ['home', 'pricing', '', { as: 'b', bs: 't' }],
  ['home', 'help', '', { as: 'b', bs: 't' }], ['home', 'blog', '', { as: 'b', bs: 't' }],
  ['pricing', 'plans', '', { as: 'b', bs: 't' }], ['help', 'contact', '', { as: 'b', bs: 't' }]]);

const swimlanes = () => {
  const nodes = {
    ask: [104, 76, 152, 48, 'pill', 'Ask for a refund', 'white'], reply: [474, 76, 136, 48, 'pill', 'Read the reply', 'white'],
    money: [642, 76, 136, 48, 'pill', 'Money is back', 'mint'], check: [104, 216, 144, 48, 'rect', 'Check the order', 'sky'],
    intime: [290, 216, 128, 88, 'diamond', 'In time?', 'butter'], explain: [474, 216, 124, 48, 'rect', 'Explain why', 'peach'],
    tell: [642, 216, 124, 48, 'rect', 'Send a note', 'sky'], pay: [290, 356, 124, 48, 'rect', 'Pay it back', 'mint'],
  };
  const lane = (id, y, text, members) => [
    [id, { kind: 'shape', shape: 'basic.frame', box: [0, y, 736, 128], text,
      style: { fill: 'none', strokeWidth: 1.5, fontSize: 13, fontWeight: 'bold' } }],
    [`${id}-group`, { kind: 'group', members: [id, ...members], extensions: { 'app.ledgerboard.container': { frame: id, fit: false, pad: 20 } } }],
  ];
  return { name: 'Swimlanes', objects: Object.fromEntries([
    ...lane('customer', 0, 'Customer', ['ask', 'reply', 'money']), ...lane('support', 140, 'Support', ['check', 'intime', 'explain', 'tell']),
    ...lane('finance', 280, 'Finance', ['pay']), ...Object.entries(nodes).map(([id, value]) => flowNode(id, value)),
    connect('ask', 'check', '', { as: 'b', bs: 't' }), connect('check', 'intime'), connect('intime', 'explain', 'No'),
    connect('intime', 'pay', 'Yes', { as: 'b', bs: 't', labelPosition: 0.46 }), connect('explain', 'reply', '', { as: 't', bs: 'b' }),
    connect('pay', 'tell', '', { as: 'r', bs: 'b' }), connect('tell', 'money', '', { as: 't', bs: 'b' }),
  ]) };
};

const decisions = () => flow('Decision tree', {
  root: [340, 62, 156, 104, 'diamond', 'Stops work?', 'butter'], left: [142, 192, 156, 104, 'diamond', 'Way around?', 'butter'],
  right: [538, 192, 156, 104, 'diamond', 'Quick fix?', 'butter'], today: [40, 316, 132, 50, 'rect', 'Fix it today', 'peach'],
  week: [244, 316, 140, 50, 'rect', 'Fix this week', 'sky'], next: [436, 316, 132, 50, 'rect', 'Do it next', 'mint'],
  plan: [640, 316, 132, 50, 'rect', 'Plan it', 'lilac'],
}, [['root', 'left', 'Yes', { as: 'l', bs: 't' }], ['root', 'right', 'No', { as: 'r', bs: 't' }],
  ['left', 'today', 'No', { as: 'l', bs: 't' }], ['left', 'week', 'Yes', { as: 'r', bs: 't' }],
  ['right', 'next', 'Yes', { as: 'l', bs: 't' }], ['right', 'plan', 'No', { as: 'r', bs: 't' }]]);

const team = () => flow('Org chart', {
  lead: [330, 44, 164, 48, 'rect', 'Product lead', 'butter'], design: [90, 150, 136, 48, 'rect', 'Design', 'white'],
  build: [330, 150, 136, 48, 'rect', 'Engineering', 'white'], help: [570, 150, 136, 48, 'rect', 'Support', 'white'],
  mia: [90, 252, 108, 44, 'pill', 'Mia', 'lilac'], alex: [262, 252, 108, 44, 'pill', 'Alex', 'lilac'],
  sam: [398, 252, 108, 44, 'pill', 'Sam', 'lilac'], jo: [570, 252, 108, 44, 'pill', 'Jo', 'lilac'],
}, [['lead', 'design'], ['lead', 'build'], ['lead', 'help'], ['design', 'mia'], ['build', 'alex'], ['build', 'sam'], ['help', 'jo']]
  .map(([from, to]) => [from, to, '', { as: 'b', bs: 't', arrowEnd: 'none' }]));

const sequence = () => {
  const people = [['browser', 90, 'Browser', 'white'], ['api', 340, 'Sign-up API', 'sky'], ['mail', 590, 'Email sender', 'mint']];
  const top = 26, height = 300;
  const objects = [];
  for (const [id, x] of people) {
    objects.push([`${id}-line`, { kind: 'rect', box: [x - 5, top + 24, 10, height], text: '',
      style: { fill: '#ddd5ff', stroke: '#8a86a0', strokeWidth: 1.5, cornerRadius: 5 } }]);
  }
  for (const [id, x, text, fill] of people) objects.push(flowNode(id, [x, top, 148, 48, 'rect', text, fill]));
  for (const [id] of people) objects.push([`${id}-group`, { kind: 'group', members: [`${id}-line`, id] }]);
  const at = y => Math.round((y - top - 24) / height * 1000) / 1000;
  const say = (id, a, z, y, text, soft) => {
    const right = people.findIndex(item => item[0] === z) > people.findIndex(item => item[0] === a);
    return [id, { kind: 'arrow', from: [`${a}-line`, [right ? 1 : 0, at(y)]], to: [`${z}-line`, [right ? 0 : 1, at(y)]], text,
      style: { strokeWidth: 2, arrowEnd: 'arrow', routing: 'elbow', cornerRadius: 8, fontSize: 14, fontFamily: 'sans',
        ...(soft ? { dash: 'dashed', stroke: '#6b6780', strokeWidth: 1.6 } : {}) } }];
  };
  objects.push(say('m1', 'browser', 'api', 108, 'Email address'), say('m2', 'api', 'mail', 166, 'Welcome email'),
    say('m3', 'mail', 'api', 224, 'On its way', true), say('m4', 'api', 'browser', 282, 'Thank you', true));
  return { name: 'Sequence', objects: Object.fromEntries(objects) };
};

const screen = () => {
  const left = { textAlign: 'left' };
  const window = ['window', 'bar', 'dot1', 'dot2', 'dot3', 'title', 'email', 'password', 'go', 'forgot'];
  const objects = [
    flowNode('window', [230, 170, 460, 340, 'rect', '', 'white', { cornerRadius: 14 }]),
    ['bar', { kind: 'line', from: [0, 42], to: [460, 42], style: { stroke: '#2c2941', strokeWidth: 2, routing: 'elbow', cornerRadius: 8 } }],
    ...[22, 42, 62].map((x, i) => [`dot${i + 1}`, { kind: 'ellipse', box: [x - 5, 16, 10, 10], text: '',
      style: { fill: [fills.peach, fills.butter, fills.mint][i], stroke: '#2c2941', strokeWidth: 1.5 } }]),
    flowNode('title', [230, 84, 340, 34, 'text', 'Sign in', '', { fontSize: 24, fontWeight: 'bold' }]),
    flowNode('email', [230, 138, 340, 44, 'rect', 'Email', 'white', { fontWeight: 'normal', textColor: '#6b6780', ...left }]),
    flowNode('password', [230, 196, 340, 44, 'rect', 'Password', 'white', { fontWeight: 'normal', textColor: '#6b6780', ...left }]),
    flowNode('go', [230, 256, 340, 46, 'rect', 'Continue', 'ink', { textColor: '#ffffff' }]),
    flowNode('forgot', [230, 306, 340, 26, 'text', 'Forgot your password?', '', { fontSize: 14, textColor: '#5b3cc4' }]),
    ['screen-group', { kind: 'group', members: window }],
    flowNode('note', [606, 138, 170, 84, 'note', 'Works without an account too?', 'butter']),
    connect('note', ['window', [1, 0.406]], '', { as: 'l', dash: 'dashed' }),
  ];
  return { name: 'Screen sketch', objects: Object.fromEntries(objects) };
};

function at(column, row) {
  return [Math.round(cell.x + column * cell.dx), Math.round(cell.y + row * cell.dy)];
}

function service(id, [column, row, icon, label, sub]) {
  const [x, y] = at(column, row);
  const shape = id === 'secrets' && icon === 'g-sec' ? 'secret' : services[icon];
  if (!shape) throw new Error(`Unknown service in diagram example: ${icon}`);
  const width = Math.min(136, serviceSize[0] + 24 * Math.max(0, (sub?.length ?? 0) - 19));
  return { kind: 'shape', shape: `services.${shape}`, box: [x - width / 2, y - 32, width, serviceSize[1]],
    text: sub ? `${label}\n${sub}` : label, style: { fontSize: 12 } };
}

function frameBox(id, children, bounds, frames) {
  if (bounds.has(id)) return bounds.get(id);
  const entries = children.get(id).map(child => bounds.get(child) ?? frameBox(child, children, bounds, frames));
  const [left, top, right, bottom] = [
    Math.min(...entries.map(value => value[0])), Math.min(...entries.map(value => value[1])),
    Math.max(...entries.map(value => value[2])), Math.max(...entries.map(value => value[3])),
  ];
  const span = frames[id][3]?.map(row => cell.y + row * cell.dy);
  const box = [left - 20, Math.min(top, span ? span[0] - 32 : top) - 40,
    right + 20, Math.max(bottom, span ? span[1] + 72 : bottom) + 20].map(value => Math.round(value * 100) / 100);
  bounds.set(id, box);
  return box;
}

function end(id, target, bounds, toward) {
  if (!bounds.has(id)) return [id, toward];
  const [left, top, right, bottom] = bounds.get(id);
  const [x, y] = target;
  const axis = Number(['east', 'west'].includes(toward));
  const point = [x, y][axis];
  const origin = [left, top][axis];
  const extent = [right - left, bottom - top][axis];
  const fraction = Math.round(Math.max(0, Math.min(1, (point - origin) / extent)) * 1000) / 1000;
  const pin = [fraction, fraction];
  pin[1 - axis] = Number(['east', 'south'].includes(toward));
  return [id, pin];
}

function cloudEnd(id, end, toward, objects) {
  const fallback = endpointPosition({ objects }, end, toward);
  // Thumbnail bundles load geometry before service packs register their named ports.
  const [x, y, width, height] = objects[id].box;
  const icon = Math.min(width, height * 64 / 104);
  const side = end[1] === 'east' ? Math.min(width, (width + icon) / 2 + 4) : Math.max(0, (width - icon) / 2 - 4);
  const service = { x: Math.round((x + side) * 100) / 100, y: Math.round((y + icon / 2) * 100) / 100 };
  return [fallback, service][Number(objects[id].kind === 'shape')];
}

function cloud(name, nodes, frames, edges) {
  const objects = {};
  const children = new Map();
  const bounds = new Map();
  const positions = new Map();
  for (const [id, value] of Object.entries(nodes)) {
    objects[id] = service(id, value);
    const [x, y] = at(value[0], value[1]);
    positions.set(id, [x, y]);
    const width = objects[id].box[2];
    bounds.set(id, [x - width / 2, y - 32, x + width / 2, y + 72]);
  }
  for (const [id, [, , members]] of Object.entries(frames)) children.set(id, members);
  for (const id of Object.keys(frames)) frameBox(id, children, bounds, frames);
  for (const [id, [label, style, members]] of Object.entries(frames)) {
    const [left, top, right, bottom] = bounds.get(id);
    objects[id] = { kind: 'shape', shape: `cloud-boundaries.${frameShapes[style]}`, box: [left, top, Math.round((right - left) * 100) / 100, Math.round((bottom - top) * 100) / 100], text: label,
      style: { strokeWidth: 1.5, fontSize: 13, fontWeight: 'bold' } };
    objects[`${id}-group`] = { kind: 'group', members: [id, ...members.filter(member => frames[member]).map(member => `${member}-group`),
      ...members.filter(member => !frames[member])],
      extensions: { 'app.ledgerboard.container': { frame: id, fit: false, pad: 20 } } };
    positions.set(id, [(left + right) / 2, (top + bottom) / 2]);
  }
  for (const [from, to, label = '', options = {}] of edges) {
    const a = positions.get(from);
    const b = positions.get(to);
    const across = Math.abs(a[0] - b[0]) >= Math.abs(a[1] - b[1]);
    const source = across ? (a[0] <= b[0] ? 'east' : 'west') : (a[1] <= b[1] ? 'south' : 'north');
    const target = ({ east: 'west', west: 'east', south: 'north', north: 'south' })[source];
    const fromEnd = end(from, b, children.has(from) ? bounds : new Map(), source);
    const toEnd = end(to, a, children.has(to) ? bounds : new Map(), target);
    const bends = options.bends?.map(point => at(...point)) ?? [];
    if (a[0] !== b[0] && a[1] !== b[1] && options.before) {
      const start = cloudEnd(from, fromEnd, b, objects);
      const finish = cloudEnd(to, toEnd, a, objects);
      const boundary = bounds.get(options.before);
      const axis = Number(!across);
      const side = ({ east: 0, west: 2, south: 1, north: 3 })[source];
      const coordinate = ['x', 'y'][axis];
      const mid = Math.round((start[coordinate] + boundary[side]) / 2);
      const first = [start.x, start.y];
      const last = [finish.x, finish.y];
      first[axis] = mid;
      last[axis] = mid;
      bends.push(first, last);
    }
    objects[`${from}-${to}`] = {
      kind: 'arrow', from: fromEnd, to: toEnd,
      ...(label ? { text: label } : {}),
      ...(bends.length ? { bends } : {}),
      style: { strokeWidth: options.soft ? 1.6 : 2, arrowEnd: 'arrow', routing: 'elbow', cornerRadius: 8,
        ...(options.labelPosition !== undefined ? { labelPosition: options.labelPosition } : {}),
        ...(options.soft ? { dash: 'dashed', stroke: '#85808f' } : {}) },
    };
  }
  const order = [...Object.keys(frames).flatMap(id => [id, `${id}-group`]), ...Object.keys(nodes),
    ...Object.keys(objects).filter(id => objects[id].kind === 'arrow')];
  return { name, objects, order };
}

function hosting(key) {
  const value = host[key];
  const kids = { all: ['edge', 'site', 'signin', 'gateway', 'net', 'events', 'mailer', 'secrets', 'monitor', 'emails'],
    net: ['app', 'data'], app: ['pages', 'api'], data: ['replica', 'accounts'] };
  return cloud(value.name,
    Object.fromEntries(Object.entries(hostAt).map(([id, [column, row, label]]) => [id, [column, row, value.art[id][0], label, value.art[id][1]]])),
    Object.fromEntries(Object.entries(value.frames).map(([id, [label, style]]) => [id, [label, style, kids[id]]])),
    [['visitors', 'edge'], ['edge', 'site'], ['edge', 'gateway'], ['gateway', 'signin'], ['gateway', 'pages', '', { before: 'net' }],
      ['gateway', 'api'], ['pages', 'replica'], ['api', 'accounts'], ['accounts', 'replica', 'copies'], ['api', 'events'],
      ['events', 'mailer'], ['mailer', 'emails'], ['net', 'secrets', '', { soft: true }], ['net', 'monitor', '', { soft: true }]]);
}

const examples = {
  'launch-flow': launch,
  'signup-flow': signup,
  swimlanes,
  'decision-tree': decisions,
  sequence,
  'org-chart': team,
  'site-map': site,
  'screen-sketch': screen,
  'hosting-on-azure': () => hosting('azure'),
  'hosting-on-aws': () => hosting('aws'),
  'hosting-on-gcp': () => hosting('gcp'),
  'signup-reporting': () => cloud('Sign-up reporting', {
    site: [0, 1, 'g-users', 'Website'], ps: [1.2, 1, 'g-data', 'Sign-up events', 'Pub/Sub'],
    df: [2.4, 1, 'g-data', 'Clean up', 'Dataflow'], bq: [3.6, 1, 'g-bq', 'Warehouse', 'BigQuery'],
    lk: [4.85, 0.35, 'g-looker', 'Dashboard', 'Looker'], vx: [4.85, 1.65, 'g-vertex', 'Forecast', 'Vertex AI'],
    gcs: [2.4, 2.2, 'g-storage', 'Raw copies', 'Cloud Storage'], obs: [3.6, 2.2, 'g-obs', 'Alerts', 'Cloud Monitoring'],
  }, { p: ['Project: reporting', 'g-proj', ['ps', 'df', 'bq', 'lk', 'vx', 'gcs', 'obs']] },
  [['site', 'ps'], ['ps', 'df'], ['df', 'bq'], ['bq', 'lk'], ['bq', 'vx'], ['df', 'gcs'], ['bq', 'obs', '', { soft: true }]]),
  'newsletter-on-aws': () => cloud('Newsletter on AWS', {
    site: [0, 1, 'aws-users', 'Readers'], api: [1.2, 1, 'aws-apigw', 'Sign-ups in', 'API Gateway'],
    fn: [2.4, 1, 'aws-lambda', 'Check address', 'Lambda'], bus: [3.6, 1, 'aws-eb', 'Events', 'EventBridge'],
    q: [4.9, 0, 'aws-sqs', 'Welcome email', 'SQS'], sfn: [4.9, 1, 'aws-sfn', 'Weekly digest', 'Step Functions'],
    sns: [4.9, 2, 'aws-sns', 'Team alert', 'SNS'], ddb: [2.4, 2.2, 'aws-ddb', 'Subscribers', 'DynamoDB'],
  }, { c: ['AWS Cloud', 'aws-cloud', ['api', 'fn', 'bus', 'q', 'sfn', 'sns', 'ddb']] },
  [['site', 'api'], ['api', 'fn'], ['fn', 'bus'], ['bus', 'q'], ['bus', 'sfn'], ['bus', 'sns'], ['fn', 'ddb']]),
  'company-network': () => cloud('Company network', {
    onprem: [0, 0.75, 'az-er', 'Office', 'ExpressRoute'], vpn: [1.25, 0.75, 'az-vpn', 'Gateway', 'VNet gateway'],
    fw: [2.35, 0.75, 'az-fw', 'Firewall', 'Azure Firewall'], bastion: [1.25, 1.75, 'az-bastion', 'Admin access', 'Bastion'],
    dns: [2.35, 1.75, 'az-dns', 'Name lookup', 'Private Resolver'], agw: [3.95, 0, 'az-agw', 'Entry', 'App Gateway'],
    aks: [5.05, 0, 'az-aks', 'Web apps', 'AKS'], vm: [3.95, 1.5, 'az-vm', 'Finance app', 'Virtual machines'],
    sql: [5.05, 1.5, 'az-sqlmi', 'Finance data', 'SQL Managed Instance'],
  }, { hub: ['Hub VNet', 'az-vnet', ['vpn', 'fw', 'bastion', 'dns']],
    web: ['Spoke VNet: web', 'az-vnet', ['agw', 'aks']], fin: ['Spoke VNet: finance', 'az-vnet', ['vm', 'sql']] },
  [['onprem', 'vpn'], ['vpn', 'fw'], ['fw', 'agw', 'peering', { bends: [[3.1, 0.75], [3.1, 0]], labelPosition: 0.75 }],
    ['fw', 'vm', 'peering', { bends: [[3.1, 0.75], [3.1, 1.5]], labelPosition: 0.75 }], ['agw', 'aks'], ['vm', 'sql']]),
  'aks-baseline': () => cloud('AKS baseline', {
    user: [0, 1, 'az-users', 'Customers'], agw: [1.3, 1, 'az-agw', 'Entry + WAF', 'App Gateway'],
    aks: [2.5, 1, 'az-aks', 'Cluster', 'AKS'], fw: [3.7, 1, 'az-fw', 'Firewall', 'Azure Firewall'],
    mi: [2.5, -0.35, 'az-mi', 'Identity', 'Entra ID'], acr: [5.05, 0, 'az-acr', 'Images', 'Container Registry'],
    kv: [5.05, 1, 'az-kv', 'Secrets', 'Key Vault'], sql: [5.05, 2, 'az-sql', 'Database', 'SQL Database'],
    mon: [2.5, 2.3, 'az-mon', 'Metrics', 'Azure Monitor'],
  }, { v: ['Virtual network', 'az-vnet', ['agw', 'aks', 'fw']] },
  [['user', 'agw'], ['agw', 'aks'], ['aks', 'fw'], ['fw', 'acr'], ['fw', 'kv'], ['fw', 'sql'],
    ['mi', 'aks', '', { soft: true }], ['aks', 'mon', '', { soft: true }]]),
  'chat-with-data': () => cloud('Chat with your documents', {
    user: [0, 1, 'az-users', 'Staff'], app: [1.25, 1, 'az-app', 'Chat app', 'App Service'],
    agent: [2.45, 1, 'az-agent', 'Agent', 'Foundry Agent Service'], model: [3.8, 0, 'az-foundry', 'Models', 'Foundry'],
    search: [3.8, 1, 'az-search', 'Search', 'AI Search'], cosmos: [3.8, 2, 'az-cosmos', 'Chat history', 'Cosmos DB'],
    blob: [5, 1, 'az-blob', 'Documents', 'Blob Storage'], kv: [1.25, 2.2, 'az-kv', 'Secrets', 'Key Vault'],
  }, { rg: ['rg-chat-prod', 'az-rg', ['app', 'agent', 'model', 'search', 'cosmos', 'blob', 'kv']] },
  [['user', 'app'], ['app', 'agent'], ['agent', 'model'], ['agent', 'search'], ['agent', 'cosmos'],
    ['blob', 'search', 'index'], ['app', 'kv', '', { soft: true }]]),
  'three-tier': () => cloud('Three-tier web app', {
    user: [0, 0.7, 'aws-users', 'Visitors'], dns: [1.05, 0.7, 'aws-r53', 'DNS', 'Route 53'],
    elb: [2.3, 0.7, 'aws-elb', 'Load balancer', 'ALB'], a1: [3.6, 0, 'aws-fargate', 'App, zone a', 'ECS on Fargate'],
    a2: [3.6, 1.4, 'aws-fargate', 'App, zone b', 'ECS on Fargate'], d1: [4.9, 0, 'aws-aurora', 'Primary', 'Aurora'],
    d2: [4.9, 1.4, 'aws-aurora', 'Replica', 'Aurora'],
  }, { v: ['VPC', 'aws-vpc', ['pub', 'app', 'data']], pub: ['Public', 'aws-pub', ['elb'], [0, 1.4]],
    app: ['Private', 'aws-priv', ['a1', 'a2']], data: ['Private', 'aws-priv', ['d1', 'd2']] },
  [['user', 'dns'], ['dns', 'elb'], ['elb', 'a1'], ['elb', 'a2'], ['a1', 'd1'], ['a2', 'd2'], ['d1', 'd2', 'copies']]),
};

export const diagramStartingPoints = Object.freeze([
  ['launch-flow', 'Flowchart'], ['swimlanes', 'Swimlanes'], ['decision-tree', 'Decision tree'],
  ['sequence', 'Sequence'], ['org-chart', 'Org chart'], ['site-map', 'Site map'], ['screen-sketch', 'Screen sketch'],
  ['hosting-on-azure', 'Web app on Azure'],
  ['company-network', 'Hub and spoke network'], ['aks-baseline', 'AKS baseline'], ['chat-with-data', 'Chat with your documents'],
  ['hosting-on-aws', 'Web app on AWS'], ['three-tier', 'Three-tier web app'], ['newsletter-on-aws', 'Event-driven app'],
  ['hosting-on-gcp', 'Web app on Google Cloud'], ['signup-reporting', 'Data pipeline'],
].map(([id, name]) => Object.freeze({ id, name })));

function legacyStartingObjects(objects) {
  const styleKeys = new Set(['fill', 'stroke', 'strokeWidth', 'opacity', 'dash', 'fontSize', 'arrowhead']);
  const edges = new Map();
  const visiting = new Set();
  const done = new Set();
  for (const [id, object] of Object.entries(objects)) {
    if (object.kind === 'arrow' && typeof object.from?.[0] === 'string' && typeof object.to?.[0] === 'string') {
      if (!edges.has(object.from[0])) edges.set(object.from[0], []);
      edges.get(object.from[0]).push([id, object.to[0]]);
    }
  }
  const visit = (id) => {
    if (done.has(id)) return;
    visiting.add(id);
    for (const [edge, target] of edges.get(id) ?? []) {
      if (visiting.has(target)) {
        objects[edge].kind = 'line';
        objects[edge].style = { ...objects[edge].style, arrowhead: 'end' };
      } else visit(target);
    }
    visiting.delete(id);
    done.add(id);
  };
  for (const id of edges.keys()) visit(id);
  const port = (end) => {
    if (!Array.isArray(end[1])) return end;
    const [x, y] = end[1];
    const side = x === 0 ? 'west' : x === 1 ? 'east' : y === 0 ? 'north' : y === 1 ? 'south' : 'center';
    return [end[0], side];
  };
  for (const object of Object.values(objects)) {
    const style = object.style ?? {};
    if (object.kind === 'shape') {
      object.kind = 'rect';
      delete object.shape;
    }
    if (object.kind === 'rect' && style.cornerRadius > 0) object.kind = 'roundedRect';
    if (object.kind === 'arrow' || object.kind === 'line') {
      object.from = port(object.from);
      object.to = port(object.to);
      if (style.routing === 'elbow') object.extensions = { ...object.extensions, 'app.ledgerboard.routing': true };
      if (style.arrowEnd === 'none') style.arrowhead = 'none';
      else if (style.arrowEnd && object.kind === 'line') style.arrowhead = 'end';
    }
    if (object.style) {
      object.style = Object.fromEntries(Object.entries(style).filter(([key]) => styleKeys.has(key)));
      if (!Object.keys(object.style).length) delete object.style;
    }
  }
}

export function diagramStartingPage(id, { version = 2 } = {}) {
  if (id === 'blank') return { name: 'Page 1', objects: {}, order: [] };
  const choice = diagramStartingPoints.find(item => item.id === id);
  if (!choice) throw new Error('Unknown diagram template or starting point');
  const { objects, order = Object.keys(objects) } = exampleObjects(id);
  if (version === 1) legacyStartingObjects(objects);
  return { name: choice.name, objects, order };
}

export function exampleIds() {
  return Object.keys(examples);
}

export function exampleTitle(id) {
  return Object.hasOwn(examples, id) ? examples[id]().name : undefined;
}

export function exampleObjects(id) {
  return Object.hasOwn(examples, id) ? structuredClone(examples[id]()) : undefined;
}

export function exampleDiagram(id) {
  const example = exampleObjects(id);
  if (!example) return undefined;
  const { name, objects, order = Object.keys(objects) } = example;
  const document = { version: 2, id, title: name, tickets: [], pages: { p1: { name: 'Page 1', objects, order } }, pageOrder: ['p1'] };
  return applyTransaction(document, []).document;
}
