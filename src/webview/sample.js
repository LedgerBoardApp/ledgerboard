(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./board-model"), () => require("./sample-data.json"), () => require("./diagram-examples.mjs"));
  else root.LedgerBoardSample = factory(root.LedgerBoardModel, () => {
    const element = document.getElementById("ledgerboardSampleData");
    if (!element) throw new Error("The interactive sample data is unavailable.");
    return JSON.parse(element.textContent);
  }, () => root.LedgerBoardDiagram);
})(typeof window !== "undefined" ? window : globalThis, function (model, load, examples) {
  "use strict";

  const ticketId = "AO-007";
  const diagramId = "launch-flow";
  const ticketTitle = "Map launch flow";
  const diagramTitle = "Launch flow";
  const linkedTitle = "Launch flow";
  const definitions = [
    { id: diagramId, title: diagramTitle, tickets: [ticketId] },
    { id: "hosting-on-azure", title: "Hosting on Azure", tickets: ["AO-004"] },
    { id: "signup-flow", title: "Sign-up flow", tickets: [] },
    { id: "signup-reporting", title: "Sign-up reporting", tickets: ["AO-008"] },
    { id: "newsletter-on-aws", title: "Newsletter on AWS", tickets: [] },
    { id: "company-network", title: "Company network", tickets: [] },
    { id: "site-map", title: "Site map", tickets: [] },
  ];
  const documents = new Map();
  const revisions = new Map();
  let newCount = 0;
  const palette = {
    product: "amber", "sam-lee": "warm", design: "pink", "alex-morgan": "purple",
    engineering: "blue", "mia-reyes": "blue", content: "green", "jo-chen": "green", research: "teal",
  };
  const faces = { "alex-morgan": "lilac", "sam-lee": "coral", "jo-chen": "mint", "mia-reyes": "sky" };
  let fixture;

  function data() {
    if (!fixture) fixture = load();
    return fixture;
  }

  function color(value, id) {
    const tone = palette[id];
    const original = [...data().entities, ...data().people].find((entry) => entry.id === id);
    return tone && original?.color === value ? `var(--sample-${tone}, ${value})` : value;
  }

  function avatar(value, id) {
    const tone = faces[id];
    const original = data().people.find((entry) => entry.id === id);
    return tone && original?.color === value ? `var(--sample-face-${tone}, ${value})` : null;
  }

  function labelFill(value, id) {
    const tone = palette[id];
    const original = data().entities.find((entry) => entry.id === id);
    return tone && original?.color === value ? `var(--sample-fill-${tone}, ${value})` : null;
  }

  function create() {
    const bundle = model.createDraftBundle();
    const config = model.parseConfig(bundle.configSource);
    const fixture = data();
    config.workspace.boardTitle = fixture.title;
    config.entities = structuredClone(fixture.entities);
    config.people = structuredClone(fixture.people);
    const board = model.parseBoard(bundle.boardSource);
    for (const column of board.columns) {
      column.cards = (fixture.entries[column.id] || []).map(([id, title, area, priority, assignee, description]) => ({
        id, title, area, priority, columnId: column.id, checked: column.id === "done",
        detailValues: { assignee: assignee || "", description: description || "" }, rawDetailLines: [],
      }));
    }
    const boardSource = model.serializeBoard(board);
    const configSource = model.serializeConfig(bundle.configSource, config);
    return {
      board: model.parseBoard(boardSource), config: model.parseConfig(configSource), historyEvents: model.parseHistory(bundle.historySource).events,
      boardSource, configSource, historySource: bundle.historySource,
    };
  }

  function diagram(diagramModel, id = diagramId) {
    if (documents.has(id)) return structuredClone(documents.get(id));
    const definition = definitions.find((entry) => entry.id === id);
    const api = diagramModel?.exampleObjects ? diagramModel : examples();
    const example = api?.exampleObjects?.(id);
    if (!definition && !example) throw new Error(`Unknown sample diagram: ${id}`);
    const document = { version: 2, id, title: definition?.title ?? example?.name, tickets: [...(definition?.tickets ?? [])],
      pages: { p1: { name: "Page 1", objects: {}, order: [] } }, pageOrder: ["p1"] };
    const page = Object.values(document.pages)[0];
    page.objects = structuredClone(example?.objects ?? {});
    page.order = example?.order ?? Object.keys(page.objects);
    return diagramModel.applyTransaction(document, []).document;
  }

  function remember(document) {
    if (!document?.id || JSON.stringify(documents.get(document.id)) === JSON.stringify(document)) return false;
    documents.set(document.id, structuredClone(document));
    revisions.set(document.id, (revisions.get(document.id) ?? 0) + 1);
    return true;
  }

  function setTickets(id, tickets) {
    const document = documents.get(id);
    if (document) remember({ ...structuredClone(document), tickets: [...tickets] });
    else {
      const definition = definitions.find((entry) => entry.id === id);
      if (definition && JSON.stringify(definition.tickets) !== JSON.stringify(tickets)) {
        definition.tickets = [...tickets];
        revisions.set(id, (revisions.get(id) ?? 0) + 1);
      }
    }
  }

  function diagrams() {
    return definitions.map((entry) => ({ ...entry, name: `${entry.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").slice(0, 120)}.ledgerdraw`, modified: revisions.get(entry.id) ?? 0,
      tickets: [...(documents.get(entry.id)?.tickets ?? entry.tickets)] }));
  }

  function newDiagram(title, ticket, options = {}) {
    const id = `sample-new-${++newCount}`;
    const entry = { id, title, tickets: ticket ? [ticket] : [] };
    definitions.push(entry);
    const D = typeof window !== "undefined" ? window.LedgerBoardDiagram : null;
    const page = options.template ? D?.diagramTemplatePage?.(options.template, { version: 2 }) : null;
    const document = options.document ? structuredClone(options.document) : { version: 2, id, title, tickets: [...entry.tickets],
      pages: { p1: { name: "Page 1", objects: {}, order: [] } }, pageOrder: ["p1"] };
    if (page) document.pages.p1 = page;
    documents.set(id, { ...document, id, title, tickets: [...entry.tickets] });
    return entry;
  }

  function source(id) {
    const D = typeof window !== "undefined" ? window.LedgerBoardDiagram : null;
    if (!D?.writeDiagram) return null;
    const editor = window.LedgerBoardStudio?.editor;
    const current = editor?.store.getState();
    if (current?.file?.sample && current.document?.id === id) return D.writeDiagram(current.document);
    return D.writeDiagram(diagram(D, id));
  }

  return { create, diagram, diagrams, newDiagram, remember, setTickets, source, color, avatar, labelFill, ticketId, ticketTitle, diagramId, diagramTitle, linkedTitle };
});
