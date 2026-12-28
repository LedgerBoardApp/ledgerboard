import { classicShapeRefs, listPacks, resolveShape, searchShapes } from './diagram-packs.mjs';

// Pure model for the Studio's shape library: pack sections grouped by category, search results,
// recently used shapes, preview geometry and roving keyboard movement across the shape grid.

/** The colours library previews render with; the panel's CSS maps them onto theme colours. */
export const libraryPreviewTheme = Object.freeze({
  background: '#fffffe', fill: '#fffffe', stroke: '#000001', text: '#000001', shadow: '#000001',
});

const otherCategory = 'other';

function shapeEntry(shape, packName) {
  return Object.freeze({
    ref: shape.ref, id: shape.id, name: shape.name, fullName: shape.fullName, pack: shape.pack, packName,
    category: shape.category, keywords: shape.keywords ?? [], size: shape.size,
    ...(/^(?:azure|aws|google)-icons$/.test(shape.pack) ? { text: shape.name } : {}),
  });
}

const cloudGroups = Object.freeze({
  azure: [
    ['Web and API', [['front-door', 'Front Door', 'internet'], ['app-gateway', 'App Gateway', 'load-balancer'], ['static-web-apps', 'Static Web Apps', 'web-page'], ['api-management', 'API Management', 'gateway']]],
    ['Compute', [['app-service', 'App Service', 'web-page'], ['container-apps', 'Container Apps', 'container'], ['aks', 'AKS', 'cluster'], ['functions', 'Functions', 'function'], ['virtual-machine', 'Virtual machine', 'server']]],
    ['Data', [['postgresql', 'PostgreSQL', 'database'], ['sql-database', 'SQL Database', 'database'], ['cosmos-db', 'Cosmos DB', 'database'], ['managed-redis', 'Managed Redis', 'cache'], ['blob-storage', 'Blob Storage', 'storage']]],
    ['Messaging and AI', [['service-bus', 'Service Bus', 'events'], ['foundry', 'Foundry', 'ai'], ['ai-search', 'AI Search', 'database']]],
    ['Security and network', [['key-vault', 'Key Vault', 'secret'], ['entra-external-id', 'Entra External ID', 'shield'], ['managed-identity', 'Managed identity', 'shield'], ['firewall', 'Firewall', 'shield'], ['private-endpoint', 'Private endpoint', 'gateway'], ['monitor', 'Monitor', 'monitor']]],
  ],
  aws: [
    ['Web and API', [['cloudfront', 'CloudFront', 'internet'], ['route-53', 'Route 53', 'internet'], ['load-balancing', 'Load Balancing', 'load-balancer'], ['api-gateway', 'API Gateway', 'gateway']]],
    ['Compute', [['lambda', 'Lambda', 'function'], ['fargate', 'Fargate', 'container'], ['eks', 'EKS', 'cluster'], ['ec2', 'EC2', 'server']]],
    ['Data', [['aurora', 'Aurora', 'database'], ['rds', 'RDS', 'database'], ['dynamodb', 'DynamoDB', 'database'], ['elasticache', 'ElastiCache', 'cache'], ['s3', 'S3', 'storage']]],
    ['Messaging', [['sqs', 'SQS', 'queue'], ['sns', 'SNS', 'email'], ['eventbridge', 'EventBridge', 'events'], ['step-functions', 'Step Functions', 'function']]],
    ['Security and logs', [['cognito', 'Cognito', 'shield'], ['secrets-manager', 'Secrets Manager', 'secret'], ['cloudwatch', 'CloudWatch', 'monitor']]],
  ],
  google: [
    ['Compute', [['cloud-run', 'Cloud Run', 'container'], ['gke', 'GKE', 'cluster'], ['compute-engine', 'Compute Engine', 'server'], ['run-functions', 'Run functions', 'function']]],
    ['Data', [['cloud-sql', 'Cloud SQL', 'database'], ['alloydb', 'AlloyDB', 'database'], ['cloud-storage', 'Cloud Storage', 'storage'], ['bigquery', 'BigQuery', 'database'], ['memorystore', 'Memorystore', 'cache']]],
    ['Messaging and AI', [['pub-sub', 'Pub/Sub', 'events'], ['vertex-ai', 'Vertex AI', 'ai'], ['looker', 'Looker', 'monitor']]],
    ['Network and security', [['load-balancing', 'Load Balancing', 'load-balancer'], ['apigee', 'Apigee', 'gateway'], ['secret-manager', 'Secret Manager', 'secret'], ['monitoring', 'Monitoring', 'monitor']]],
  ],
});

