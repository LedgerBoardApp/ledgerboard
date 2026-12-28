import azure from '../../docs/diagrams/packs/azure.map.json' with { type: 'json' };
import aws from '../../docs/diagrams/packs/aws.map.json' with { type: 'json' };
import google from '../../docs/diagrams/packs/google.map.json' with { type: 'json' };
import { inspectIconSvg, listDeviceIconPacks, packByteLength, packLimits, registerDeviceIconPack } from './diagram-packs.mjs';
import { markIconDeviceLoaded, mergeIconPacks } from './diagram-icon-store.mjs';

export const iconProviders = Object.freeze({
  azure: { name: 'Azure', id: 'azure-icons', url: 'https://learn.microsoft.com/en-us/azure/architecture/icons/',
    terms: 'Microsoft permits these icons in architecture diagrams; do not redistribute the set.', map: azure },
  aws: { name: 'AWS', id: 'aws-icons', url: 'https://aws.amazon.com/architecture/icons/',
    terms: 'Use AWS icons under the AWS Architecture Icons terms; do not imply AWS endorsement.', map: aws },
  google: { name: 'Google Cloud', id: 'google-icons', url: 'https://cloud.google.com/icons',
    terms: 'Use Google Cloud icons under Google’s brand and trademark guidelines; do not imply endorsement.', map: google },
});

const azureCategories = {
  'ai + machine learning': 'AI', 'app services': 'Web', 'azure ecosystem': 'Other', 'developer tools': 'DevOps',
  'hybrid + multicloud': 'Hybrid and multicloud', 'iot': 'IoT', 'management + governance': 'Management', 'menu': 'General',
  'migration': 'Migration', 'migrate': 'Migration', 'mixed reality': 'Other', 'monitor': 'Monitoring',
  'new icons': 'Other', 'other': 'Other', 'web': 'Web',
};

const googleCategories = {
  'ai _ machine learning': 'AI', 'ai and machine learning': 'AI', 'business intelligence': 'Data analytics',
  'data analytics': 'Data analytics', 'databases': 'Databases', 'developer tools': 'DevOps', 'devops': 'DevOps',
  'hybrid & multicloud': 'Hybrid and multicloud', 'integration services': 'Messaging', 'management tools': 'Management',
  'maps & geospatial': 'Maps', 'media services': 'Media', 'security identity': 'Security', 'serverless computing': 'Compute',
  'web & mobile': 'Web', 'web3': 'Web', 'mixed reality': 'Other',
};

const awsCategories = {
  'analytics': 'Analytics', 'application-integration': 'Integration', 'artificial-intelligence': 'AI',
  'business-applications': 'Applications', 'cloud-financial-management': 'Management', 'compute': 'Compute',
  'containers': 'Containers', 'database': 'Databases', 'developer-tools': 'DevOps', 'end-user-computing': 'Compute',
  'front-end-web-mobile': 'Web', 'game-tech': 'Games', 'games': 'Games', 'general-icons': 'General', 'internet-of-things': 'IoT', 'iot': 'IoT',
  'machine-learning': 'AI', 'management-governance': 'Management', 'media-services': 'Media',
  'migration-modernization': 'Migration', 'networking-content-delivery': 'Networking', 'quantum-technologies': 'Quantum',
  'robotics': 'Robotics', 'satellite': 'Satellite', 'security-identity-compliance': 'Security', 'security-identity': 'Security', 'storage': 'Storage',
  'blockchain': 'Blockchain', 'customer-enablement': 'Support', 'management-tools': 'Management',
};

const prepared = new Map();

