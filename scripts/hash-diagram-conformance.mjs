import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../docs/diagrams/spec/conformance/', import.meta.url));

export function corpusHashes() {
  const files = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name !== 'sha256.json')
    .map(entry => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
  return Object.fromEntries(files.map(name =>
    [name, createHash('sha256').update(readFileSync(path.join(directory, name))).digest('hex')]));
}

export function formatCorpusHashes(hashes = corpusHashes()) {
  // Keep paths and hashes on separate lines so a fixture named "key" is not mistaken for a credential.
  return `{\n${Object.entries(hashes).map(([name, hash]) =>
    `  ${JSON.stringify(name)}:\n    ${JSON.stringify(hash)}`).join(',\n')}\n}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(path.join(directory, 'sha256.json'), formatCorpusHashes());
}
