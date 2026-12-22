import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fixture from '../test/fixtures/vscode-ui-fixture.js';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(repositoryRoot, 'node_modules', 'vscode-extension-tester', 'out', 'cli.js');
const spec = 'out/ui-test/board.spec.js';
const { installedIdentity } = fixture;

export function uiEnvironment(env = process.env, root = repositoryRoot, temporary = os.tmpdir()) {
  if (env.EXTENSION_DEV_PATH) {
    throw new Error('Unset EXTENSION_DEV_PATH: the UI suite must load the installed VSIX, not source.');
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const storage = env.TEST_RESOURCES ? path.resolve(env.TEST_RESOURCES) : path.join(temporary, 'ledgerboard-ui');
  const vsix = env.LEDGERBOARD_UI_VSIX
    ? path.resolve(root, env.LEDGERBOARD_UI_VSIX)
    : path.join(root, `${manifest.name}-${manifest.version}.vsix`);
  const extensions = env.EXTENSIONS_FOLDER ? path.resolve(env.EXTENSIONS_FOLDER) : path.join(storage, 'extensions');
  const workspace = env.LEDGERBOARD_UI_WORKSPACE ? path.resolve(env.LEDGERBOARD_UI_WORKSPACE) : undefined;
  return {
    ...env,
    CODE_VERSION: !env.CODE_VERSION || env.CODE_VERSION === 'stable' ? 'latest' : env.CODE_VERSION,
    TEST_RESOURCES: storage,
    EXTENSIONS_FOLDER: extensions,
    LEDGERBOARD_UI_VSIX: vsix,
    ...(workspace ? { LEDGERBOARD_UI_WORKSPACE: workspace } : {}),
  };
}

export function assertVsix(vsix) {
  if (!vsix.endsWith('.vsix') || /[?*{}\[\]]/.test(vsix)) {
    throw new Error(`Expected one literal VSIX path, not a glob: ${vsix}`);
  }
  if (!fs.existsSync(vsix) || !fs.statSync(vsix).isFile()) {
    throw new Error(`VSIX not found: ${vsix}. Run npm run test:packaging first, or set LEDGERBOARD_UI_VSIX to the exact artifact.`);
  }
  return vsix;
}

export function prepareWorkspace(storage, explicit) {
  fs.mkdirSync(storage, { recursive: true });
  if (explicit) {
    fs.mkdirSync(explicit, { recursive: true });
    if (fs.readdirSync(explicit).length > 0) {
      throw new Error(`The UI workspace must be empty and disposable: ${explicit}`);
    }
    return { directory: explicit, temporary: false };
  }
  return { directory: fs.mkdtempSync(path.join(storage, 'workspace-')), temporary: true };
}

export function exTesterArguments(step, environment) {
  const storage = ['--storage', environment.TEST_RESOURCES];
  const extensions = ['--extensions_dir', environment.EXTENSIONS_FOLDER];
  const version = ['--code_version', environment.CODE_VERSION];
  switch (step) {
    case 'get-vscode':
    case 'get-chromedriver':
      return [step, ...storage, ...version];
    case 'install-vsix':
      return [step, '-f', environment.LEDGERBOARD_UI_VSIX, ...storage, ...extensions];
    case 'run-tests':
      return [step, spec, ...storage, ...extensions, ...version, '--open_resource', environment.LEDGERBOARD_UI_WORKSPACE];
    default:
      throw new Error(`Unknown ExTester step: ${step}`);
  }
}

function runStep(step, environment) {
  const args = [cli, ...exTesterArguments(step, environment)];
  const linuxWithoutDisplay = step === 'run-tests' && process.platform === 'linux' && !environment.DISPLAY;
  const command = linuxWithoutDisplay ? 'xvfb-run' : process.execPath;
  const commandArgs = linuxWithoutDisplay ? ['-a', '-s', '-screen 0 1024x768x24', process.execPath, ...args] : args;
  console.log(`ExTester ${step}: ${environment.CODE_VERSION}`);
  const result = spawnSync(command, commandArgs, { cwd: repositoryRoot, env: environment, stdio: 'inherit' });
  if (result.error) {
    throw new Error(`Could not start ${command}: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    throw new Error(`ExTester ${step} failed (${result.signal ?? result.status}).`);
  }
}

function cleanup(workspace) {
  if (!workspace.temporary) {return;}
  try {
    fs.rmSync(workspace.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  } catch (error) {
    console.warn(`Could not remove UI workspace ${workspace.directory}: ${error.message}`);
  }
}

async function main(args) {
  if (args.length > 1 || (args.length === 1 && args[0] !== 'prepare')) {
    throw new Error('Usage: npm run test:vscode-ui [-- prepare]');
  }
  const environment = uiEnvironment();
  assertVsix(environment.LEDGERBOARD_UI_VSIX);
  if (args[0] === 'prepare' && !environment.LEDGERBOARD_UI_WORKSPACE) {
    throw new Error('Set LEDGERBOARD_UI_WORKSPACE when preparing for separate ExTester CLI commands.');
  }
  fs.mkdirSync(environment.EXTENSIONS_FOLDER, { recursive: true });
  const workspace = prepareWorkspace(environment.TEST_RESOURCES, environment.LEDGERBOARD_UI_WORKSPACE);
  environment.LEDGERBOARD_UI_WORKSPACE = workspace.directory;
  console.log(`UI workspace: ${workspace.directory}`);
  if (args[0] === 'prepare') {return;}
  try {
    for (const step of ['get-vscode', 'get-chromedriver', 'install-vsix', 'run-tests']) {
      runStep(step, environment);
      if (step === 'install-vsix') {
        const manifest = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'));
        installedIdentity(environment.EXTENSIONS_FOLDER, `${manifest.publisher}.${manifest.name}`, manifest.version, repositoryRoot);
      }
    }
  } finally {
    cleanup(workspace);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
