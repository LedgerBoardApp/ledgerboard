'use strict';

const path = require('node:path');

const source = (name) => path.resolve(__dirname, '..', 'src', 'webview', name);
const model = require(source('board-model.js'));
const sample = require(source('sample.js'));
const demo = require(source('landing-demo.js'));

function diagramModel() {
  return Object.assign({}, ...['diagram-document.mjs', 'diagram-codec.mjs', 'diagram-transaction.mjs', 'diagram-layers.mjs',
    'diagram-packs.mjs', 'diagram-pack-basic.mjs', 'diagram-catalog.mjs', 'diagram-geometry.mjs', 'diagram-examples.mjs',
    'diagram-containers.mjs', 'diagram-routing.mjs', 'diagram-render.mjs'].map((name) => require(source(name))));
}

function buildLandingDemo() {
  const D = diagramModel();
  const links = require(source('diagram-links.js')).forDiagram(D);
  const pictures = new Map();
  const definitions = new Map();
  const early = new Set([...demo.initialLinks().values()].flat().concat(demo.tray));
  function art(id) {
    if (!pictures.has(id)) {
      const value = demo.file(sample, id);
      const document = sample.diagram(D, id);
      const source = D.writeDiagram(document);
      const theme = { boundaryFill: 'var(--card)', stroke: 'var(--wire)', text: 'var(--ink)' };
      const light = links.describeThumbnail(source, false, theme);
      const dark = links.describeThumbnail(source, true, theme);
      if (light.kind !== 'drawing' || dark.kind !== 'drawing') throw new Error(`The landing picture ${id} could not be rendered.`);
      const symbol = (suffix, description) => {
        const key = `landing-art-${id}${suffix}`;
        definitions.set(key, { id, record: { tag: 'symbol', attrs: { id: key, viewBox: description.viewBox }, children: description.records } });
        return key;
      };
      const use = (key, className) => {
        const [x, y, width, height] = light.viewBox.split(' ');
        return { tag: 'use', attrs: { href: `#${key}`, x, y, width, height, ...(className ? { class: className } : {}) } };
      };
      const records = JSON.stringify(light.records) === JSON.stringify(dark.records)
        ? [use(symbol('', light))]
        : [use(symbol('-light', light), 'landing-art-light'), use(symbol('-dark', dark), 'landing-art-dark')];
      const svg = demo.svg({ ...light, records }, value.title);
      svg.attrs['data-landing-art'] = id;
      pictures.set(id, svg);
    }
    return pictures.get(id);
  }
  function symbols(earlyGroup) {
    const records = [...definitions.values()].filter((entry) => early.has(entry.id) === earlyGroup).map((entry) => entry.record);
    return records.length ? `<svg class="start-symbols" aria-hidden="true" xmlns="http://www.w3.org/2000/svg"><defs>${records.map(demo.serialize).join('')}</defs></svg>` : '';
  }
  const hero = demo.board(model, sample, 'hero');
  const files = demo.board(model, sample, 'files');
  const options = { interactive: false };
  const cloud = demo.cloud(D, sample, links, 'azure');
  if (!cloud) throw new Error('The landing cloud picture could not be rendered.');
  function board(key, state) {
    const records = demo.boardRecords(key, state, sample, key === 'hero' ? demo.initialLinks() : new Map(), options);
    for (const column of records) {
      for (const card of column.children[1].children) {
        const shell = card.tag === 'article' && card.attrs.class === 'kanban-card-shell' ? card : null;
        const picture = shell?.children.find((child) => child.attrs?.class?.includes('card-demo-picture'));
        if (picture) {
          picture.attrs['data-thumb'] = 'drawing';
          picture.children.push(art(picture.attrs['data-diagram-file']));
        }
      }
    }
    return records.map(demo.serialize).join('');
  }
  const heroBoard = board('hero', hero);
  const filesBoard = board('files', files);
  const tray = demo.trayRecords(sample, { ...options, art }).map(demo.serialize).join('');
  const templates = demo.templateRecords(sample, { ...options, art }).map(demo.serialize).join('');
  const figures = demo.figureRecords(sample, { art }).map(demo.serialize).join('');
  return {
    ART_EARLY: symbols(true),
    BOARD: heroBoard,
    FILES_BOARD: filesBoard,
    TRAY: tray,
    TEMPLATES: templates,
    FIGURES: figures,
    ART_LATE: symbols(false),
    FILE: demo.fileRecords(model, files.board).map(demo.serialize).join(''),
    CLOUD: demo.serialize({ tag: 'svg', attrs: { viewBox: cloud.viewBox, preserveAspectRatio: 'xMidYMid meet', role: 'img', 'aria-label': 'Hosting on Azure' }, children: cloud.records }),
  };
}

module.exports = { buildLandingDemo };
