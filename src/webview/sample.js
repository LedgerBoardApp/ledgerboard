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
  const diagramTitle = "Launch flow";
  const linkedTitle = "Launch flow";
  const definitions = [
    { id: diagramId, title: diagramTitle, tickets: [ticketId] },
    { id: "hosting-on-azure", title: "Hosting on Azure", tickets: ["AO-004"] },
    { id: "signup-reporting", title: "Sign-up reporting", tickets: ["AO-008"] },
    { id: "signup-flow", title: "Sign-up flow", tickets: [] },
    { id: "newsletter-on-aws", title: "Newsletter on AWS", tickets: [] },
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

  function service(id, shape, x, y, text) {
    return [id, { kind: "shape", shape: `services.${shape}`, box: [x, y, 64, 88], text,
      style: { fontSize: 13, fontWeight: "bold" } }];
  }

  function node(id, x, y, w, h, text, kind = "rect", fill = "#ffffff") {
    return [id, { kind, box: [x, y, w, h], text,
      style: { fill, stroke: "#2c2941", strokeWidth: 2, textColor: "#272437", fontSize: 15, fontWeight: "bold" } }];
  }

  function edge(id, from, to, { label, a = "east", b = "west" } = {}) {
    return [id, { kind: "arrow", from: [from, a], to: [to, b], ...(label ? { text: label } : {}),
      style: { strokeWidth: 2, arrowEnd: "arrow", routing: "elbow" } }];
  }

  function frame(id, shape, x, y, width, height, text, members) {
    return [
      [id, { kind: "shape", shape, box: [x, y, width, height], text,
        style: { fill: "none", strokeWidth: 2, fontSize: 14, fontWeight: "bold" } }],
      [`${id}-group`, { kind: "group", members: [id, ...members],
        extensions: { "app.ledgerboard.container": { frame: id, pad: 18 } } }],
    ];
  }

  function drawing(id) {
    if (id === diagramId) return data().diagram;
    if (id === "hosting-on-azure") {
      return Object.fromEntries([
        ...frame("boundary", "azure-groups.resource-group", 160, 20, 530, 270, "Website production", ["edge", "api", "app", "db", "storage"]),
        service("people", "people", 30, 115, "Visitors"), service("edge", "internet", 190, 115, "Edge"),
        service("api", "gateway", 320, 115, "API"), service("app", "container", 450, 50, "Web app"),
        service("db", "database", 580, 115, "Database"), service("storage", "storage", 450, 180, "Files"),
        edge("people-edge", "people", "edge"), edge("edge-api", "edge", "api"),
        edge("api-app", "api", "app"), edge("api-storage", "api", "storage"),
        edge("app-db", "app", "db"), edge("storage-db", "storage", "db"),
      ]);
    }
    if (id === "signup-reporting") {
      return Object.fromEntries([
        service("site", "web-page", 25, 90, "Website"), service("events", "events", 160, 90, "Sign-ups"),
        service("worker", "function", 295, 90, "Clean up"), service("warehouse", "database", 430, 90, "Warehouse"),
        service("report", "monitor", 565, 35, "Dashboard"), service("model", "ai", 565, 145, "Forecast"),
        edge("site-events", "site", "events"), edge("events-worker", "events", "worker"),
        edge("worker-warehouse", "worker", "warehouse"), edge("warehouse-report", "warehouse", "report"),
        edge("warehouse-model", "warehouse", "model"),
      ]);
    }
    if (id === "newsletter-on-aws") {
      return Object.fromEntries([
        ...frame("boundary", "aws-groups.aws-cloud", 150, 15, 530, 245, "AWS Cloud", ["api", "worker", "queue", "mail", "db"]),
        service("people", "people", 25, 95, "Readers"), service("api", "gateway", 180, 95, "Sign-ups"),
        service("worker", "function", 320, 95, "Check address"), service("queue", "queue", 460, 35, "Queue"),
        service("mail", "email", 600, 95, "Newsletter"), service("db", "database", 460, 160, "Subscribers"),
        edge("people-api", "people", "api"), edge("api-worker", "api", "worker"),
        edge("worker-queue", "worker", "queue"), edge("worker-db", "worker", "db"), edge("queue-mail", "queue", "mail"),
      ]);
    }
    if (id === "signup-flow") {
      return Object.fromEntries([
        node("form", 30, 80, 110, 52, "Open form", "roundedRect"), node("email", 190, 80, 115, 52, "Enter email"),
        node("ok", 360, 55, 130, 100, "Email OK?", "diamond", "#ffe298"), node("hello", 550, 80, 125, 52, "Send welcome", "rect", "#b6efd9"),
        node("fix", 365, 200, 120, 48, "Show the error", "rect", "#ffd3c1"),
        edge("form-email", "form", "email"), edge("email-ok", "email", "ok"), edge("ok-hello", "ok", "hello", { label: "Yes" }),
        edge("ok-fix", "ok", "fix", { label: "No", a: "south", b: "north" }),
        edge("fix-email", "fix", "email", { a: "west", b: "south" }),
      ]);
    }
    if (id === "site-map") {
      return Object.fromEntries([
        node("home", 275, 20, 120, 46, "Home", "rect", "#ffe298"),
        node("features", 35, 130, 120, 46, "Features"), node("pricing", 195, 130, 120, 46, "Pricing"),
        node("help", 355, 130, 120, 46, "Help"), node("blog", 515, 130, 120, 46, "Blog"),
        node("plans", 195, 230, 120, 46, "Compare plans", "rect", "#ddd5ff"), node("contact", 355, 230, 120, 46, "Contact us", "rect", "#ddd5ff"),
        edge("home-features", "home", "features", { a: "south", b: "north" }), edge("home-pricing", "home", "pricing", { a: "south", b: "north" }),
        edge("home-help", "home", "help", { a: "south", b: "north" }), edge("home-blog", "home", "blog", { a: "south", b: "north" }),
        edge("pricing-plans", "pricing", "plans", { a: "south", b: "north" }), edge("help-contact", "help", "contact", { a: "south", b: "north" }),
      ]);
    }
    return {};
  }

  function diagram(diagramModel, id = diagramId) {
    if (documents.has(id)) return structuredClone(documents.get(id));
    const definition = definitions.find((entry) => entry.id === id);
    if (!definition) throw new Error(`Unknown sample diagram: ${id}`);
    const document = { version: 2, id, title: definition.title, tickets: [...definition.tickets],
      pages: { p1: { name: "Page 1", objects: {}, order: [] } }, pageOrder: ["p1"] };
    const page = Object.values(document.pages)[0];
    page.objects = structuredClone(drawing(id));
    page.order = Object.keys(page.objects);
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

  function newDiagram(title, ticket) {
    const id = `sample-new-${++newCount}`;
    const entry = { id, title, tickets: ticket ? [ticket] : [] };
    definitions.push(entry);
    documents.set(id, { version: 2, id, title, tickets: [...entry.tickets],
      pages: { p1: { name: "Page 1", objects: {}, order: [] } }, pageOrder: ["p1"] });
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
