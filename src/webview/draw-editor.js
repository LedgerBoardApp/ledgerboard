(function initDrawEditor(root, factory) {
  const api = factory(root.LedgerBoardDrawEditorModel, root.LedgerBoardDrawComparison);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LedgerBoardDrawEditor = api;
})(globalThis, function createDrawEditor(model, comparison) {
  "use strict";

  function createEditor(container, { onChange = () => {} } = {}) {
    const doc = container.ownerDocument;
    const session = model.createSession();
    let baseSource = "";
    let draft = false;
    let selected = null;
    let restore = null;
    let confirmation = false;

    function element(tag, text, parent, attributes = {}) {
      const item = doc.createElement(tag);
      if (text !== null) { item.textContent = text; }
      for (const [key, value] of Object.entries(attributes)) {
        item.setAttribute(key, value);
      }
      if (parent) { parent.append(item); }
      return item;
    }
    function button(text, parent, action, attributes = {}) {
      const item = element("button", text, parent, { type: "button", ...attributes });
      item.addEventListener("click", action);
      return item;
    }
    container.replaceChildren();
    const root = element("section", null, container, { class: "draw-editor", "aria-label": "Draw flowchart editor" });
    const heading = element("h2", "Draw flowchart", root, { tabindex: "-1" });
    const status = element("p", "", root, { role: "status", "aria-live": "polite", "aria-atomic": "true" });
    const toolbar = element("div", null, root, { class: "draw-toolbar", "aria-label": "Flow actions" });
    const addNode = button("Add node", toolbar, () => openForm({ kind: "new-node" }, addNode));
    const addEdge = button("Add connection", toolbar, () => openForm({ kind: "new-edge" }, addEdge));
    const diagram = element("div", null, root, { class: "draw-diagram", role: "region", "aria-label": "Visual flowchart", tabindex: "0" });
    const outline = element("div", null, root, { role: "region", "aria-label": "Flow outline" });
    const formArea = element("div", null, root, { class: "draw-form" });
    const sourceDetails = element("details", null, root);
    element("summary", "Resulting Markdown", sourceDetails);
    const source = element("pre", "", sourceDetails, { tabindex: "0", "aria-label": "Resulting Markdown source" });
    const review = element("div", null, root);

    function notify() {
      onChange({ source: session.getSource(), dirty: session.dirty || draft, hasDraft: draft || confirmation });
    }
    function announce(message) { status.textContent = message; }
    function graph() { return session.getState().graph; }
    function edgeName(edge) { return `${edge.from} --> ${edge.to}${edge.label ? `: ${edge.label}` : ""}`; }

    function openForm(selection, trigger) {
      if (draft || confirmation) {
        announce("Apply or cancel the current draft before selecting another item.");
        return;
      }
      selected = selection;
      restore = trigger;
      root.querySelectorAll("[data-key]").forEach((item) => item.setAttribute("aria-pressed", String(item.dataset.key === selectionKey(selection))));
      renderForm();
    }

    function focusSelection(selection) {
      const candidates = [...outline.querySelectorAll("button")];
      const target = candidates.find((item) => item.dataset.key === selectionKey(selection));
      (target || (selection?.kind === "edge" ? addEdge : addNode)).focus();
    }
    function selectionKey(selection) {
      if (!selection) { return ""; }
      return selection.kind === "node" ? `node:${selection.id}` : `edge:${selection.from}:${selection.to}`;
    }
    function closeForm(message, selection = selected, applied = false) {
      formArea.replaceChildren();
      selected = null;
      draft = false;
      confirmation = false;
      root.querySelectorAll("[data-key]").forEach((item) => item.setAttribute("aria-pressed", "false"));
      if (!applied && restore?.isConnected) { restore.focus(); } else { focusSelection(selection); }
      announce(message);
      notify();
    }
    function apply(operation, selection) {
      try {
        session.edit(operation);
      } catch (error) {
        draft = true;
        announce(error.message);
        const alert = formArea.querySelector('[role="alert"]');
        alert.textContent = error.message;
        notify();
        return;
      }
      renderGraph();
      closeForm("Flow updated. Inspect the change summary and resulting Markdown.", selection, true);
    }

    function field(form, name, text, value, options) {
      const label = element("label", text, form);
      const input = element(options ? "select" : "input", null, label, { name, "aria-label": text });
      if (options) {
        for (const node of options) {
          element("option", `${node.id}: ${node.label}`, input, { value: node.id });
        }
      }
      input.value = value;
      input.addEventListener("input", () => { draft = true; notify(); });
      return input;
    }

    function renderForm() {
      formArea.replaceChildren();
      confirmation = false;
      const current = graph();
      const isNode = selected.kind === "node" || selected.kind === "new-node";
      const isNew = selected.kind.startsWith("new-");
      const node = current.nodes.find((item) => item.id === selected.id);
      const edge = current.edges.find((item) => item.from === selected.from && item.to === selected.to);
      const title = isNew ? (isNode ? "New node" : "New connection") : (isNode ? `Edit node ${node.id}` : `Edit connection ${edgeName(edge)}`);
      element("h3", title, formArea);
      const form = element("form", null, formArea, { "aria-label": title });
      element("p", "", form, { role: "alert", "aria-atomic": "true" });
      let id;
      let from;
      let to;
      if (isNode) {
        if (isNew) {
          id = field(form, "id", "Node ID", "");
        } else {
          element("p", `Stable ID: ${node.id}`, form);
        }
      } else {
        from = field(form, "from", "From node", edge?.from || current.nodes[0]?.id || "", current.nodes);
        to = field(form, "to", "To node", edge?.to || current.nodes[1]?.id || current.nodes[0]?.id || "", current.nodes);
      }
      const label = field(form, "label", isNode ? "Node label" : "Connection label (optional)", (isNode ? node?.label : edge?.label) || "");
      const submit = button(isNew ? "Create" : "Apply", form, () => {});
      submit.type = "submit";
      button("Cancel", form, () => closeForm("Draft cancelled. Flow unchanged."));
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isNode) {
          const nodeId = isNew ? id.value : node.id;
          apply({ type: isNew ? "add-node" : "rename-node", id: nodeId, label: label.value }, { kind: "node", id: nodeId });
        } else {
          apply({
            type: isNew ? "add-edge" : "edit-edge",
            from: isNew ? from.value : edge.from,
            to: isNew ? to.value : edge.to,
            newFrom: from.value,
            newTo: to.value,
            label: label.value,
          }, { kind: "edge", from: from.value, to: to.value });
        }
      });
      if (!isNew) {
        button(isNode ? "Remove node" : "Remove connection", form, () => confirmRemoval(isNode ? node : edge, isNode));
      }
      (id || from || label).focus();
    }

    function confirmRemoval(item, isNode) {
      if (draft) {
        announce("Apply or cancel the current draft before removing this item.");
        return;
      }
      confirmation = true;
      notify();
      formArea.replaceChildren();
      const prompt = element("section", null, formArea, { role: "region", "aria-label": "Confirm removal" });
      element("h3", isNode ? `Remove node ${item.id}?` : `Remove connection ${edgeName(item)}?`, prompt);
      const affected = isNode ? model.nodeEdges(graph(), item.id) : [item];
      element("p", `${affected.length} connection(s) will be removed:`, prompt);
      const list = element("ul", null, prompt);
      affected.forEach((edge) => element("li", edgeName(edge), list));
      element("p", "", prompt, { role: "alert" });
      button("Confirm removal", prompt, () => apply(
        isNode ? { type: "remove-node", id: item.id } : { type: "remove-edge", from: item.from, to: item.to },
        selected,
      ));
      const cancel = button("Cancel removal", prompt, () => { confirmation = false; renderForm(); notify(); });
      cancel.focus();
    }

    function svgElement(tag, parent, attributes, text = null) {
      const item = doc.createElementNS("http://www.w3.org/2000/svg", tag);
      Object.entries(attributes).forEach(([key, value]) => item.setAttribute(key, value));
      if (text !== null) { item.textContent = text; }
      parent.append(item);
      return item;
    }

    function renderDiagram(current) {
      diagram.replaceChildren();
      const vertical = !["LR", "RL"].includes(current.direction);
      const reverse = ["RL", "BT"].includes(current.direction);
      const lanes = current.edges.length * 32 + 70;
      const length = Math.max(1, current.nodes.length) * 240;
      const width = vertical ? lanes + 230 : length;
      const height = vertical ? length : lanes + 100;
      const surface = element("div", null, diagram, { class: "draw-surface" });
      surface.style.width = `${width}px`;
      surface.style.height = `${height}px`;
      const svg = svgElement("svg", surface, { width, height, role: "group", "aria-label": "Directed connections" });
      const positions = new Map(current.nodes.map((node, index) => {
        const position = (reverse ? current.nodes.length - index - 1 : index) * 240 + 120;
        return [node.id, vertical ? { x: lanes + 100, y: position } : { x: position, y: lanes + 40 }];
      }));
      current.edges.forEach((edge, index) => {
        const a = positions.get(edge.from);
        const b = positions.get(edge.to);
        const lane = 30 + index * 32;
        const start = vertical ? [a.x - 90, a.y] : [a.x, a.y - 30];
        const end = vertical ? [b.x - 90, b.y] : [b.x, b.y - 30];
        if (edge.from === edge.to) {
          start[vertical ? 1 : 0] -= 24;
          end[vertical ? 1 : 0] += 24;
        }
        const bend = vertical ? [lane, start[1], lane, end[1]] : [start[0], lane, end[0], lane];
        const group = svgElement("g", svg, { role: "button", tabindex: "0", "aria-label": `Edit connection ${edgeName(edge)}`, class: "draw-connector" });
        group.dataset.key = `edge:${edge.from}:${edge.to}`;
        const select = () => openForm({ kind: "edge", from: edge.from, to: edge.to }, group);
        group.addEventListener("click", select);
        group.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(); }
        });
        svgElement("path", group, { d: `M ${start} C ${bend[0]},${bend[1]} ${bend[2]},${bend[3]} ${end}`, fill: "none" });
        const arrow = vertical
          ? `${end[0]},${end[1]} ${end[0] - 10},${end[1] - 6} ${end[0] - 10},${end[1] + 6}`
          : `${end[0]},${end[1]} ${end[0] - 6},${end[1] - 10} ${end[0] + 6},${end[1] - 10}`;
        svgElement("polygon", group, { points: arrow });
        const labelX = (start[0] + 3 * bend[0] + 3 * bend[2] + end[0]) / 8;
        const labelY = (start[1] + 3 * bend[1] + 3 * bend[3] + end[1]) / 8 - 8;
        svgElement("text", group, { x: labelX, y: labelY, "text-anchor": "middle" }, edgeName(edge));
      });
      current.nodes.forEach((node) => {
        const point = positions.get(node.id);
        const item = button(node.label, surface, () => openForm({ kind: "node", id: node.id }, item), {
          class: "draw-node", "aria-label": `Edit node ${node.id}: ${node.label}`,
        });
        item.style.left = `${point.x - 90}px`;
        item.style.top = `${point.y - 30}px`;
        item.dataset.key = `node:${node.id}`;
      });
    }

    function renderGraph() {
      const state = session.getState();
      source.textContent = session.getSource();
      outline.replaceChildren();
      addNode.disabled = addEdge.disabled = state.status !== "supported";
      if (!state.graph) {
        diagram.replaceChildren();
        review.replaceChildren();
        announce(`${state.status} note: read-only. ${state.diagnostics.map((item) => item.message).join(" ")} Source is intact in Resulting Markdown.`);
        sourceDetails.open = true;
        return;
      }
      element("h3", `Flow outline: ${state.graph.direction} direction`, outline);
      element("p", "Connections point from the first named node to the second. Select a node or connection here or in the diagram to edit it.", outline);
      const nodes = element("ul", null, outline, { "aria-label": "Nodes" });
      state.graph.nodes.forEach((node) => {
        const li = element("li", null, nodes);
        const item = button(`${node.id}: ${node.label}`, li, () => openForm({ kind: "node", id: node.id }, item));
        item.dataset.key = `node:${node.id}`;
      });
      const edges = element("ul", null, outline, { "aria-label": "Connections" });
      state.graph.edges.forEach((edge) => {
        const li = element("li", null, edges);
        const item = button(edgeName(edge), li, () => openForm({ kind: "edge", from: edge.from, to: edge.to }, item));
        item.dataset.key = `edge:${edge.from}:${edge.to}`;
      });
      renderDiagram(state.graph);
      const reference = { kind: "unknown", path: "editor-snapshot.md", reason: "Loaded editor snapshot only; the disk revision has not been observed." };
      comparison.renderComparison(review, comparison.compareNotes({
        baseSource, proposedSource: session.getSource(), expectedBase: reference, observedBase: reference, loadedSnapshot: true,
      }));
    }

    root.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && selected) {
        event.preventDefault();
        if (confirmation) { confirmation = false; renderForm(); notify(); } else { closeForm("Draft cancelled. Flow unchanged."); }
      }
    });

    return {
      load(text, { discard = false } = {}) {
        if ((draft || confirmation) && !discard) {
          throw new Error("Apply or cancel the pending Draw draft before loading another note.");
        }
        session.load(text, { discard });
        baseSource = text;
        draft = confirmation = false;
        selected = null;
        formArea.replaceChildren();
        renderGraph();
        if (session.getState().status === "supported") { announce("Flow ready. Select a node or connection, or add one."); }
        heading.textContent = "Draw flowchart";
        notify();
      },
      getSource() { return session.getSource(); },
      get dirty() { return session.dirty || draft; },
      get hasDraft() { return draft || confirmation; },
      getDraftState() {
        return { selection: selected && { ...selected }, confirmation, fields: Object.fromEntries(
          [...formArea.querySelectorAll("input,select")].map((input) => [input.name, input.value]),
        ) };
      },
      markSaved() {
        if (draft || confirmation) { throw new Error("Apply or cancel the draft before marking Draw saved."); }
        session.markSaved();
        baseSource = session.getSource();
        renderGraph();
        notify();
      },
      focus() { heading.focus(); },
      destroy() { container.replaceChildren(); },
    };
  }
  return { createEditor };
});
