const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { svgDocument } = require('../fixtures/diagram-svg-fixtures.js');
const { repositoryPath } = require('../helpers/repository.js');

const cli = repositoryPath('scripts', 'diagram.js');
const guidePath = repositoryPath('docs', 'diagrams', 'packs', 'aws.md');
const mapPath = repositoryPath('docs', 'diagrams', 'packs', 'aws.map.json');
const read = file => fs.readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
const slug = category => category.toLowerCase().replace(/ /g, '-');
const services = {
  'Arch_Compute/48/Arch_Amazon-EC2_48.svg': ['ec2', 'Amazon EC2', 'Compute'],
  'Arch_Compute/48/Arch_AWS-Lambda_48.svg': ['lambda', 'AWS Lambda', 'Compute'],
  'Arch_Storage/48/Arch_Amazon-Simple-Storage-Service_48.svg': ['s3', 'Amazon S3', 'Storage'],
  'Arch_Databases/48/Arch_Amazon-DynamoDB_48.svg': ['dynamodb', 'Amazon DynamoDB', 'Databases'],
  'Arch_Networking-Content-Delivery/48/Arch_Amazon-Virtual-Private-Cloud_48.svg': ['vpc', 'Amazon VPC', 'Networking'],
  'Arch_Networking-Content-Delivery/48/Arch_Amazon-API-Gateway_48.svg': ['api-gateway', 'Amazon API Gateway', 'Networking'],
  'Arch_Containers/48/Arch_Amazon-Elastic-Kubernetes-Service_48.svg': ['eks', 'Amazon EKS', 'Containers'],
  'Arch_Security-Identity/48/Arch_AWS-Identity-and-Access-Management_48.svg': ['iam', 'AWS IAM', 'Security'],
  'Arch_Artificial-Intelligence/48/Arch_Amazon-Bedrock_48.svg': ['bedrock', 'Amazon Bedrock', 'AI'],
  'Arch_Application-Integration/48/Arch_Amazon-Simple-Queue-Service_48.svg': ['sqs', 'Amazon SQS', 'Integration'],
  'Arch_Analytics/48/Arch_Amazon-Athena_48.svg': ['athena', 'Amazon Athena', 'Analytics'],
  'Arch_Management-Tools/48/Arch_Amazon-CloudWatch_48.svg': ['cloudwatch', 'Amazon CloudWatch', 'Management'],
  'Res_Compute/Res_Amazon-EC2_Instance_48.svg': ['ec2-instance', 'Amazon EC2 instance', 'Compute'],
  'Res_Compute/Res_AWS-Lambda_Lambda-Function_48.svg': ['lambda-function', 'AWS Lambda function', 'Compute'],
  'Res_Storage/Res_Amazon-Simple-Storage-Service_Bucket_48.svg': ['s3-bucket', 'Amazon S3 bucket', 'Storage'],
  'Res_Databases/Res_Amazon-DynamoDB_Table_48.svg': ['dynamodb-table', 'Amazon DynamoDB table', 'Databases'],
  'Res_Networking-Content-Delivery/Res_Amazon-VPC_NAT-Gateway_48.svg': ['vpc-nat-gateway', 'Amazon VPC NAT gateway', 'Networking'],
  'Res_Management-Governance/Res_AWS-CloudFormation_Stack_48.svg': ['cloudformation-stack', 'AWS CloudFormation stack', 'Management'],
  'Res_Security-Identity/Res_AWS-Identity-Access-Management_Role_48.svg': ['iam-role', 'AWS IAM role', 'Security'],
};

