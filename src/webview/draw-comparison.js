(function initDrawComparison(root, factory) {
  const reader = typeof module === "object" && module.exports
    ? require("./draw-note.js") : root.LedgerBoardDrawNote;
  const api = factory(reader);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LedgerBoardDrawComparison = api;
})(globalThis, function createDrawComparison(reader) {
  "use strict";

  const LIMITATION = "Read-only comparison, not proof that the design matches code. Stated non-changes must be checked against the actual connections.";
  const FIELDS = ["title", "ticket", "reason", "unchanged"];

  function problem(code, message, side, severity = "error") {
    return { code, message, side, severity, line: null };
  }

  function copyReference(reference) {
    if (reference == null) {
      return null;
    }
    return Object.fromEntries(["kind", "path", "sha256", "revision", "reason"]
      .filter((key) => typeof reference[key] === "string")
      .map((key) => [key, reference[key]]));
  }

  function verifyBase(expected, observed, diagnostics) {
    for (const [side, reference] of [["expectedBase", expected], ["observedBase", observed]]) {
      if (reference == null) {
        continue;
      }
      const errors = reader.validateBaseReference(reference);
      if (errors.length) {
        errors.forEach((message) => diagnostics.push(problem("invalid-base-reference", message, side)));
        return "invalid";
      }
    }
    if (!expected || expected.kind === "unknown" || !observed || observed.kind === "unknown") {
      diagnostics.push(problem(
        "unverified-base",
        "Supply an identified base and an observed review target. Missing or unreadable files are unknown, not new files.",
        "base", "warning",
      ));
      return "unverified";
    }
    if (expected.path !== observed.path || expected.kind !== observed.kind ||
        (expected.kind === "file" && expected.sha256 !== observed.sha256) ||
        (expected.revision !== undefined && observed.revision !== undefined && expected.revision !== observed.revision)) {
      diagnostics.push(problem("stale-base", "The observed target differs from the selected base. Reload the target and compare again.", "base", "warning"));
      return "stale";
    }
    if (expected.revision !== undefined && observed.revision === undefined) {
      diagnostics.push(problem("unverified-revision", "Observe the expected full revision before treating this comparison as current.", "base", "warning"));
      return "unverified";
    }
    return "current";
  }

  const edgeKey = (edge) => `${edge.from}\u0000${edge.to}`;
  const nodeValue = ({ id, label }) => ({ id, label });
  const edgeValue = ({ from, to, label }) => ({ from, to, label });
  const compareKeys = (a, b) => a < b ? -1 : a > b ? 1 : 0;

  function changesFor(before, after, key, value) {
    const oldItems = new Map(before.map((item) => [key(item), value(item)]));
    const newItems = new Map(after.map((item) => [key(item), value(item)]));
    const changes = { added: [], removed: [], relabeled: [], unchanged: [] };
    const keys = [...new Set([...oldItems.keys(), ...newItems.keys()])].sort(compareKeys);
    for (const id of keys) {
      const oldItem = oldItems.get(id);
      const newItem = newItems.get(id);
      if (!oldItem) {
        changes.added.push(newItem);
      } else if (!newItem) {
        changes.removed.push(oldItem);
      } else if (oldItem.label !== newItem.label) {
        changes.relabeled.push({ ...newItem, before: oldItem.label, after: newItem.label });
      } else {
        changes.unchanged.push(newItem);
      }
    }
    return changes;
  }

  /**
   * Callers hash exact file bytes outside this pure module. expectedBase must
   * identify baseSource; observedBase identifies the actual review target.
   * Neither absent content nor a failed read confirms a new file.
   */
  function compareNotes({ baseSource = null, proposedSource, expectedBase = null, observedBase = null, loadedSnapshot = false } = {}) {
    const diagnostics = [];
    const baseStatus = verifyBase(expectedBase, observedBase, diagnostics);
    const result = {
      version: 1,
      status: baseStatus,
      base: { status: baseStatus, expected: copyReference(expectedBase), observed: copyReference(observedBase) },
      changeStatus: "unavailable",
      changes: null,
      context: null,
      diagnostics,
    };
    const proposed = reader.parseNote(proposedSource);
    diagnostics.push(...proposed.diagnostics.map((item) => ({ ...item, side: "proposed" })));
    let base = null;
    if (baseStatus !== "invalid" && expectedBase && (expectedBase.kind === "file" ||
        (loadedSnapshot && expectedBase.kind === "unknown" && baseSource !== null))) {
      if (baseSource === null) {
        diagnostics.push(problem("base-unavailable", "Read the selected base file before comparing; no empty baseline was assumed.", "base", "warning"));
        result.base.status = "unverified";
      } else {
        base = reader.parseNote(baseSource);
        diagnostics.push(...base.diagnostics.map((item) => ({ ...item, side: "base" })));
      }
    } else if (baseStatus !== "invalid" && expectedBase && expectedBase.kind === "new") {
      if (baseSource !== null) {
        diagnostics.push(problem("unexpected-base-content", "A confirmed new file must not include base content. Use a file reference for an existing note.", "base"));
      } else {
        base = { status: "supported", flow: { graph: { nodes: [], edges: [] } }, title: null, ticket: null, reason: null, unchanged: null };
      }
    }
    if (diagnostics.some((item) => item.severity === "error")) {
      result.status = "invalid";
      return result;
    }
    if (diagnostics.some((item) => item.severity === "unsupported")) {
      result.status = "unsupported";
      return result;
    }
    result.status = result.base.status;
    if (!base) {
      return result;
    }
    const nodes = changesFor(base.flow.graph.nodes, proposed.flow.graph.nodes, (node) => node.id, nodeValue);
    const edges = changesFor(base.flow.graph.edges, proposed.flow.graph.edges, edgeKey, edgeValue);
    const statements = FIELDS.filter((field) => JSON.stringify(base[field]) !== JSON.stringify(proposed[field]))
      .map((field) => ({ field, before: base[field], after: proposed[field] }));
    result.changes = { nodes, edges, statements };
    result.context = { statedUnchanged: proposed.unchanged, unchangedEdges: edges.unchanged };
    result.changeStatus = statements.length || [nodes, edges].some((group) =>
      group.added.length || group.removed.length || group.relabeled.length) ? "changed" : "unchanged";
    return result;
  }

  function renderComparisonText(result) {
    const lines = [
      `Draw comparison: ${result.status}`,
      `Base: ${result.base.status}`,
      `Expected base: ${JSON.stringify(result.base.expected)}`,
      `Observed target: ${JSON.stringify(result.base.observed)}`,
      `Changes: ${result.changeStatus}`,
      LIMITATION,
    ];
    for (const item of result.diagnostics) {
      lines.push(`${item.severity}: ${item.side}${item.line ? `:${item.line}` : ""} [${item.code}] ${JSON.stringify(item.message)}`);
    }
    if (result.changes) {
      for (const [name, group] of [["Node", result.changes.nodes], ["Connection", result.changes.edges]]) {
        for (const kind of ["added", "removed", "relabeled", "unchanged"]) {
          for (const item of group[kind]) {
            const identity = name === "Node" ? item.id : `${item.from} --> ${item.to}`;
            const label = kind === "relabeled"
              ? `${JSON.stringify(item.before)} -> ${JSON.stringify(item.after)}` : JSON.stringify(item.label);
            lines.push(`${name} ${kind}: ${identity} (${label})`);
          }
        }
      }
      for (const item of result.changes.statements) {
        lines.push(`Statement changed (${item.field}): ${JSON.stringify(item.before)} -> ${JSON.stringify(item.after)}`);
      }
      lines.push(`Stated unchanged (author context, not verified): ${JSON.stringify(result.context.statedUnchanged)}`);
    }
    return `${lines.join("\n")}\n`;
  }

  // A single text-only rendering for embedded readers; never interpret note
  // prose as HTML, Markdown, Mermaid, or links.
  function renderComparison(container, result) {
    const review = container.ownerDocument.createElement("pre");
    review.setAttribute("aria-label", "Draw proposal comparison");
    review.tabIndex = 0;
    review.style.whiteSpace = "pre-wrap";
    review.style.overflowWrap = "anywhere";
    review.textContent = renderComparisonText(result);
    container.replaceChildren(review);
    return review;
  }

  return { compareNotes, renderComparisonText, renderComparison, MAX_NOTE_LENGTH: reader.MAX_NOTE_LENGTH };
});
