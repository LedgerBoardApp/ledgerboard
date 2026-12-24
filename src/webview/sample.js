(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./board-model"), () => require("./sample-data.json"));
  else root.LedgerBoardSample = factory(root.LedgerBoardModel, () => {
    const element = document.getElementById("ledgerboardSampleData");
    if (!element) throw new Error("The interactive sample data is unavailable.");
    return JSON.parse(element.textContent);
  });
})(typeof window !== "undefined" ? window : globalThis, function (model, load) {
  "use strict";

  const ticketId = "AO-007";
  const diagramId = "launch-flow";
  const ticketTitle = "Map launch flow";
  const diagramTitle = "Launch";
  const linkedTitle = "Launch flow";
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

  function diagram(diagramModel) {
    const document = diagramModel.createDiagram({ id: diagramId, title: diagramTitle });
    document.tickets = [ticketId];
    const page = Object.values(document.pages)[0];
    page.objects = structuredClone(data().diagram);
    page.order = Object.keys(page.objects);
    return diagramModel.applyTransaction(document, []).document;
  }

  return { create, diagram, color, avatar, labelFill, ticketId, ticketTitle, diagramId, diagramTitle, linkedTitle };
});
