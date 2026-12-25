(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.LedgerBoardLandingDemo = factory();
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const columns = { hero: [["next", "Next"], ["doing", "Doing"], ["blocked", "Review / Blocked"]], files: [["doing", "Doing"], ["done", "Done"]] };
  const starters = [["site-map", "Site map"], ["company-network", "Hub and spoke network"], ["aks-baseline", "AKS baseline"],
    ["three-tier", "Three-tier web app"], ["newsletter-on-aws", "Event-driven app"], ["signup-reporting", "Data pipeline"]];
  const figures = ["launch-flow", "hosting-on-azure", "signup-reporting", "signup-flow", "newsletter-on-aws", "company-network"];
  const tray = ["signup-flow", "site-map", "newsletter-on-aws"];
  const cloudNames = { azure: "Hosting on Azure", aws: "Hosting on AWS", gcp: "Hosting on Google Cloud", flow: "Sign-up flow" };

  function record(tag, attrs = {}, children = []) { return { tag, attrs, children }; }
  function text(value) { return String(value ?? ""); }
  function icon(symbol, className = "board-icon") {
    return record("svg", { class: className, "aria-hidden": "true" }, [record("use", { href: `#${symbol}` })]);
  }
  function file(sample, id) {
    const found = sample.diagrams().find((entry) => entry.id === id);
    if (found) return { ...found, fileId: found.id };
    return { id, fileId: id, title: starters.find(([key]) => key === id)?.[1] || cloudNames[id.replace("hosting-on-", "")] || id, tickets: [] };
  }
  function initialLinks() { return new Map([["AO-007", ["launch-flow"]], ["AO-004", ["hosting-on-azure"]]]); }
  function board(model, sample, key) {
    const fixture = sample.create();
    const data = structuredClone(fixture.board);
    if (key === "hero") {
      const moved = model.findCard(data, "AO-011").card;
      const next = data.columns.find((column) => column.id === "next");
      data.columns.find((column) => column.id === "inbox").cards = data.columns.find((column) => column.id === "inbox").cards.filter((item) => item.id !== "AO-011");
      moved.columnId = "next";
      next.cards.push(moved);
    }
    for (const column of data.columns) {
      if (!columns[key].some(([id]) => id === column.id)) column.cards = [];
      else if (key === "files") {
        column.cards = column.cards.filter((item) => ["AO-007", "AO-006", "AO-003"].includes(item.id));
        for (const item of column.cards) item.detailValues.description = "";
      } else if (key === "hero" && column.id === "next") column.cards = column.cards.filter((item) => ["AO-009", "AO-010", "AO-011"].includes(item.id));
    }
    return { board: model.reconfigureColumns(data, columns[key].map(([id, name]) => ({ id, name }))), columns: columns[key], config: fixture.config };
  }
  function initials(name) { return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join(""); }
  function tone(value) { return value?.match(/^var\(--sample-(?:face-)?([a-z]+),/)?.[1]; }
  function card(item, state, sample, links = [], { interactive = true } = {}) {
    const entity = state.config.entities.find((entry) => entry.id === item.area);
    const person = item.detailValues.assignee && state.config.people.find((entry) => entry.id === item.detailValues.assignee);
    const button = record(interactive ? "button" : "article", {
      ...(interactive ? { type: "button", draggable: "true", "aria-describedby": "landingKeyboardHint" } : {}),
      "data-demo-card-id": item.id,
      "data-tone": tone(sample.color(entity.color, entity.id)),
      class: `landing-card${item.checked || item.columnId === "done" ? " is-complete" : ""}`,
      "aria-label": [item.id, entity.name, item.title, item.detailValues.description, item.priority, person?.name || "No one yet"].filter(Boolean).join(", "),
    });
    const top = record("div", { class: "card-topline" }, [
      record("span", { class: "card-id" }, [text(item.id)]), " ",
      record("span", { class: "card-entity", title: entity.name }, [record("span", { class: "entity-swatch" }), record("span", {}, [text(entity.name)])]),
    ]);
    button.children.push(top, " ", record("h3", {}, [text(item.title)]));
    if (item.detailValues.description) button.children.push(" ", record("p", { class: "card-description" }, [text(item.detailValues.description)]));
    const footer = record("div", { class: "card-footer" });
    const priority = record("span", { class: "card-priority", "data-priority": item.priority });
    const bars = record("span", { class: "priority-bars", "aria-hidden": "true" });
    for (let index = 0; index < 4; index++) bars.children.push(record("i", { ...(index < 5 - Number(item.priority.slice(1)) ? { class: "on" } : {}) }));
    priority.children.push(bars, record("span", {}, [text(item.priority)]));
    footer.children.push(priority, " ");
    const assignee = record("span", { class: "card-assignee", ...(person ? { title: person.name } : {}) });
    if (person) {
      const avatar = record("span", { class: "person-avatar", "data-initials": initials(person.name), "aria-hidden": "true",
        "data-face": tone(sample.avatar(person.color, person.id)) });
      const name = record("span", { class: "person-name", title: person.name }, [
        record("span", { class: "person-short-name" }, [text(person.name.split(/\s+/)[0])]), " ",
        record("span", { class: "visually-hidden" }, [text(person.name)]),
      ]);
      assignee.children.push(avatar, name);
    } else assignee.children.push("No one yet");
    footer.children.push(assignee);
    button.children.push(" ", footer);
    if (!links.length) return button;
    const linked = links[0];
    const space = record("div", { class: "card-linked-space", "aria-hidden": "true" });
    button.children.splice(button.children.indexOf(button.children.find((child) => child?.tag === "h3")) + 1, 0, space);
    const shell = record("article", { class: "kanban-card-shell" }, [button]);
    const action = record("a", { class: "card-linked-action card-linked-preview",
      href: interactive ? `#sample/diagram/${linked.id}` : "#tour",
      "data-diagram-signature": `${linked.fileId}:${linked.title}:${links.length}:true:${Boolean(item.checked || item.columnId === "done")}`,
      "aria-label": interactive ? `Open linked diagram: ${linked.title}` : `See diagram examples: ${linked.title}` });
    const caption = record("span", { class: "diagram-picture-caption" }, [icon("board-diagram"), text(linked.title)]);
    if (links.length > 1) caption.children.push(record("span", {}, [text(`+${links.length - 1}`)]));
    caption.children.push(icon("board-arrow"));
    action.children.push(caption);
    shell.children.push(action, record("span", { class: "diagram-picture-art card-demo-picture", "data-diagram-file": linked.fileId }));
    return shell;
  }
  function boardRecords(key, state, sample, links = new Map(), options = {}) {
    return state.columns.map(([id, name]) => {
      const column = state.board.columns.find((entry) => entry.id === id);
      const section = record("section", { class: "landing-column", "data-column": id, "aria-label": key === "files" && id === "doing" ? "Doing, text example" : name });
      const heading = record("div", { class: "column-header" }, [icon(`board-${id === "blocked" ? "blocked" : id === "doing" ? "doing" : id === "done" ? "done" : "next"}`, "column-status"),
        record("div", { class: "column-title-block" }, [record("h2", {}, [text(name)])]), record("span", { class: "column-count" }, [text(column.cards.length)])]);
      const list = record("div", { class: "card-list" }, column.cards.map((item) => card(item, state, sample,
        (links.get(item.id) ?? []).map((link) => file(sample, link)), options)));
      section.children.push(heading, list);
      return section;
    });
  }
  function picture(value, { decorative = false, art = null } = {}) {
    const node = record("span", { class: "landing-picture", ...(decorative ? { "aria-hidden": "true" } : {}), "data-diagram-file": value.fileId, ...(art ? { "data-thumb": "drawing" } : {}) });
    if (art) node.children.push(art);
    return node;
  }
  function trayRecords(sample, { interactive = true, art } = {}) {
    return tray.map((id) => {
      const value = file(sample, id);
      const button = record(interactive ? "button" : "div", { class: "landing-tile", ...(interactive ? { type: "button", draggable: "true", "aria-label": `Link ${value.title}`, "aria-pressed": "false", "aria-describedby": "landingKeyboardHint" } : {}), "data-landing-diagram": id }, [
        record("span", { class: "landing-picture-space" }), record("strong", {}, [text(value.title)]), record("span", { class: "landing-tray-link", "data-landing-tray-link": id, hidden: "" }),
      ]);
      return record("div", { class: "landing-picture-control" }, [picture(value, { decorative: true, art: art?.(id) }), button]);
    });
  }
  function templateRecords(sample, { interactive = true, art } = {}) {
    return starters.map(([id, title]) => {
      const value = file(sample, id);
      const button = record(interactive ? "button" : "div", { class: "landing-template", "data-landing-template": id, ...(interactive ? { type: "button", "aria-label": `New ${title} diagram` } : {}) }, [
        record("span", { class: "landing-picture-space" }), record("strong", {}, [text(title)]),
      ]);
      return record("div", { class: "landing-picture-control" }, [picture(value, { decorative: true, art: art?.(id) }), button]);
    });
  }
  function figureRecords(sample, { art } = {}) {
    return figures.map((id) => {
      const value = file(sample, id);
      const caption = record("figcaption", {}, [record("b", {}, [text(value.title)])]);
      if (value.tickets.length) caption.children.push(record("span", {}, [icon("landing-chain", "start-icon landing-chain"), text(value.tickets.length === 1 ? value.tickets[0] : `${value.tickets.length} tickets`)]));
      return record("figure", { class: "landing-figure" }, [picture(value, { art: art?.(id) }), caption]);
    });
  }
  function fileRecords(model, board) {
    const written = model.serializeBoard(board);
    const source = written.slice(written.indexOf("## Doing"));
    return source.split("\n").map((line) => record("span", { ...(line.startsWith("#") ? { class: "is-h" } : {}) }, [text(line || " ")]));
  }
  function cloud(D, sample, links, key, document = sample.diagram(D, key === "flow" ? "signup-flow" : `hosting-on-${key}`), selection = []) {
    const page = document.pages[document.pageOrder[0]];
    const bounds = D.pageBounds(page);
    if (!bounds) return null;
    const padding = 24;
    const viewBox = [bounds[0] - padding, bounds[1] - padding, bounds[2] - bounds[0] + padding * 2, bounds[3] - bounds[1] + padding * 2].join(" ");
    const dark = links.prefersDark();
    const theme = { ...(dark ? D.darkTheme : D.lightTheme), background: "transparent", fill: "transparent", stroke: "var(--wire)", text: "var(--ink)" };
    const records = D.renderPage(page, { theme, interactive: true, selection, version: 2 });
    return { page, viewBox, records: links.decorateIcons(records, page, { dark }) };
  }
  function svg(description, name) {
    if (description?.kind !== "drawing") return null;
    return record("svg", { viewBox: description.viewBox, preserveAspectRatio: "xMidYMid meet", role: "img", "aria-label": `${name}: first page` }, description.records);
  }
  function attributes(value) {
    return Object.entries(value.attrs ?? {}).filter(([key, attribute]) => {
      if (key === "style") throw new Error(`Inline styles are not supported in landing records (${value.tag}).`);
      return attribute !== undefined && attribute !== null;
    });
  }
  function mount(document, value, svgNamespace = false) {
    if (typeof value === "string") return document.createTextNode(value);
    const node = svgNamespace || value.tag === "svg"
      ? document.createElementNS("http://www.w3.org/2000/svg", value.tag) : document.createElement(value.tag);
    for (const [key, attribute] of attributes(value)) node.setAttribute(key, String(attribute));
    if (value.text !== undefined) node.textContent = String(value.text);
    for (const child of value.children ?? []) node.append(mount(document, child, svgNamespace || value.tag === "svg"));
    return node;
  }
  function escape(value) { return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
  function serialize(value) {
    if (typeof value === "string") return escape(value);
    const attrs = attributes(value).map(([key, attribute]) => ` ${key}="${escape(attribute)}"`).join("");
    return `<${value.tag}${attrs}>${value.text !== undefined ? escape(value.text) : (value.children ?? []).map(serialize).join("")}</${value.tag}>`;
  }

  return { columns, starters, figures, tray, cloudNames, initialLinks, board, file, boardRecords, trayRecords, templateRecords, figureRecords, fileRecords, cloud, svg, mount, serialize };
});