function googleGroup(stem) {
  const text = nameId(stem);
  if (/security|identity|iam|secret|key-management|kms|access|certificate|risk|compliance|armor|firewall/.test(text)) return 'Security';
  if (/database|sql|spanner|datastore|firestore|redis|memorystore|alloydb|bigtable/.test(text)) return 'Databases';
  if (/storage|bucket|filestore|backup|transfer|archive/.test(text)) return 'Storage';
  if (/network|vpc|load-balanc|dns|cdn|router|vpn|interconnect|gateway|apigee|(^|-)nat(-|$)/.test(text)) return 'Networking';
  if (/bigquery|dataflow|dataproc|pubsub|pub-sub|eventarc|messag|queue|scheduler|tasks|stream|kafka/.test(text)) return /pubsub|pub-sub|eventarc|messag|queue|scheduler|tasks/.test(text) ? 'Messaging' : 'Data analytics';
  if (/kubernetes|gke|container|artifact|registry/.test(text)) return 'Containers';
  if (/compute|cloud-run|function|serverless|batch|vm|workload|app-engine/.test(text)) return 'Compute';
  if (/(^|-)ai(-|$)|machine|vertex|vision|speech|translation|language|recommendation|model|tensor|automl|natural/.test(text)) return 'AI';
  if (/monitor|logging|trace|profiler|observ|operations|error-report/.test(text)) return 'Observability';
  if (/build|deploy|source|developer|code|workflow|test|debug|repository/.test(text)) return 'DevOps';
  if (/map|geospatial|location|route/.test(text)) return 'Maps';
  if (/media|video|livestream|transcoder/.test(text)) return 'Media';
  return 'Other';
}

const nameId = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function slug(value, fallback = 'icon') {
  const text = nameId(value);
  if (!text) return fallback;
  const base = text.slice(0, 32).replace(/-+$/g, '') || fallback;
  return /^[0-9]/.test(base) ? `icon-${base.slice(0, 27)}` : base;
}

function hash(value) {
  let number = 2166136261;
  for (const character of value.toLowerCase()) number = Math.imul(number ^ character.charCodeAt(0), 16777619);
  return (number >>> 0).toString(36).padStart(6, '0').slice(-6);
}

function fileKey(path) {
  return path.split('/').filter(Boolean).filter(part => !/^(?:azure_public_service_icons|icons|architecture-service-icons_\d+|resource-icons_\d+|architecture-group-icons_\d+|category-icons_\d+)$/i.test(part))
    .map(part => part.toLowerCase()).join('/');
}

function hashedId(base, key) {
  return `${base.slice(0, 25).replace(/-+$/g, '')}-${hash(key)}`;
}

function fileId(stem) {
  const text = nameId(stem);
  return text.length > 32 ? hashedId(slug(text), text) : slug(text);
}