const cloudBoundaries = Object.freeze({
  azure: ['azure-resource-group', 'azure-virtual-network', 'azure-subnet'],
  aws: ['aws-cloud', 'aws-vpc', 'aws-private-subnet', 'aws-public-subnet'],
  google: ['google-project', 'google-region', 'google-subnet'],
});

const moreBoundaries = Object.freeze({
  azure: ['azure-groups.subscription', 'azure-groups.region', 'azure-groups.availability-zone'],
  aws: ['aws-groups.region', 'aws-groups.availability-zone', 'aws-groups.security-group', 'aws-groups.auto-scaling-group'],
  google: ['cloud-boundaries.google-vpc'],
});

const cloudNames = Object.freeze({ azure: 'Azure', aws: 'AWS', google: 'Google Cloud' });
const cloudAliases = Object.freeze({
  'azure.blob-storage': 'storage-account', 'azure.functions': 'function-app', 'azure.entra-external-id': 'external-identities',
  'azure.app-gateway': 'application-gateway', 'aws.load-balancing': 'load-balancing',
});
const cloudServices = new Map(Object.entries(cloudGroups).flatMap(([provider, groups]) =>
  groups.flatMap(([group, services]) => services.map(([id, name, icon]) => {
    const key = `${provider}.${id}`;
    return [key, { key, provider, group, name, ref: `services.${icon}`, text: name }];
  }))));

/** An explicit cloud service alias; its saved ref remains a local, original service icon. */
export function cloudLibraryEntry(key, available) {
  const alias = cloudServices.get(key);
  if (!alias) return null;
  const official = (!available || available.has(`${alias.provider}-icons`))
    && resolveShape(`${alias.provider}-icons.${cloudAliases[key] ?? alias.key.split('.')[1]}`);
  if (official) { return Object.freeze({ ...shapeEntry(official, cloudNames[alias.provider]), ...alias, ref: official.ref, id: alias.key,
    pack: official.pack, packName: cloudNames[alias.provider], text: alias.name }); }
  const shape = resolveShape(alias.ref);
  return shape ? Object.freeze({ ...shapeEntry(shape, 'Services'), ...alias, id: alias.key, packName: cloudNames[alias.provider] }) : null;
}

/** Cloud tabs begin with boundaries, followed by service groups in provider order. */
export function cloudLibrarySections(provider, packs = listPacks()) {
  if (!Object.hasOwn(cloudGroups, provider)) return [];
  const names = packNames(packs);
  const boundaries = names.has('cloud-boundaries') ? cloudBoundaries[provider].map((id) => entryFor(`cloud-boundaries.${id}`, names))
    .filter(Boolean).map(entry => Object.freeze({ ...entry, boundary: true, text: entry.name }))
    : [];
  const services = cloudGroups[provider].map(([name, list]) => ({
    name, shapes: list.map(([id]) => cloudLibraryEntry(`${provider}.${id}`, names)).filter(entry => entry && (names.has(entry.pack) || entry.pack === 'services' && names.has('services'))),
  })).filter(group => group.shapes.length);
  const more = moreBoundaries[provider].filter(ref => names.has(ref.split('.')[0]))
    .map(ref => entryFor(ref, names)).filter(Boolean).map(entry => Object.freeze({ ...entry, boundary: true, text: entry.name }));
  const official = packs.find(pack => pack.id === `${provider}-icons`);
  const common = new Set(services.flatMap(group => group.shapes.map(shape => shape.ref)));
  const everyday = new Set(services.map(group => group.name));
  const rest = official ? librarySections([official]).flatMap(section => section.groups.map(group => ({
    name: everyday.has(group.name) ? `More ${group.name}` : group.name, shapes: group.shapes.filter(shape => !common.has(shape.ref)), closed: true,
  }))).filter(group => group.shapes.length).sort((left, right) => {
    const rank = name => name === 'Other' ? 2 : name === 'General' ? 1 : 0;
    return rank(left.name) - rank(right.name) || left.name.localeCompare(right.name, 'en');
  }) : [];
  return [...(boundaries.length ? [{ name: 'Boundaries', shapes: boundaries }] : []), ...services,
    ...(more.length ? [{ name: 'More boundaries', shapes: more }] : []),
    ...(rest.length ? [{ name: `All ${cloudNames[provider]} icons`, shapes: [], groups: rest, all: true }] : [])];
}

