'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { card } = require('./board-fixtures.js');

function installedIdentity(extensions, id, version, repository) {
  const registry = path.join(extensions, 'extensions.json');
  if (!fs.existsSync(registry)) {
    throw new Error(`The installed extension registry was not found: ${registry}`);
  }
  const entries = JSON.parse(fs.readFileSync(registry, 'utf8'));
  if (!Array.isArray(entries)) {
    throw new Error(`The installed extension registry is not an array: ${registry}`);
  }
  const matches = entries.filter((entry) => entry?.identifier?.id?.toLowerCase() === id.toLowerCase());
  if (matches.length !== 1 || matches[0].version !== version) {
    throw new Error(`Expected exactly one installed ${id}@${version}; found ${JSON.stringify(matches.map((entry) => ({
      id: entry.identifier?.id, version: entry.version,
    })))}`);
  }
  const entry = matches[0];
  const relative = entry.relativeLocation;
  let directory;
  if (typeof relative === 'string' && relative && !path.isAbsolute(relative)) {
    directory = path.resolve(extensions, relative);
  } else if (entry.location?.scheme === 'file' && typeof entry.location.path === 'string') {
    const uri = new URL('file://');
    uri.pathname = entry.location.path;
    directory = fileURLToPath(uri);
  } else {
    throw new Error(`The installed ${id} has no relative or file location in ${extensions}.`);
  }
  const inside = (parent, child) => {
    const relativePath = path.relative(parent, child);
    return relativePath !== '' && relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath);
  };
  if (!inside(extensions, directory) || inside(repository, directory)) {
    throw new Error(`The installed ${id} must be inside ${extensions}, not the checkout: ${directory}`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  if (`${manifest.publisher}.${manifest.name}`.toLowerCase() !== id.toLowerCase() || manifest.version !== version) {
    throw new Error(`The installed ${id} manifest does not match ${version}: ${directory}`);
  }
  if (manifest.main !== './dist/extension.js' || !fs.existsSync(path.join(directory, 'dist', 'extension.js'))
    || !fs.existsSync(path.join(directory, 'media', 'index.html'))) {
    throw new Error(`The installed ${id} is missing its packaged host or webview: ${directory}`);
  }
  return directory;
}

function column(source, id) {
  const headings = [...source.matchAll(/^## (.+) <!-- ledgerboard-column:([a-z-]+) -->$/gm)];
  const index = headings.findIndex((heading) => heading[2] === id);
  if (index === -1) {throw new Error(`BOARD.md is missing column ${id}`);}
  const start = headings[index].index + headings[index][0].length;
  const end = headings[index + 1]?.index ?? source.length;
  return source.slice(start, end);
}

function externalTicket(source, title) {
  const inbox = column(source, 'inbox');
  if (!inbox.includes('<!-- empty -->')) {
    throw new Error('The external fixture must replace the empty Inbox anchor.');
  }
  return source.replace(inbox, inbox.replace('<!-- empty -->', card({
    id: 'AO-002', title, area: 'meta',
  })));
}

module.exports = { column, externalTicket, installedIdentity };
