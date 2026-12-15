const { open } = require('node:fs/promises');

async function read(path, max) {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > max) throw new Error(`${path}: expected a regular file within the byte limit`);
    const bytes = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== info.size) throw new Error(`${path}: file size changed while reading`);
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, length));
  } finally {
    await file.close();
  }
}

async function main([command, ...args]) {
  const { limits, readDiagram, readDiagramJson } = await import('../src/webview/diagram-document.mjs');
  async function load(path) {
    const result = readDiagram(await read(path, limits.bytes));
    if (result.kind === 'unsupported') throw new Error(`${path}: unsupported diagram version ${result.version} (read-only)`);
    return result.document;
  }
  if (command === 'validate' && args.length === 1) {
    const document = await load(args[0]);
    console.log(`Valid diagram v${document.version}: ${document.id}`);
  } else if (command === 'diff' && args.length === 2) {
    const { diffDiagrams } = await import('../src/webview/diagram-diff.mjs');
    const [before, after] = await Promise.all(args.map(load));
    console.log(JSON.stringify(diffDiagrams(before, after), null, 2));
  } else if (command === 'propose' && args.length === 3) {
    const { makeProposal } = await import('../src/webview/diagram-proposal.mjs');
    const [path, page, opsFile] = args;
    const [document, source] = await Promise.all([load(path), read(opsFile, limits.bytes)]);
    const proposal = await makeProposal(document, page, readDiagramJson(source));
    console.log(JSON.stringify(proposal, null, 2));
  } else {
    throw new Error('Usage: diagram validate FILE | diff BEFORE AFTER | propose BASE PAGE OPS.json');
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