/**
 * A signature that changes whenever the registered packs change, so the panel knows when to rebuild:
 * pack ids, versions and shape counts in registration order, plus the hidden palette preferences.
 */
export function librarySignature(packs = listPacks(), hidden = []) {
  const registered = packs.map(pack => `${pack?.id}@${pack?.version}:${pack?.shapes?.length ?? 0}`).join('|');
  const omitted = [...new Set(hidden)].filter(id => typeof id === 'string').sort();
  return omitted.length ? `${registered}|hidden:${omitted.join(',')}` : registered;
}

/**
 * One section per pack, in registration order: `{id, name, description, count, groups, error?}`. Groups
 * follow the pack's category order, skip empty categories and gather shapes with an undeclared category
 * under "Other". A pack whose data cannot be read becomes a section with an `error` and no groups, so one
 * bad pack never breaks the panel.
 */
export function librarySections(packs = listPacks()) {
  return packs.map((pack, index) => {
    const id = typeof pack?.id === 'string' ? pack.id : `pack-${index + 1}`;
    const name = typeof pack?.name === 'string' && pack.name ? pack.name : id;
    try {
      const declared = pack.categories.map(category => ({ id: category.id, name: category.name, shapes: [] }));
      const byId = new Map(declared.map(group => [group.id, group]));
      const other = { id: otherCategory, name: 'Other', shapes: [] };
      for (const shape of pack.shapes) {
        if (typeof shape.ref !== 'string' || typeof shape.name !== 'string') throw new Error('Shape without a ref or name');
        (byId.get(shape.category) ?? other).shapes.push(shapeEntry(shape, name));
      }
      const groups = [...declared, other].filter(group => group.shapes.length)
        .map(group => Object.freeze({ id: group.id, name: group.name, shapes: Object.freeze(group.shapes) }));
      const count = groups.reduce((total, group) => total + group.shapes.length, 0);
      return Object.freeze({ id, name, description: pack.description ?? '', count, groups: Object.freeze(groups) });
    } catch (error) {
      return Object.freeze({
        id, name, description: '', count: 0, groups: Object.freeze([]),
        error: `This pack could not be shown: ${error.message}`,
      });
    }
  });
}

function packNames(packs) {
  return new Map(packs.map(pack => [pack.id, pack.name]));
}

function entryFor(ref, names) {
  const cloud = cloudLibraryEntry(ref, names);
  if (cloud) return names.has(cloud.pack) ? cloud : null;
  const shape = resolveShape(ref);
  return shape ? shapeEntry(shape, names.get(shape.pack) ?? shape.pack) : null;
}

