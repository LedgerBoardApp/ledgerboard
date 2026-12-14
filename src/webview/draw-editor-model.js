(function initDrawEditorModel(root, factory) {
  const reader = typeof module === "object" && module.exports ? require("./draw-note.js") : root.LedgerBoardDrawNote;
  const api = factory(reader);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LedgerBoardDrawEditorModel = api;
})(globalThis, function createDrawEditorModel(reader) {
  "use strict";

  function copyGraph(graph) {
    return {
      direction: graph.direction,
      nodes: graph.nodes.map(({ id, label }) => ({ id, label })),
      edges: graph.edges.map(({ from, to, label }) => ({ from, to, label: label ?? null })),
    };
  }

  function nodeEdges(graph, id) {
    return graph.edges.filter((edge) => edge.from === id || edge.to === id);
  }

  function applyEdit(graph, edit) {
    if (!edit || typeof edit !== "object") {
      throw new Error("A Draw edit must name an operation.");
    }
    const next = copyGraph(graph);
    const nodeIndex = next.nodes.findIndex((node) => node.id === edit.id);
    const edgeIndex = next.edges.findIndex((edge) => edge.from === edit.from && edge.to === edit.to);
    switch (edit.type) {
      case "add-node":
        next.nodes.push({ id: edit.id, label: edit.label });
        break;
      case "rename-node":
      case "remove-node":
        if (nodeIndex < 0) {
          throw new Error(`Node ${edit.id} no longer exists.`);
        }
        if (edit.type === "rename-node") {
          next.nodes[nodeIndex].label = edit.label;
        } else {
          next.nodes.splice(nodeIndex, 1);
          next.edges = next.edges.filter((edge) => edge.from !== edit.id && edge.to !== edit.id);
        }
        break;
      case "add-edge":
        next.edges.push({ from: edit.from, to: edit.to, label: edit.label === "" || edit.label == null ? null : edit.label });
        break;
      case "edit-edge":
      case "remove-edge":
        if (edgeIndex < 0) {
          throw new Error(`Connection ${edit.from} --> ${edit.to} no longer exists.`);
        }
        if (edit.type === "remove-edge") {
          next.edges.splice(edgeIndex, 1);
        } else {
          next.edges[edgeIndex] = { from: edit.newFrom, to: edit.newTo, label: edit.label === "" || edit.label == null ? null : edit.label };
        }
        break;
      default:
        throw new Error("Unknown Draw edit.");
    }
    if (next.nodes.some((node) => typeof node.id !== "string" || typeof node.label !== "string") ||
        next.edges.some((edge) => typeof edge.from !== "string" || typeof edge.to !== "string" ||
          (edge.label !== null && typeof edge.label !== "string"))) {
      throw new Error("Node IDs, endpoints and labels must be text.");
    }
    const problems = reader.validateGraph(next);
    if (problems.length) {
      throw new Error(problems.map((problem) => problem.message).join(" "));
    }
    return next;
  }

  function createSession() {
    let original = "";
    let source = "";
    let note = reader.parseNote(source);
    let graph = null;
    let loadedGraph = null;
    return {
      load(text, { discard = false } = {}) {
        if (source !== original && !discard) {
          throw new Error("Unsaved Draw edits must be saved or explicitly discarded before loading another note.");
        }
        if (typeof text !== "string") {
          throw new Error("A Draw note must be loaded as text.");
        }
        original = source = text;
        note = reader.parseNote(text);
        graph = note.status === "supported" ? copyGraph(note.flow.graph) : null;
        loadedGraph = graph && copyGraph(graph);
        return this.getState();
      },
      edit(operation) {
        if (!graph) {
          throw new Error(`This ${note.status} note is read-only.`);
        }
        const next = applyEdit(graph, operation);
        if (JSON.stringify(next) !== JSON.stringify(graph)) {
          // Returning to the loaded graph also restores non-canonical source bytes.
          const rewritten = JSON.stringify(next) === JSON.stringify(loadedGraph) ? original : reader.replaceFlow(source, next);
          const parsed = reader.parseNote(rewritten);
          if (parsed.status !== "supported") {
            throw new Error(parsed.diagnostics.map((problem) => problem.message).join(" "));
          }
          source = rewritten;
          graph = next;
        }
        return this.getState();
      },
      getSource() { return source; },
      getState() {
        return { status: note.status, diagnostics: note.diagnostics.slice(), graph: graph && copyGraph(graph), dirty: source !== original };
      },
      markSaved() {
        original = source;
        loadedGraph = graph && copyGraph(graph);
      },
      get dirty() { return source !== original; },
    };
  }

  return { applyEdit, nodeEdges, createSession };
});