function workspace(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-aws-packs-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function put(directory, name, data) {
  const target = path.join(directory, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data);
  return target;
}

function synthetic(file) {
  const service = file.split('/').at(-1).startsWith('Arch_');
  return svgDocument('<path d="M1 1L23 1L23 23L1 23Z" fill="#123456"/>', `viewBox="0 0 ${service ? 64 : 48} ${service ? 64 : 48}"`);
}

function officialPath(file) {
  return file.startsWith('Arch_')
    ? `Architecture-Service-Icons_07312026/${file}`
    : `Resource-Icons_07312026/${file}`;
}

function shapeMap() {
  return json(mapPath);
}

test('the AWS mapping is valid, versioned and gives unique names, categories and IDs for services and resources', () => {
  const map = shapeMap();
  assert.equal(map.version, '07312026');
  assert.equal(map.packId, 'aws');
  assert.match(map.packId, /^[a-z][a-z0-9-]{0,31}$/);
  const entries = Object.entries(map.mapping);
  assert.ok(entries.length >= 35);
  const ids = new Set();
  const categories = new Set();
  const used = new Set();
  for (const [pattern, fields] of entries) {
    assert.match(pattern, /^\*\*\/(?:[^/]+\/)*[^/]*\.svg$/);
    assert.ok(fields.category && fields.keywords?.includes('AWS'), `${pattern} needs a category and AWS keyword`);
    assert.ok(fields.keywords.length >= 2, `${pattern} needs search keywords`);
    assert.match(fields.category, /^[A-Za-z][A-Za-z ]{0,79}$/);
    categories.add(fields.category);
    assert.match(`${map.packId}-${slug(fields.category)}`, /^[a-z][a-z0-9-]{0,31}$/);
    if (fields.id) {
      assert.match(fields.id, /^[a-z][a-z0-9-]{0,31}$/);
      assert.ok(!ids.has(fields.id), `${fields.id} is repeated`);
      ids.add(fields.id);
      used.add(fields.category);
      assert.ok(fields.name);
      assert.match(pattern, /\/(?:Arch|Res)_[^/]+_48\.svg$/);
      assert.ok(fields.keywords.includes(pattern.includes('/Arch_') ? 'service' : 'resource'));
    }
  }
  assert.deepEqual([...categories].sort(), ['AI', 'Analytics', 'Applications', 'Blockchain', 'Compute', 'Containers', 'Databases', 'DevOps', 'Games',
    'General', 'Integration', 'IoT', 'Management', 'Media', 'Migration', 'Networking', 'Other', 'Quantum', 'Satellite', 'Security', 'Storage', 'Support', 'Web']);
  assert.deepEqual([...used].sort(), ['AI', 'Analytics', 'Compute', 'Containers', 'Databases', 'General', 'Integration', 'Management', 'Networking', 'Security', 'Storage']);
  for (const [file, [id, name, category]] of Object.entries(services)) {
    const fields = map.mapping[`**/${file.split('/').at(-1)}`];
    assert.deepEqual([fields?.id, fields?.name, fields?.category], [id, name, category], file);
  }
});

test('the repository contains no AWS vendor SVG files or embedded artwork markers', () => {
  const tracked = spawnSync('git', ['ls-files', '--', '*.svg'], { cwd: repositoryPath(), encoding: 'utf8' });
  assert.ifError(tracked.error);
  assert.equal(tracked.status, 0, tracked.stderr);
  assert.doesNotMatch(tracked.stdout, /(?:^|[/\\])(?:Arch|Res)_[^/\\]+\.svg$/mi);
  const artwork = spawnSync('git', ['grep', '-I', '-n', '-E', 'Amazon Web Services|AWS Architecture Icons|Architecture-Service-Icons|Resource-Icons', '--', '*.svg'],
    { cwd: repositoryPath(), encoding: 'utf8' });
  assert.ifError(artwork.error);
  assert.equal(artwork.status, 1, artwork.stdout || artwork.stderr);
});

test('the AWS guide command converts official 48px filenames, installs packs and renders original synthetic artwork', async t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  const output = path.join(root, 'output');
  fs.mkdirSync(input);
  const map = shapeMap();
  const explicit = Object.entries(map.mapping).filter(([, fields]) => fields.id);
  for (const [file] of Object.entries(services)) put(input, officialPath(file), synthetic(file));
  const categoryFolders = new Map([
    ['AI', 'Artificial-Intelligence'], ['Analytics', 'Analytics'], ['Compute', 'Compute'], ['Containers', 'Containers'],
    ['Databases', 'Databases'], ['General', 'General-Icons'], ['Integration', 'Application-Integration'], ['Management', 'Management-Tools'],
    ['Networking', 'Networking-Content-Delivery'], ['Security', 'Security-Identity'], ['Storage', 'Storage'],
  ]);
  for (const [pattern, fields] of explicit) {
    const filename = pattern.slice(3);
    if (Object.keys(services).some(file => file.endsWith(`/${filename}`))) continue;
    const category = categoryFolders.get(fields.category);
    const resource = filename.startsWith('Res_');
    const folder = resource && fields.category === 'Management' ? 'Management-Governance' : category;
    const relative = resource ? `Res_${folder}/${filename}` : `Arch_${folder}/48/${filename}`;
    put(input, officialPath(relative), synthetic(relative));
  }
  const fallbacks = [
    ['Arch_Compute/48/Arch_AWS-Batch_48.svg', 'aws-batch', 'AWS Batch', 'Compute'],
    ['Res_Compute/Res_Amazon-EC2_AMI_48.svg', 'amazon-ec2-ami', 'Amazon EC2 AMI', 'Compute'],
    ['Arch_Games/48/Arch_Amazon-GameLift-Servers_48.svg', 'amazon-gamelift-servers', 'Amazon GameLift Servers', 'Games'],
    ['Res_General-Icons/Res_48_Light/Res_User_48_Light.svg', 'user', 'User', 'General'],
    ['Arch_Games/48/Arch_48.svg', 'icon', 'Icon', 'Games'],
    ['Arch_Business-Applications/48/Arch_Amazon-Connect_48.svg', 'amazon-connect', 'Amazon Connect', 'Applications'],
    ['Arch_Blockchain/48/Arch_Amazon-Managed-Blockchain_48.svg', 'amazon-managed-blockchain', 'Amazon Managed Blockchain', 'Blockchain'],
    ['Arch_Developer-Tools/48/Arch_AWS-CodeBuild_48.svg', 'aws-codebuild', 'AWS CodeBuild', 'DevOps'],
    ['Arch_Internet-of-Things/48/Arch_AWS-IoT-Core_48.svg', 'aws-iot-core', 'AWS IoT Core', 'IoT'],
    ['Arch_Media-Services/48/Arch_AWS-Elemental-MediaConvert_48.svg', 'aws-elemental-mediaconvert', 'AWS Elemental MediaConvert', 'Media'],
    ['Arch_Migration-Modernization/48/Arch_AWS-Migration-Hub_48.svg', 'aws-migration-hub', 'AWS Migration Hub', 'Migration'],
    ['Arch_Quantum-Technologies/48/Arch_Amazon-Braket_48.svg', 'amazon-braket', 'Amazon Braket', 'Quantum'],
    ['Arch_Satellite/48/Arch_AWS-Ground-Station_48.svg', 'aws-ground-station', 'AWS Ground Station', 'Satellite'],
    ['Arch_Customer-Enablement/48/Arch_AWS-Support_48.svg', 'aws-support', 'AWS Support', 'Support'],
    ['Arch_Front-End-Web-Mobile/48/Arch_AWS-Amplify_48.svg', 'aws-amplify', 'AWS Amplify', 'Web'],
    ['Arch_Unknown/48/Arch_Unknown_48.svg', 'unknown', 'Unknown', 'Other'],
  ];
  for (const [file] of fallbacks) put(input, officialPath(file), synthetic(file));
  const guide = read(guidePath);
  const command = guide.match(/^npm run diagram -- pack-from-svg .+$/m)?.[0];
  assert.ok(command, 'The guide must contain an exact copyable converter command');
  const parts = [...command.matchAll(/"([^"]*)"|(\S+)/g)].map(match => match[1] ?? match[2]);
  assert.deepEqual(parts.slice(0, 4), ['npm', 'run', 'diagram', '--']);
  const args = parts.slice(4);
  assert.equal(args[1], '../aws-icons');
  assert.equal(args[2], '../aws-packs');
  assert.equal(args[args.indexOf('--id') + 1], map.packId);
  assert.equal(args[args.indexOf('--map') + 1], 'docs/diagrams/packs/aws.map.json');
  assert.equal(args[args.indexOf('--split') + 1], 'category');
  assert.equal(args[args.indexOf('--size') + 1], '48');
  args[1] = input;
  args[2] = output;
  const npm = process.env.npm_execpath;
  const result = npm
    ? spawnSync(process.execPath, [npm, 'run', 'diagram', '--', ...args], { cwd: repositoryPath(), encoding: 'utf8' })
    : spawnSync(process.execPath, [cli, ...args], { cwd: repositoryPath(), encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const report = json(path.join(output, 'report.json'));
  assert.deepEqual(report.summary, { total: explicit.length + fallbacks.length, exact: explicit.length + fallbacks.length, approximated: 0, skipped: 0 });
  const packs = report.packs.map(entry => ({ ...entry, data: json(path.join(output, entry.file)) }));
  const shapes = packs.flatMap(pack => pack.data.shapes);
  for (const [file, [id, name, category]] of Object.entries(services)) {
    const shape = shapes.find(item => item.id === id);
    assert.ok(shape, `${file} must produce ${id}`);
    assert.deepEqual([shape.name, shape.category, shape.size], [name, slug(category), [48, 72]]);
    assert.deepEqual(shape.keywords, [...new Set(map.mapping[`**/${file.split('/').at(-1)}`].keywords)].sort());
  }
  for (const [file, id, name, category] of fallbacks) {
    const shape = shapes.find(item => item.id === id);
    assert.ok(shape, file);
    assert.deepEqual([shape.name, shape.category], [name, slug(category)]);
  }
  assert.deepEqual(new Set(shapes.map(shape => shape.category)), new Set(Object.values(map.mapping).map(fields => slug(fields.category))));
  assert.ok(packs.every(pack => /^[a-z][a-z0-9-]{0,31}$/.test(pack.id)));
  assert.ok(packs.some(pack => pack.id === 'aws-networking'));
  assert.ok(packs.some(pack => pack.id === 'aws-compute'));
  const registry = await import('../../src/webview/diagram-packs.mjs');
  const { createDiagramPackManager } = await import('../../src/webview/diagram-pack-store.mjs');
  const files = new Map();
  const manager = createDiagramPackManager({ registry, request: async (type, payload) => {
    if (type === 'diagramPackList') return { ok: true, entries: [...files].map(([name, source]) => ({ name, size: source.length })) };
    if (type === 'diagramPackRead') return { ok: true, file: { name: payload.name, source: files.get(payload.name) } };
    if (type === 'diagramPackWrite') { files.set(payload.name, payload.source); return { ok: true, file: { name: payload.name } }; }
    throw new Error(type);
  } });
  t.after(() => { for (const pack of packs) registry.unregisterPack(pack.id); });
  for (const pack of packs) {
    assert.deepEqual(registry.validatePack(pack.data), { ok: true, errors: [] });
    assert.equal((await manager.add(pack.file, read(path.join(output, pack.file)))).ok, true);
  }
  assert.equal(registry.resolveShape('aws-compute.ec2').name, 'Amazon EC2');
  assert.ok(registry.shapeGeometry('aws-compute.ec2', 48, 72).paths[0].image);
  const { sceneSvg } = await import('../../src/webview/diagram-render.mjs');
  const drawing = { version: 2, id: 'aws', title: 'AWS', tickets: [], pageOrder: ['p1'], pages: { p1: { name: 'Page', objects: {
    a: { kind: 'shape', shape: 'aws-compute.ec2', text: 'EC2', box: [0, 0, 48, 72] },
    b: { kind: 'shape', shape: 'aws-databases.dynamodb-table', text: 'Table', box: [80, 0, 48, 72] },
  }, order: ['a', 'b'] } } };
  const rendered = sceneSvg(drawing, 'p1');
  const images = [...new Set([...rendered.matchAll(/href="data:image\/svg\+xml;base64,([^"]+)"/g)].map(match => match[1]))];
  assert.equal(images.length, 2);
  assert.ok(images.every(encoded => Buffer.from(encoded, 'base64').toString('utf8').includes('fill="#123456"')));
  assert.match(rendered, /EC2/);
  assert.match(rendered, /Table/);
  assert.doesNotMatch(rendered, /not available/);
  assert.match(guide, /gradients/i);
  assert.match(guide, /nothing\s+is\s+uploaded|nothing[^\n]*upload/i);
  assert.match(guide, /diagrams\/packs\//);
  assert.match(guide, /07312026/);
  assert.match(guide, /nominatively/);
  assert.match(guide, /https:\/\/aws\.amazon\.com\/architecture\/icons\//);
  assert.match(guide, /https:\/\/aws\.amazon\.com\/trademark-guidelines\//);
});

test('the committed AWS sample uses only original groups and basic shapes and renders without missing packs', async () => {
  const source = read(repositoryPath('docs', 'diagrams', 'packs', 'aws-sample.ledgerdraw'));
  const { readDiagram, writeDiagram } = await import('../../src/webview/diagram-codec.mjs');
  const { resolveShape } = await import('../../src/webview/diagram-packs.mjs');
  await import('../../src/webview/diagram-pack-basic.mjs');
  const { sceneSvg } = await import('../../src/webview/diagram-render.mjs');
  const sample = readDiagram(source);
  assert.equal(sample.kind, 'editable');
  assert.equal(source, writeDiagram(sample.document), 'The committed sample must be canonical');
  const objects = Object.values(sample.document.pages.p1.objects);
  const refs = new Set(objects.filter(object => object.kind === 'shape').map(object => object.shape));
  for (const ref of refs) assert.ok(resolveShape(ref), `${ref} must render without downloaded icons`);
  assert.deepEqual([...refs].sort(), ['aws-groups.auto-scaling-group', 'aws-groups.availability-zone', 'aws-groups.aws-cloud',
    'aws-groups.private-subnet', 'aws-groups.public-subnet', 'aws-groups.region', 'aws-groups.security-group', 'aws-groups.vpc']);
  assert.ok(objects.some(object => object.kind === 'rect'));
  assert.ok(objects.some(object => object.kind === 'ellipse'));
  assert.ok(objects.some(object => object.kind === 'arrow'));
  assert.ok(objects.some(object => object.kind === 'group'));
  assert.doesNotMatch(sceneSvg(sample.document, 'p1'), /not available/);
});