function title(value) {
  return String(value ?? '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

const acronyms = new Set(['ai', 'api', 'arn', 'aws', 'cdn', 'cli', 'cpu', 'db', 'dns', 'ecs', 'ec2', 'eks', 'elb', 'efs', 'ebs',
  'gke', 'gpu', 'hsm', 'http', 'https', 'ia', 'iam', 'id', 'iot', 'ip', 'json', 'kms', 'ml', 'nat', 'nlp', 'os', 'rds', 's3',
  'sdk', 'saml', 'sql', 'ssl', 'ssm', 'tcp', 'tpu', 'url', 'vm', 'vpc', 'vpn', 'waf', 'xml']);

function friendly(value) {
  return title(value).replace(/\b[a-z0-9]+\b/gi, word => acronyms.has(word.toLowerCase()) ? word.toUpperCase() : word)
    .replace(/\bIot\b/gi, 'IoT').replace(/\bPubsub\b/gi, 'PubSub').replace(/\bPrivleged\b/gi, 'Privileged')
    .replace(/\bPromethus\b/gi, 'Prometheus').replace(/\bVmware\b/gi, 'VMware').replace(/\bGke\b/g, 'GKE')
    .replace(/\bSsd\b/gi, 'SSD').replace(/\bVpn\b/gi, 'VPN').replace(/\bNat\b/gi, 'NAT');
}

function category(provider, value) {
  const key = String(value ?? '').toLowerCase().replace(/[_-]+/g, ' ').trim();
  if (provider === 'azure') return azureCategories[key] ?? (title(key) || 'Other');
  if (provider === 'google') return googleCategories[key] ?? (title(key) || 'Other');
  if (provider === 'aws') return awsCategories[nameId(key)] ?? (title(key) || 'Other');
  return title(key) || 'Other';
}

function keywords(...values) {
  return [...new Set(values.flat().filter(Boolean).map(value => String(value).trim().slice(0, 40)).filter(Boolean))].slice(0, 24);
}

function glob(pattern) {
  let expression = '';
  for (let index = 0; index < pattern.length; index++) {
    if (pattern.slice(index, index + 3) === '**/') { expression += '(?:.*/)?'; index += 2; }
    else if (pattern.slice(index, index + 2) === '**') { expression += '.*'; index++; }
    else if (pattern[index] === '*') expression += '[^/]*';
    else expression += pattern[index].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${expression}$`, 'i');
}

function mappingRules(provider) {
  if (prepared.has(provider)) return prepared.get(provider);
  const specificity = pattern => (pattern.split('/').filter(part => part && !part.includes('*')).length * 10)
    + (pattern.split('/').at(-1).includes('*') ? 0 : 100) + pattern.replace(/[*?/]/g, '').length;
  const entries = Object.entries(iconProviders[provider].map.mapping).sort(([left], [right]) => specificity(left) - specificity(right))
    .map(([pattern, value]) => [pattern, value, glob(pattern)]);
  const names = new Map();
  const stems = new Map();
  if (provider === 'azure') {
    for (const [pattern, value] of entries) {
      const basename = pattern.split('/').at(-1).toLowerCase();
      if (!names.has(basename)) names.set(basename, value);
      const stem = basename.replace(/^\d+\s*-?icon-service-/i, '').replace(/\.svg$/i, '');
      if (!stems.has(stem)) stems.set(stem, value);
    }
  }
  const rules = { entries, names, stems };
  prepared.set(provider, rules);
  return rules;
}

function mapping(provider, path) {
  const name = path.split('/').at(-1);
  const { entries, names, stems } = mappingRules(provider);
  const candidates = [path, provider === 'aws' ? path.replace(/_(?:16|32|48|64)(?=\.svg$)/i, '_48') : path];
  if (provider === 'aws') {
    candidates.push(...candidates.slice().map(candidate => candidate.replace(/_(?:dark|light)(?=_(?:16|32|48|64)\.svg$|\.svg$)/i, '')
      .replace(/_(?:16|32|48|64)_(?:dark|light)(?=\.svg$)/i, '_48')));
  }
  const found = {};
  for (const [, value, expression] of entries) {
    if (candidates.some(candidate => expression.test(candidate))) Object.assign(found, value);
  }
  if (provider === 'azure') {
    const stem = name.replace(/^\d+\s*-?icon-service-/i, '').replace(/\.svg$/i, '');
    const exact = names.get(name.toLowerCase()) ?? stems.get(stem.toLowerCase());
    if (exact) Object.assign(found, exact);
  }
  return found;
}

function pathName(provider, path) {
  const parts = path.split('/');
  const file = parts.at(-1).replace(/\.svg$/i, '');
  if (provider === 'azure') {
    const folder = parts.at(-2)?.toLowerCase() ?? '';
    return { stem: file.replace(/^\d+\s*-?icon-service-/i, ''), folder, kind: 'service' };
  }
  if (provider === 'aws') {
    const group = parts.find(part => /^arch_|^res_|^category-icons|^architecture-group/i.test(part));
    const resource = /^res_/i.test(file);
    const category = /^arch-category_/i.test(file);
    const boundary = /architecture-group/i.test(path);
    const name = file.replace(/^(?:arch-category_|arch_|res_)/i, '').replace(/_(?:dark|light)(?=_\d+$|$)/i, '')
      .replace(/_(?:16|32|48|64)(?:_dark|_light)?$/i, '');
    return { stem: name, folder: group?.replace(/^(?:arch_|res_)/i, '') ?? (boundary ? 'Groups' : 'Other'),
      kind: category ? 'category' : boundary ? 'group' : resource ? 'resource' : 'service' };
  }
  const root = parts.findIndex(part => /^(?:unique icons|category icons)$/i.test(part));
  const folder = root >= 0 ? parts[root + 1] : '';
  const legacy = root < 0;
  return { stem: legacy ? file : folder ?? file, folder: legacy ? '' : parts[root], kind: !legacy && /^category icons$/i.test(parts[root]) ? 'category' : 'service', legacy };
}

function selectAws(path) {
  const name = path.split('/').at(-1);
  if (/^arch-category_/i.test(name)) return /_64\.svg$/i.test(name);
  if (/^arch_/i.test(name)) return /_64\.svg$/i.test(name);
  if (/^res_/i.test(name)) return true;
  return /architecture-group/i.test(path);
}

function awsName(info) {
  if (info.kind === 'category') return friendly(info.stem.replace(/^category[-_]/i, ''));
  if (info.kind !== 'resource') return friendly(info.stem);
  const [service, ...things] = info.stem.split('_');
  if (!things.length) return friendly(info.stem.replace(/^(?:aws|amazon)-/i, ''));
  const abbreviations = {
    'amazon-simple-storage-service': 'S3', 'amazon-elastic-container-service': 'ECS', 'amazon-elastic-container-registry': 'ECR',
    'amazon-elastic-kubernetes-service': 'EKS', 'amazon-vpc': 'VPC', 'amazon-braket': 'Braket', 'amazon-route-53': 'Route 53',
    'amazon-ec2': 'EC2', 'amazon-relational-database-service': 'RDS', 'amazon-virtual-private-cloud': 'VPC',
    'amazon-elasticache': 'ElastiCache', 'aws-identity-access-management': 'IAM', 'aws-identity-and-access-management': 'IAM',
    'aws-key-management-service': 'KMS', 'aws-app-mesh': 'App Mesh', 'aws-systems-manager': 'Systems Manager',
    'aws-iot': 'IoT', 'aws-transfer-family': 'Transfer Family', 'elastic-load-balancing': '',
    'amazon-elastic-block-store': 'EBS', 'amazon-elastic-file-system': 'EFS', 'amazon-simple-queue-service': 'SQS',
    'amazon-simple-notification-service': 'SNS',
  };
  const short = abbreviations[nameId(service)] ?? friendly(service.replace(/^(?:aws|amazon)-/i, ''));
  let thing = friendly(things.join(' ')).replace(/^(?:AWS|Amazon)\s+/i, '').replace(/\bZone IA\b/i, 'Zone-IA');
  if (short) thing = thing.replace(new RegExp(`^${short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+`, 'i'), '');
  if (short === 'IoT') thing = thing.replace(/^Thing\s+/i, '');
  if (short === 'VPC') thing = thing.replace(/^Virtual Private Cloud(?:\s+VPC)?$/i, '');
  if (short === 'Route 53') thing = thing.replace(/^Route\s+/i, '');
  return [short, thing].filter(Boolean).join(' ');
}

function darkArtwork(svg) {
  const paints = { primary: { dark: false, bright: false }, stroke: { dark: false, bright: false } };
  for (const match of svg.matchAll(/(fill|stroke|stop-color|color)\s*[:=]\s*["']?(#[\da-f]{3,8}|black|gray|grey|white|rgba?\([^)]+\))/gi)) {
    const key = match[1].toLowerCase() === 'stroke' ? 'stroke' : 'primary';
    const value = match[2].toLowerCase();
    let rgb;
    if (value.startsWith('#')) {
      const hex = value.slice(1);
      if (![3, 4, 6, 8].includes(hex.length)) continue;
      if (hex.length === 8 && parseInt(hex.slice(6), 16) < 128) continue;
      const full = hex.length <= 4 ? hex.slice(0, 3).split('').map(char => char + char).join('') : hex.slice(0, 6);
      rgb = [0, 2, 4].map(index => parseInt(full.slice(index, index + 2), 16));
    } else if (value.startsWith('rgb')) {
      const channels = value.slice(value.indexOf('(') + 1, -1).split(',');
      if (channels[3] !== undefined && Number(channels[3].trim()) < 0.5) continue;
      rgb = channels.slice(0, 3).map(part => {
        const text = part.trim();
        return text.endsWith('%') ? Number(text.slice(0, -1)) * 2.55 : Number(text);
      });
      if (rgb.some(number => !Number.isFinite(number))) continue;
    } else rgb = value === 'black' ? [0, 0, 0] : value === 'white' ? [255, 255, 255] : [128, 128, 128];
    if (rgb.every(channel => channel > 230)) continue;
    const light = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    if (light > 100) paints[key].bright = true;
    if (light < 65) paints[key].dark = true;
  }
  const primary = paints.primary;
  return primary.dark || primary.bright ? primary.dark && !primary.bright : paints.stroke.dark && !paints.stroke.bright;
}

function iconOf(provider, path, svg, { priority = 0 } = {}) {
  const info = pathName(provider, path);
  const mapped = mapping(provider, path);
  const google = provider === 'google' ? googleGroup(info.stem) : '';
  const group = provider === 'aws' && info.kind === 'group' ? 'Groups'
    : provider === 'aws' && info.kind === 'category' ? 'Categories'
    : provider === 'google' && info.kind === 'category' ? 'Categories'
    : mapped.category && mapped.category !== 'Other' ? mapped.category
    : provider === 'azure' || provider === 'aws' ? category(provider, info.folder)
    : google !== 'Other' || info.legacy ? google : category(provider, info.stem);
  const id = mapped.id ?? fileId(info.stem);
  const name = (mapped.name ?? (provider === 'aws' ? awsName(info) : friendly(info.stem))) || 'Icon';
  const search = [iconProviders[provider].name, ...info.stem.split(/[-_]/), info.folder, group, ...(mapped.keywords ?? [])];
  const fullName = provider === 'aws' && info.kind === 'resource' ? friendly(info.stem) : undefined;
  if (fullName) search.push(fullName.slice(0, 40), ...info.stem.split('_').map(part => friendly(part)));
  const variantMatch = provider === 'aws' ? /_(dark|light)(?=_\d+\.svg$|\.svg$)/i.exec(path) : null;
  const dark = variantMatch?.[1].toLowerCase() === 'dark';
  const light = variantMatch?.[1].toLowerCase() === 'light';
  const variant = dark ? 'dark' : light ? 'light' : '';
  return {
    id, name: name.slice(0, 80), ...(fullName ? { fullName: fullName.slice(0, 80) } : {}),
    category: group, keywords: keywords(search),
    size: [112, 104], resize: 'aspect', labelTitle: true,
    geometry: [{ svg, tile: provider !== 'aws' && darkArtwork(svg), frame: { x: 0, y: 0, width: 'w', height: 'min(w,h*64/104)' } }],
    textBox: { x: 2, y: 'min(w,h*64/104)+2', width: 'w-4', height: 'h-min(w,h*64/104)-2' },
    ports: [{ id: 'north', x: 'w/2', y: 0, dir: 'north' }, { id: 'east', x: 'min(w,(w+min(w,h*64/104))/2)', y: 'min(w,h*64/104)/2', dir: 'east' },
      { id: 'south', x: 'w/2', y: 'h', dir: 'south' }, { id: 'west', x: 'max(0,(w-min(w,h*64/104))/2)', y: 'min(w,h*64/104)/2', dir: 'west' }],
    _path: path, _key: fileKey(path), _priority: priority, _kind: info.kind, _source: svg, _variant: variant, _folder: info.folder,
    _rank: mapped.id ? 2 : info.kind === 'service' ? 1 : 0,
  };
}

export function iconMessage(item) {
  const name = iconProviders[item.provider]?.name ?? item.provider;
  const skipped = item.skipped ? ` ${item.skipped === 1 ? 'One picture could not be used.' : `${item.skipped} pictures could not be used.`}` : '';
  const added = `Added ${item.count} ${name} ${item.count === 1 ? 'icon' : 'icons'}`;
  if (item.stored === false) return `${added} for now. This ${item.browser === false ? 'device' : 'browser'} could not keep ${item.count === 1 ? 'it' : 'them'}, so add the ZIP again next time.${skipped}`;
  return `${added}.${skipped}`;
}

function pairKey(icon) {
  return icon._key.replace(/\/res_48_(?:dark|light)(?=\/)/i, '').replace(/_(?:dark|light)(?=_\d+\.svg$|\.svg$)/i, '');
}

function compare(left, right) {
  return right._rank - left._rank || (left._key < right._key ? -1 : Number(left._key > right._key))
    || (left._source < right._source ? -1 : Number(left._source > right._source));
}

function stableIcons(provider, icons) {
  const paired = new Map();
  for (const icon of icons.sort(compare)) {
    if (provider !== 'aws') { paired.set(icon._key, icon); continue; }
    const key = pairKey(icon);
    const old = paired.get(key);
    if (!old) { paired.set(key, icon); continue; }
    if (old._source === icon._source) { old.keywords = keywords(old.keywords, icon.keywords); continue; }
    if (old._variant === 'dark' && icon._variant !== 'dark') {
      icon.geometry[0].darkSvg = old._source;
      icon.keywords = keywords(icon.keywords, old.keywords);
      paired.set(key, icon);
    } else if (icon._variant === 'dark' && old._variant !== 'dark') {
      old.geometry[0].darkSvg = icon._source;
      old.keywords = keywords(old.keywords, icon.keywords);
    } else {
      paired.set(icon._key, icon);
    }
  }
  const groups = new Map();
  for (const icon of paired.values()) {
    if (!groups.has(icon.id)) groups.set(icon.id, []);
    groups.get(icon.id).push(icon);
  }
  const used = new Set();
  const found = [];
  for (const group of groups.values()) {
    group.sort(compare);
    const modern = provider === 'google' ? Math.max(...group.map(icon => icon._priority)) : 0;
    const candidates = provider === 'google' ? group.filter(icon => icon._priority === modern) : group;
    for (const [index, icon] of candidates.entries()) {
      if (index) icon.id = hashedId(icon.id, icon._key);
      while (used.has(icon.id)) icon.id = hashedId(icon.id, `${icon._key}:${icon._source}`);
      used.add(icon.id);
      found.push(icon);
    }
  }
  const names = new Map();
  for (const icon of found) {
    if (!names.has(icon.name)) names.set(icon.name, []);
    names.get(icon.name).push(icon);
  }
  for (const group of names.values()) {
    if (group.length < 2) continue;
    if (provider === 'aws' && new Set(group.map(icon => icon._folder)).size > 1) {
      for (const icon of group) icon.name = `${icon.name} (${friendly(icon._folder)})`.slice(0, 80);
    } else {
      for (const [index, icon] of group.entries()) if (index) icon.name = `${icon.name.slice(0, 75)} (${index + 1})`;
    }
  }
  return found;
}

function removeInternals(icon) {
  const result = { ...icon };
  delete result._path;
  delete result._key;
  delete result._priority;
  delete result._kind;
  delete result._source;
  delete result._variant;
  delete result._folder;
  delete result._rank;
  return result;
}

/** Real vendor ZIPs are read lazily; duplicate Azure art and AWS size variants never create duplicate choices. */
export async function readIconSet(provider, inputs, { files = globalThis.LedgerBoardProjectFiles, progress = () => undefined } = {}) {
  if (!Object.hasOwn(iconProviders, provider)) throw new Error('Choose Azure, AWS or Google Cloud icons.');
  if (!files?.iconArchive) throw new Error('The icon ZIP reader could not be loaded.');
  const pictures = [];
  const list = Array.isArray(inputs) ? inputs : [inputs];
  let skipped = 0;
  for (const item of list) {
    if (item?.files) {
      skipped += Number.isSafeInteger(item.skipped) && item.skipped > 0 ? item.skipped : 0;
      for (const entry of item.files) {
        if (files.iconPath?.(entry.path)) {
          pictures.push({ path: entry.path, read: async () => {
            if (typeof entry.source === 'string') return entry.source;
            if (entry.file.size > packLimits.svg) throw Object.assign(new Error('An icon in this folder is too large.'), { code: 'icon-too-large' });
            const bytes = await entry.file.arrayBuffer();
            try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
            catch (error) {
              if (error instanceof TypeError) throw Object.assign(new Error(`${entry.path} is not UTF-8 text.`), { code: 'file-encoding' });
              throw error;
            }
          } });
        }
      }
      continue;
    }
    const archive = await files.iconArchive(item.file ?? item);
    skipped += archive.skipped ?? 0;
    pictures.push(...archive.entries.map(entry => ({ path: entry.path, read: () => archive.read(entry) })));
  }
  const selected = pictures.filter(picture => provider !== 'aws' || selectAws(picture.path))
    .sort((left, right) => fileKey(left.path).localeCompare(fileKey(right.path), 'en'));
  if (!selected.length) throw new Error(skipped ? `No ${iconProviders[provider].name} SVG icons could be used.` : `No ${iconProviders[provider].name} SVG icons were found.`);
  if (selected.length > packLimits.shapes) throw new Error(`This icon set has too many pictures (maximum ${packLimits.shapes}).`);
  const found = [];
  const art = new Map();
  let total = 0;
  let last = globalThis.performance?.now() ?? 0;
  for (const [index, picture] of selected.entries()) {
    if (index % 16 === 0) progress({ current: index, total: selected.length });
    const now = globalThis.performance?.now() ?? 0;
    if (now - last >= 8 || !globalThis.performance && index % 16 === 0) {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      else await new Promise(resolve => setTimeout(resolve, 0));
      last = globalThis.performance?.now() ?? 0;
    }
    let svg;
    try { svg = await picture.read(); }
    catch (error) { if (['file-encoding', 'icon-too-large'].includes(error.code)) { skipped++; continue; } throw error; }
    try { inspectIconSvg(svg); } catch { skipped++; continue; }
    total += packByteLength(svg);
    if (total > packLimits.svgTotal) throw new Error(`This icon set is too large (maximum ${packLimits.svgTotal} bytes).`);
    const priority = provider === 'google' && !pathName(provider, picture.path).legacy ? 2 : 1;
    const icon = iconOf(provider, picture.path, svg, { priority });
    if (provider === 'azure') {
      const match = art.get(svg);
      if (match) {
        match.keywords = keywords(match.keywords, icon.keywords);
        if (icon.category !== 'Other' && match.category === 'Other') match.category = icon.category;
        continue;
      }
      art.set(svg, icon);
    }
    found.push(icon);
  }
  if (!found.length) throw new Error(`No ${iconProviders[provider].name} SVG icons could be used.`);
  const shapes = stableIcons(provider, found);
  const categories = new Map();
  for (const icon of shapes) {
    const id = slug(icon.category);
    if (!categories.has(id)) categories.set(id, { id, name: icon.category });
    icon.category = id;
  }
  if (!categories.has('other')) categories.set('other', { id: 'other', name: 'Other' });
  if (categories.size > packLimits.categories) throw new Error('This icon set has too many groups.');
  const data = { format: 1, id: iconProviders[provider].id, name: `${iconProviders[provider].name} icons`,
    version: '1.0.0', license: 'Vendor terms', origin: iconProviders[provider].url,
    description: iconProviders[provider].terms, iconSet: { provider }, categories: [...categories.values()],
    shapes: shapes.map(removeInternals) };
  progress({ current: selected.length, total: selected.length, added: data.shapes.length, skipped });
  return data;
}

/** The project is never given a full device set; a single icon goes into a deterministic fragment. */
export async function addIconSets({ provider, inputs, device, files, progress } = {}) {
  const grouped = new Map();
  for (const input of inputs) {
    const key = input.provider ?? provider ?? 'unknown';
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(input);
  }
  const added = [];
  for (const [key, group] of grouped) {
    let skipped = 0;
    const data = await readIconSet(key, group, { files, progress: value => {
      if (value.skipped !== undefined) skipped = value.skipped;
      progress?.(value);
    } });
    const current = listDeviceIconPacks().find(pack => pack.id === iconProviders[key].id);
    let old = current;
    let stored = true;
    try {
      const saved = await device.read(key);
      old = saved && current ? mergeIconPacks(saved, current) : saved ?? current;
    }
    catch { stored = false; }
    const pack = old ? mergeIconPacks(old, data) : data;
    registerDeviceIconPack(pack, { stored: true });
    if (stored) {
      try { await device.write(key, pack); }
      catch { stored = false; }
    }
    markIconDeviceLoaded(key);
    added.push({ provider: key, count: pack.shapes.length, skipped,
      ...(!stored ? { stored: false, browser: device.browser !== false } : {}) });
  }
  return added;
}
