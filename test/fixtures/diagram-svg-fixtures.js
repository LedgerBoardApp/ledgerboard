const fs = require('node:fs');
const path = require('node:path');

const directory = path.join(__dirname, 'diagram-svg');

function svgFixture(name) {
  const file = path.join(directory, `${name}.svg`);
  if (!fs.existsSync(file)) throw new Error(`Missing synthetic SVG fixture: ${name}`);
  return fs.readFileSync(file, 'utf8');
}

function svgDocument(body, attributes = 'viewBox="0 0 24 24"') {
  return `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;
}

function svgPath(d = 'M0 0L24 24', attributes = '') {
  return svgDocument(`<path d="${d}" ${attributes}/>`);
}

module.exports = { svgDocument, svgFixture, svgPath };
