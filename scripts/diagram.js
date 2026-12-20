const { open, writeFile } = require('node:fs/promises');

async function read(path, max, tooLarge = 'expected a regular file within the byte limit') {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error(`${path}: expected a regular file`);
    if (info.size > max) throw new Error(`${path}: ${tooLarge}`);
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
  if (command === 'pack-from-svg') {
    const { packFromSvg } = await import('./diagram-svg-pack.mjs');
    const result = await packFromSvg(args);
    if (result.lines.length) console.log(result.lines.join('\n'));
    if (result.strict) throw new Error('--strict: non-exact icons were reported; nothing was written');
    return;
  }
  const { limits, readDiagramJson } = await import('../src/webview/diagram-document.mjs');
  const { encodeDiagram, peekHeader, readDiagram, upgradeDocument } = await import('../src/webview/diagram-codec.mjs');
  async function load(path) {
    const result = readDiagram(await read(path, limits.bytes));
    if (result.kind === 'unsupported') throw new Error(`${path}: unsupported diagram version ${result.version} (read-only)`);
    return result.document;
  }
  if (command === 'validate' && args.length === 1) {
    const document = await load(args[0]);
    console.log(`Valid diagram v${document.version}: ${document.id}`);
  } else if (command === 'info' && args.length === 1) {
    const source = await read(args[0], limits.bytes);
    let header = peekHeader(source);
    if (!header) {
      const { id, title, tickets, version } = await load(args[0]);
      header = { id, title, tickets, version };
    }
    console.log(JSON.stringify(header, null, 2));
  } else if (command === 'upgrade' && [1, 2].includes(args.length)) {
    const document = await load(args[0]);
    const drawing = encodeDiagram(document.version === 1 ? upgradeDocument(document) : document);
    if (args.length === 1) {
      process.stdout.write(drawing);
    } else {
      // 'wx' refuses to replace an existing file, so neither the input nor other work is overwritten.
      await writeFile(args[1], drawing, { flag: 'wx' });
      console.log(`Wrote ${args[1]}`);
    }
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
  } else if ((command === 'render' && [1, 2].includes(args.length))
    || (command === 'check-preview' && [2, 3].includes(args.length))) {
    const { sceneSvg } = await import('../src/webview/diagram-render.mjs');
    // Previews always use the v2 model the Studio edits, so a legacy file and its upgrade render alike.
    const loaded = await load(args[0]);
    const document = loaded.version === 1 ? upgradeDocument(loaded) : loaded;
    const page = args.at(command === 'render' ? 1 : 2) ?? document.pageOrder[0];
    const preview = sceneSvg(document, page);
    if (command === 'render') {
      process.stdout.write(preview);
    } else {
      const stale = 'stale preview; regenerate it with diagram render.';
      if (await read(args[1], Buffer.byteLength(preview, 'utf8'), stale) !== preview) {
        throw new Error(`${args[1]}: ${stale}`);
      }
    }
  } else {
    throw new Error('Usage: diagram validate FILE | info FILE | upgrade FILE [OUT.ledgerdraw] | diff BEFORE AFTER | propose BASE PAGE OPS.json | render FILE [PAGE] | check-preview FILE SVG [PAGE] | pack-from-svg INPUT_DIR OUT_DIR --id PREFIX --name TEXT --license TEXT --origin TEXT [--map MAPPING.json] [--size 64] [--split category|count] [--strict]');
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