/** Shapes matching `query` (best first, at most `limit`) as library entries; empty for a blank query. */
export function libraryResults(query, { limit = 200, packs = listPacks() } = {}) {
  const value = String(query ?? '').trim().toLowerCase();
  if (!value) return [];
  const names = packNames(packs);
  const aliases = names.has('services') ? [...cloudServices.keys()]
    .map(key => cloudLibraryEntry(key, names)).filter(Boolean).filter(entry => `${entry.name} ${cloudNames[entry.provider]} ${entry.group}`.toLowerCase().includes(value)) : [];
  const regular = searchShapes(query, { limit, packs }).map(ref => entryFor(ref, names)).filter(Boolean)
    .map(entry => entry.pack === 'services' ? aliases.find(alias => alias.pack === 'services' && alias.ref === entry.ref && alias.name.toLowerCase() === value) ?? entry : entry);
  return [...regular, ...aliases.filter(entry => !regular.some(item => item.key === entry.key || item.ref === entry.ref))].slice(0, limit);
}

/** Recently used refs that still resolve, as library entries, without duplicates, at most `limit`. */
export function libraryRecents(refs, { limit = 12, packs = listPacks() } = {}) {
  const names = packNames(packs);
  const seen = new Set();
  const entries = [];
  const list = Array.isArray(refs) ? refs : [];
  const aliases = new Set(list.map(key => cloudLibraryEntry(key, names)).filter(Boolean).map(entry => entry.ref));
  for (const ref of list) {
    const entry = typeof ref === 'string' ? entryFor(ref, names) : null;
    if (!entry || !names.has(entry.pack) || (!entry.key && aliases.has(entry.ref)) || seen.has(entry.key ?? entry.ref)) continue;
    seen.add(entry.key ?? entry.ref);
    entries.push(entry);
    if (entries.length >= limit) break;
  }
  return entries;
}

/**
 * A one-object page that draws `ref` as a preview inside a `cell`×`cell` square with `padding`: the
 * shape keeps its natural aspect ratio. Returns `{page, viewBox}`, or null for an unknown ref.
 */
export function libraryPreview(ref, { cell = 40, padding = 3, strokeWidth = 1.5, fill } = {}) {
  const shape = resolveShape(ref);
  if (!shape) return null;
  const [width, height] = shape.size;
  const inner = cell - padding * 2;
  const scale = inner / Math.max(width, height, 1);
  const w = Math.max(4, Math.round(width * scale * 100) / 100);
  const h = Math.max(4, Math.round(height * scale * 100) / 100);
  const box = [Math.round((cell - w) * 50) / 100, Math.round((cell - h) * 50) / 100, w, h];
  const classic = Object.hasOwn(classicShapeRefs, shape.ref);
  const style = { strokeWidth, ...(fill ? { fill } : {}) };
  const object = classic
    ? { kind: shape.ref, box, style }
    : { kind: 'shape', shape: shape.ref, box, style };
  return { page: { name: 'Preview', order: ['preview'], objects: { preview: object } }, viewBox: `0 0 ${cell} ${cell}` };
}

/**
 * The index roving focus moves to in a grid of `count` cells and `columns` columns for `key`
 * (arrows, Home, End, PageUp, PageDown); `index` itself when the key does not move or hits an edge.
 */
export function libraryRovingIndex(index, key, { count, columns = 1, page = 3 } = {}) {
  if (!count) return -1;
  const columnCount = Math.max(1, columns);
  const last = count - 1;
  const current = Math.min(Math.max(0, index), last);
  const moves = {
    ArrowRight: current + 1,
    ArrowLeft: current - 1,
    ArrowDown: current + columnCount,
    ArrowUp: current - columnCount,
    Home: 0,
    End: last,
    PageDown: current + columnCount * page,
    PageUp: current - columnCount * page,
  };
  if (!Object.hasOwn(moves, key)) return current;
  const next = moves[key];
  if (key === 'PageDown') return Math.min(last, next);
  if (key === 'PageUp') return Math.max(0, next);
  return next < 0 || next > last ? current : next;
}

/** A short accessible description of a library entry, such as `Cylinder, Flowchart pack`. */
export function libraryEntryLabel(entry) {
  return entry.key || entry.boundary || entry.quick ? entry.name : `${entry.name}, ${entry.packName} pack`;
}
