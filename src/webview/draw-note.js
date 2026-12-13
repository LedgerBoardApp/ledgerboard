(function initDrawNote(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.LedgerBoardDrawNote = api;
})(globalThis, function createDrawNote() {
  "use strict";

  // The profile is documented in docs/draw-notes.md. Every diagnostic code
  // produced here must be listed there; a tooling test enforces that.
  const PROFILE_VERSION = 1;
  const MARKER = `<!-- ledgerboard-draw-note: v${PROFILE_VERSION} -->`;
  const MARKER_PATTERN = /^<!--\s*ledgerboard-draw-note:\s*v(\d+)\s*-->$/;
  const MAX_NOTE_LENGTH = 256 * 1024;
  const MAX_LABEL_LENGTH = 100;
  const MAX_NODE_ID_LENGTH = 64;
  const DIRECTIONS = Object.freeze(["TB", "TD", "BT", "LR", "RL"]);
  const SECTIONS = Object.freeze({ reason: "Reason", unchanged: "Unchanged", flow: "Flow" });
  const INDENT = "    ";
  const NODE_ID_PATTERN = /^[a-z][a-z0-9_]*$/;
  const RESERVED_NODE_IDS = new Set([
    "end", "graph", "flowchart", "subgraph", "direction", "style", "linkstyle",
    "classdef", "class", "click", "call", "href", "default",
  ]);
  const UNSUPPORTED_LABEL_CHARACTERS = /["`<>#|\\]|[\u0000-\u001f\u007f]/;
  const TICKET_ID_PATTERN = /^AO-\d{3,}$/;
  const STATEMENT_KEYWORDS = new Set([
    "subgraph", "end", "style", "classdef", "class", "click", "linkstyle", "direction",
  ]);
  // Mermaid link operators, matched as plain substrings.
  const MERMAID_LINK_TOKENS = Object.freeze(["-->", "---", "==>", "-.->", "~~~", "--o", "--x", "<-"]);
  const CHAIN_LINK_TOKENS = Object.freeze(["-->", "==>", "-.->"]);
  const OTHER_DIAGRAM_TYPES = /^(?:sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|journey|gitGraph|mindmap|timeline|quadrantChart|requirementDiagram|C4\w*|sankey(?:-beta)?|xychart(?:-beta)?|block(?:-beta)?|packet(?:-beta)?|kanban|architecture(?:-beta)?|radar(?:-beta)?|treemap(?:-beta)?|zenuml)\b/;

  const DIAGNOSTIC_CODES = Object.freeze({
    "note-too-large": "error",
    "not-a-string": "error",
    "missing-profile-marker": "unsupported",
    "misplaced-profile-marker": "error",
    "unsupported-profile-version": "unsupported",
    "missing-title": "error",
    "multiple-titles": "error",
    "invalid-ticket": "error",
    "invalid-ticket-board-link": "error",
    "multiple-tickets": "error",
    "missing-section": "error",
    "duplicate-section": "error",
    "empty-section": "error",
    "missing-flow": "error",
    "multiple-flows": "error",
    "flow-outside-section": "error",
    "unclosed-flow": "error",
    "empty-flow": "error",
    "unsupported-diagram-type": "unsupported",
    "unsupported-flowchart-header": "unsupported",
    "diagram-configuration": "unsupported",
    "unsupported-statement": "unsupported",
    "unsupported-node-shape": "unsupported",
    "unsupported-edge": "unsupported",
    "unsupported-node-id": "unsupported",
    "unsupported-label-text": "unsupported",
    "parallel-edges": "unsupported",
    "unrecognized-statement": "unsupported",
    "empty-label": "error",
    "duplicate-node": "error",
    "undeclared-node": "error",
    "non-canonical-flow": "warning",
    "non-canonical-line-endings": "warning",
  });

  function diagnostic(code, message, line) {
    return { code, severity: DIAGNOSTIC_CODES[code], message, line: line || null };
  }

  function statusFor(diagnostics) {
    if (diagnostics.some((item) => item.severity === "error")) {
      return "invalid";
    }
    if (diagnostics.some((item) => item.severity === "unsupported")) {
      return "unsupported";
    }
    return "supported";
  }

  function emptyResult(diagnostics) {
    return {
      status: statusFor(diagnostics),
      profileVersion: null,
      title: null,
      ticket: null,
      reason: null,
      unchanged: null,
      flow: null,
      diagnostics,
    };
  }

  /**
   * Parse a Draw decision note. Pure and synchronous: performs no I/O and
   * never fetches a linked ticket, board, or URL. The result reports whether
   * the note is `supported` (safe for tools to read and rewrite the flow),
   * `unsupported` (valid Markdown or Mermaid outside this profile; read-only),
   * or `invalid` (a structural profile error).
   */
  function parseNote(source) {
    if (typeof source !== "string") {
      return emptyResult([diagnostic("not-a-string", "A Draw note must be read as text.")]);
    }
    if (source.length > MAX_NOTE_LENGTH) {
      return emptyResult([diagnostic(
        "note-too-large",
        `The note is ${source.length} characters; this profile reads notes up to ${MAX_NOTE_LENGTH} characters.`,
      )]);
    }

    const text = source.startsWith("\uFEFF") ? source.slice(1) : source;
    const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
    const diagnostics = [];
    if (text.includes("\r")) {
      diagnostics.push(diagnostic(
        "non-canonical-line-endings",
        "The note contains carriage returns. Canonical notes use LF line endings.",
      ));
    }

    const result = {
      status: "supported",
      profileVersion: null,
      title: null,
      ticket: null,
      reason: null,
      unchanged: null,
      flow: null,
      diagnostics,
    };

    const markerMatch = MARKER_PATTERN.exec(lines[0].trim());
    if (!markerMatch) {
      const laterMarker = lines.findIndex((line) => MARKER_PATTERN.test(line.trim()));
      if (laterMarker > 0) {
        diagnostics.push(diagnostic(
          "misplaced-profile-marker",
          `The profile marker must be the first line of the note, but it is on line ${laterMarker + 1}.`,
          laterMarker + 1,
        ));
      } else {
        diagnostics.push(diagnostic(
          "missing-profile-marker",
          `This file is not a Draw note. Add ${MARKER} as its first line to opt in.`,
          1,
        ));
      }
      result.status = statusFor(diagnostics);
      return result;
    }
    result.profileVersion = Number(markerMatch[1]);
    if (result.profileVersion !== PROFILE_VERSION) {
      diagnostics.push(diagnostic(
        "unsupported-profile-version",
        `Draw note profile v${result.profileVersion} is not supported; this reader supports v${PROFILE_VERSION}. The note is left unchanged.`,
        1,
      ));
      result.status = statusFor(diagnostics);
      return result;
    }

    const structure = scanStructure(lines);
    readTitle(structure, result, diagnostics);
    readTicket(structure, lines, result, diagnostics);
    result.reason = readProseSection(structure, lines, SECTIONS.reason, diagnostics);
    result.unchanged = readProseSection(structure, lines, SECTIONS.unchanged, diagnostics);
    result.flow = readFlow(structure, lines, diagnostics);

    result.status = statusFor(diagnostics);
    return result;
  }

  // Locate H1/H2 headings and fenced code blocks, ignoring headings inside fences.
  function scanStructure(lines) {
    const headings = [];
    const fences = [];
    let open = null;
    lines.forEach((line, index) => {
      if (open) {
        const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
        if (close && close[1][0] === open.marker[0] && close[1].length >= open.marker.length) {
          open.end = index;
          fences.push(open);
          open = null;
        }
        return;
      }
      const fence = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\s]*)/.exec(line);
      if (fence) {
        open = { start: index, end: null, marker: fence[1], info: fence[2] };
        return;
      }
      const heading = /^ {0,3}(#{1,2})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
      if (heading) {
        headings.push({ level: heading[1].length, text: heading[2], index });
      }
    });
    if (open) {
      fences.push(open);
    }
    return { headings, fences };
  }

  function readTitle(structure, result, diagnostics) {
    const titles = structure.headings.filter((heading) => heading.level === 1);
    if (titles.length === 0 || !titles[0].text) {
      diagnostics.push(diagnostic("missing-title", "Add one level-1 heading (# Title) that names the decision."));
      return;
    }
    if (titles.length > 1) {
      diagnostics.push(diagnostic(
        "multiple-titles",
        `The note has ${titles.length} level-1 headings; keep exactly one title.`,
        titles[1].index + 1,
      ));
    }
    result.title = titles[0].text;
  }

  function readTicket(structure, lines, result, diagnostics) {
    const firstSection = structure.headings.find((heading) => heading.level === 2);
    const limit = firstSection ? firstSection.index : lines.length;
    const ticketLines = [];
    for (let index = 1; index < limit; index += 1) {
      if (insideFence(structure, index)) {
        continue;
      }
      const match = /^Ticket:[ \t]*(.*?)[ \t]*$/.exec(lines[index]);
      if (match) {
        ticketLines.push({ value: match[1], index });
      }
    }
    if (ticketLines.length === 0) {
      return;
    }
    if (ticketLines.length > 1) {
      diagnostics.push(diagnostic(
        "multiple-tickets",
        "A note references at most one ticket. Keep a single Ticket: line.",
        ticketLines[1].index + 1,
      ));
      return;
    }
    const parsed = parseTicketReference(ticketLines[0].value);
    if (parsed.error) {
      diagnostics.push(diagnostic(parsed.error, parsed.message, ticketLines[0].index + 1));
      return;
    }
    result.ticket = parsed.ticket;
  }

  /**
   * Parse the value of a `Ticket:` line. A board ticket is an `AO-` ID,
   * optionally linked to the relative path of its BOARD.md. A URL is kept as an
   * opaque link: it is never fetched or interpreted.
   */
  function parseTicketReference(value) {
    const text = String(value).trim();
    if (TICKET_ID_PATTERN.test(text)) {
      return { ticket: { kind: "board", id: text, board: null } };
    }
    const boardLink = /^\[(AO-\d{3,})\]\(([^()\s]+)\)$/.exec(text);
    if (boardLink) {
      const target = boardLink[2];
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/") || !/(?:^|\/)BOARD\.md$/.test(target)) {
        return {
          error: "invalid-ticket-board-link",
          message: `A linked board ticket must point to a relative path ending in BOARD.md, not ${JSON.stringify(target)}.`,
        };
      }
      return { ticket: { kind: "board", id: boardLink[1], board: target } };
    }
    const link = /^(?:<(https:\/\/[^\s<>]+)>|\[([^\]\n]+)\]\((https:\/\/[^\s()]+)\)|(https:\/\/[^\s<>()]+))$/.exec(text);
    if (link) {
      const url = link[1] || link[3] || link[4];
      return { ticket: { kind: "link", url, text: link[2] || url } };
    }
    return {
      error: "invalid-ticket",
      message: "Use Ticket: AO-123, Ticket: [AO-123](relative/path/BOARD.md), or Ticket: <https://...>. Omit the line for a standalone note.",
    };
  }

  /**
   * Describe how a parsed ticket reference relates to a board's card IDs. The
   * caller supplies the IDs; this never opens a board or follows a link.
   */
  function resolveTicket(ticket, cardIds) {
    if (!ticket) {
      return { status: "standalone" };
    }
    if (ticket.kind === "link") {
      return { status: "link", url: ticket.url };
    }
    if (!Array.isArray(cardIds)) {
      return { status: "unresolved", id: ticket.id };
    }
    return cardIds.includes(ticket.id)
      ? { status: "found", id: ticket.id }
      : { status: "not-found", id: ticket.id };
  }

  function insideFence(structure, index) {
    return structure.fences.some((fence) => index >= fence.start && (fence.end === null || index <= fence.end));
  }

  function sectionRange(structure, lines, name, diagnostics) {
    const matches = structure.headings.filter((heading) => heading.level === 2 && heading.text === name);
    if (matches.length === 0) {
      diagnostics.push(diagnostic("missing-section", `Add a "## ${name}" section.`));
      return null;
    }
    if (matches.length > 1) {
      diagnostics.push(diagnostic(
        "duplicate-section",
        `The note has ${matches.length} "## ${name}" sections; keep exactly one.`,
        matches[1].index + 1,
      ));
    }
    const heading = matches[0];
    const next = structure.headings.find((candidate) => candidate.index > heading.index);
    return { heading, start: heading.index + 1, end: next ? next.index : lines.length };
  }

  function readProseSection(structure, lines, name, diagnostics) {
    const range = sectionRange(structure, lines, name, diagnostics);
    if (!range) {
      return null;
    }
    const text = lines.slice(range.start, range.end).join("\n").trim();
    if (!hasTextOutsideComments(text)) {
      diagnostics.push(diagnostic(
        "empty-section",
        `The "## ${name}" section is empty. State it in at least one sentence.`,
        range.heading.index + 1,
      ));
    }
    return text;
  }

  // Used only to decide whether a section is empty; the text is never rendered
  // from here. An unterminated comment hides the rest of the section.
  function hasTextOutsideComments(text) {
    let index = 0;
    while (index < text.length) {
      const open = text.indexOf("<!--", index);
      if (open === -1) {
        return Boolean(text.slice(index).trim());
      }
      if (text.slice(index, open).trim()) {
        return true;
      }
      const close = text.indexOf("-->", open + 4);
      if (close === -1) {
        return false;
      }
      index = close + 3;
    }
    return false;
  }

  function readFlow(structure, lines, diagnostics) {
    const range = sectionRange(structure, lines, SECTIONS.flow, diagnostics);
    const mermaid = structure.fences.filter((fence) => fence.info === "mermaid");
    if (mermaid.length === 0) {
      diagnostics.push(diagnostic("missing-flow", "Add one fenced ```mermaid flowchart under \"## Flow\"."));
      return null;
    }
    if (mermaid.length > 1) {
      diagnostics.push(diagnostic(
        "multiple-flows",
        `The note has ${mermaid.length} Mermaid blocks; a Draw note has exactly one canonical flowchart.`,
        mermaid[1].start + 1,
      ));
      return null;
    }
    const fence = mermaid[0];
    if (fence.end === null) {
      diagnostics.push(diagnostic("unclosed-flow", "The Mermaid block is not closed.", fence.start + 1));
      return null;
    }
    if (range && (fence.start < range.start || fence.end >= range.end)) {
      diagnostics.push(diagnostic(
        "flow-outside-section",
        "Move the Mermaid block under the \"## Flow\" heading.",
        fence.start + 1,
      ));
    }
    const bodyLines = lines.slice(fence.start + 1, fence.end);
    const flow = {
      source: bodyLines.join("\n"),
      startLine: fence.start + 2,
      endLine: fence.end,
      graph: null,
      canonical: false,
    };
    const before = diagnostics.length;
    const graph = parseFlowchart(bodyLines, fence.start + 2, diagnostics);
    if (graph && !diagnostics.slice(before).some((item) => item.severity !== "warning")) {
      flow.graph = graph;
      flow.canonical = formatFlowchart(graph) === flow.source;
      if (!flow.canonical) {
        diagnostics.push(diagnostic(
          "non-canonical-flow",
          "The flowchart is valid but not in canonical form. Tools write declarations first, then edges, one per line with four-space indentation.",
          flow.startLine,
        ));
      }
    }
    return flow;
  }

  function parseFlowchart(bodyLines, firstLine, diagnostics) {
    const headerOffset = bodyLines.findIndex((line) => line.trim() !== "");
    if (headerOffset === -1) {
      diagnostics.push(diagnostic("empty-flow", "The Mermaid block is empty.", firstLine));
      return null;
    }
    const header = bodyLines[headerOffset].trim();
    const headerLine = firstLine + headerOffset;
    if (header === "---" || header.startsWith("%%{")) {
      diagnostics.push(diagnostic(
        "diagram-configuration",
        "Mermaid front matter and %%{init}%% directives are outside this profile. The block is kept unchanged.",
        headerLine,
      ));
      return null;
    }
    if (OTHER_DIAGRAM_TYPES.test(header)) {
      diagnostics.push(diagnostic(
        "unsupported-diagram-type",
        `${header.split(/\s/)[0]} is a valid diagram type outside this profile, which supports flowchart only. The block is kept unchanged.`,
        headerLine,
      ));
      return null;
    }
    const headerMatch = /^flowchart (TB|TD|BT|LR|RL)$/.exec(header);
    if (!headerMatch) {
      diagnostics.push(diagnostic(
        "unsupported-flowchart-header",
        `Start the block with "flowchart" and one direction (${DIRECTIONS.join(", ")}), not ${JSON.stringify(header)}.`,
        headerLine,
      ));
      return null;
    }

    const graph = { direction: headerMatch[1], nodes: [], edges: [] };
    const nodeLines = new Map();
    for (let offset = headerOffset + 1; offset < bodyLines.length; offset += 1) {
      const statement = bodyLines[offset].trim();
      if (!statement) {
        continue;
      }
      const lineNumber = firstLine + offset;
      const parsed = parseStatement(statement);
      if (parsed.diagnostic) {
        diagnostics.push(diagnostic(parsed.diagnostic.code, parsed.diagnostic.message, lineNumber));
        continue;
      }
      if (parsed.node) {
        if (nodeLines.has(parsed.node.id)) {
          diagnostics.push(diagnostic(
            "duplicate-node",
            `Node ${parsed.node.id} is declared on lines ${nodeLines.get(parsed.node.id)} and ${lineNumber}. Node IDs must be unique.`,
            lineNumber,
          ));
          continue;
        }
        nodeLines.set(parsed.node.id, lineNumber);
        graph.nodes.push({ ...parsed.node, line: lineNumber });
      } else {
        graph.edges.push({ ...parsed.edge, line: lineNumber });
      }
    }

    for (const item of graphDiagnostics(graph, { checkNodes: false })) {
      diagnostics.push(diagnostic(item.code, item.message, item.line));
    }
    return graph;
  }

  function parseStatement(statement) {
    const keyword = /^([A-Za-z]+)\b/.exec(statement);
    if (statement.startsWith("%%")) {
      return unsupported("unsupported-statement", "Mermaid comments are outside this profile; keep explanations in the surrounding prose.");
    }
    if (keyword && STATEMENT_KEYWORDS.has(keyword[1].toLowerCase()) && !/^[A-Za-z0-9_]+\s*(?:\[|-->)/.test(statement)) {
      return unsupported("unsupported-statement", `${keyword[1]} statements are outside this profile.`);
    }
    if (statement.endsWith(";") || statement.includes(":::") || /^[A-Za-z0-9_]+@/.test(statement)) {
      return unsupported("unsupported-statement", "Statement separators, class shorthands, and identifiers with @ are outside this profile.");
    }

    const node = /^([A-Za-z0-9_]+)\["([^"]*)"\]$/.exec(statement);
    if (node) {
      return validateNodeStatement(node[1], node[2]);
    }
    const edge = /^([A-Za-z0-9_]+)[ \t]*-->(?:[ \t]*\|"([^"]*)"\|)?[ \t]*([A-Za-z0-9_]+)$/.exec(statement);
    if (edge) {
      return validateEdgeStatement(edge[1], edge[3], edge[2]);
    }
    return classifyUnrecognized(statement);
  }

  function validateNodeStatement(id, label) {
    const idProblem = nodeIdProblem(id);
    if (idProblem) {
      return unsupported("unsupported-node-id", idProblem);
    }
    const labelProblem = labelDiagnostic(label, `Node ${id}`);
    if (labelProblem) {
      return { diagnostic: labelProblem };
    }
    return { node: { id, label } };
  }

  function validateEdgeStatement(from, to, label) {
    for (const id of [from, to]) {
      const idProblem = nodeIdProblem(id);
      if (idProblem) {
        return unsupported("unsupported-node-id", idProblem);
      }
    }
    if (label !== undefined) {
      const labelProblem = labelDiagnostic(label, `The edge ${from} --> ${to}`);
      if (labelProblem) {
        return { diagnostic: labelProblem };
      }
    }
    return { edge: { from, to, label: label === undefined ? null : label } };
  }

  function classifyUnrecognized(statement) {
    if (MERMAID_LINK_TOKENS.some((token) => statement.includes(token))) {
      const links = CHAIN_LINK_TOKENS.reduce((count, token) => count + statement.split(token).length - 1, 0);
      if (statement.includes("&") || links > 1) {
        return unsupported("unsupported-edge", "Chained edges and & groups are outside this profile. Write one edge per line.");
      }
      if (/^[A-Za-z0-9_]+\s*[[({>]/.test(statement) || /[\])}]\s*$/.test(statement)) {
        return unsupported("unsupported-statement", "Declare nodes on their own lines, then reference their IDs in edges.");
      }
      return unsupported(
        "unsupported-edge",
        "Only id --> id and id -->|\"label\"| id edges are in this profile. Other arrows, edge text forms, and edge lengths are kept unchanged.",
      );
    }
    if (/^[A-Za-z0-9_]+\s*(?:\(|\{|\[\(|\[\[|\[\/|\[\\|>|@\{)/.test(statement)) {
      return unsupported("unsupported-node-shape", "Only rectangle nodes id[\"Label\"] are in this profile; other shapes are kept unchanged.");
    }
    if (/^[A-Za-z0-9_]+\[[^"]/.test(statement)) {
      return unsupported("unsupported-label-text", "Quote node labels: id[\"Label\"].");
    }
    return unsupported("unrecognized-statement", `This statement is outside the profile grammar and is kept unchanged: ${JSON.stringify(statement)}.`);
  }

  function unsupported(code, message) {
    return { diagnostic: { code, message } };
  }

  function nodeIdProblem(id) {
    if (!NODE_ID_PATTERN.test(id) || id.length > MAX_NODE_ID_LENGTH) {
      return `Node ID ${JSON.stringify(id)} is outside this profile. Use 1-${MAX_NODE_ID_LENGTH} lowercase letters, digits, or underscores, starting with a letter.`;
    }
    if (RESERVED_NODE_IDS.has(id)) {
      return `Node ID ${JSON.stringify(id)} is a Mermaid keyword. Choose another ID.`;
    }
    return null;
  }

  function labelDiagnostic(label, subject) {
    if (label === "") {
      return { code: "empty-label", message: `${subject} has an empty label.` };
    }
    if (label !== label.trim() || label.length > MAX_LABEL_LENGTH || UNSUPPORTED_LABEL_CHARACTERS.test(label)) {
      return {
        code: "unsupported-label-text",
        message: `${subject} has label text outside this profile. Labels are plain text up to ${MAX_LABEL_LENGTH} characters without leading or trailing spaces, quotes, backticks, angle brackets, #, |, or backslashes.`,
      };
    }
    return null;
  }

  /**
   * Check an in-memory graph against the profile. Returns diagnostics in the
   * same shape as parseNote. Tools call this before writing a flow.
   */
  function validateGraph(graph) {
    return graphDiagnostics(graph, { checkNodes: true }).map((item) => diagnostic(item.code, item.message, item.line));
  }

  function graphDiagnostics(graph, { checkNodes }) {
    const problems = [];
    if (!graph || !DIRECTIONS.includes(graph.direction) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
      return [{ code: "unsupported-flowchart-header", message: `A flow needs a direction (${DIRECTIONS.join(", ")}), a nodes array, and an edges array.` }];
    }
    const declared = new Set();
    if (checkNodes) {
      for (const node of graph.nodes) {
        const parsed = validateNodeStatement(String(node.id), String(node.label));
        if (parsed.diagnostic) {
          problems.push(parsed.diagnostic);
        } else if (declared.has(node.id)) {
          problems.push({ code: "duplicate-node", message: `Node ${node.id} is declared more than once. Node IDs must be unique.` });
        }
        declared.add(node.id);
      }
    } else {
      graph.nodes.forEach((node) => declared.add(node.id));
    }
    const pairs = new Map();
    for (const edge of graph.edges) {
      if (checkNodes) {
        const parsed = validateEdgeStatement(String(edge.from), String(edge.to), edge.label === null || edge.label === undefined ? undefined : String(edge.label));
        if (parsed.diagnostic) {
          problems.push(parsed.diagnostic);
          continue;
        }
      }
      for (const end of [edge.from, edge.to]) {
        if (!declared.has(end)) {
          problems.push({
            code: "undeclared-node",
            message: `The edge ${edge.from} --> ${edge.to} refers to ${end}, which is not declared. Declare every node with a label before connecting it.`,
            line: edge.line,
          });
        }
      }
      const key = `${edge.from}\u0000${edge.to}`;
      if (pairs.has(key)) {
        problems.push({
          code: "parallel-edges",
          message: `${edge.from} --> ${edge.to} appears more than once. Parallel edges are ambiguous in this profile and are kept unchanged.`,
          line: edge.line,
        });
      }
      pairs.set(key, true);
    }
    return problems;
  }

  /**
   * Produce the canonical flowchart body (the text between the fences, without
   * a trailing newline). Output depends only on the graph, in the order given.
   */
  function formatFlowchart(graph) {
    const lines = [`flowchart ${graph.direction}`];
    for (const node of graph.nodes) {
      lines.push(`${INDENT}${node.id}["${node.label}"]`);
    }
    for (const edge of graph.edges) {
      const label = edge.label === null || edge.label === undefined ? "" : `|"${edge.label}"|`;
      lines.push(`${INDENT}${edge.from} -->${label} ${edge.to}`);
    }
    return lines.join("\n");
  }

  /**
   * Replace only the flowchart body of a supported note, keeping every other
   * byte (prose, headings, ticket, line endings) unchanged.
   */
  function replaceFlow(source, graph) {
    const note = parseNote(source);
    if (note.status !== "supported") {
      throw new Error(`Only a supported Draw note can be rewritten; this note is ${note.status}. ${firstProblem(note.diagnostics)}`.trim());
    }
    const problems = validateGraph(graph);
    if (problems.length > 0) {
      throw new Error(`The new flow is outside the Draw note profile: ${problems[0].message}`);
    }
    const bom = source.startsWith("\uFEFF") ? "\uFEFF" : "";
    const rawLines = (bom ? source.slice(1) : source).split("\n");
    const lineEnding = rawLines[note.flow.startLine - 2].endsWith("\r") ? "\r" : "";
    const body = formatFlowchart(graph).split("\n").map((line) => `${line}${lineEnding}`);
    rawLines.splice(note.flow.startLine - 1, note.flow.endLine - note.flow.startLine + 1, ...body);
    return bom + rawLines.join("\n");
  }

  function firstProblem(diagnostics) {
    const problem = diagnostics.find((item) => item.severity !== "warning");
    return problem ? problem.message : "";
  }

  /**
   * Check the shape of a base reference. A base reference is held outside the
   * note (in a review, a command argument, or a manifest), so a note never has
   * to contain a hash of itself.
   */
  function validateBaseReference(reference) {
    const problems = [];
    if (!reference || typeof reference !== "object") {
      return ["A base reference must be an object with a kind of file, new, or unknown."];
    }
    if (typeof reference.path !== "string" || !reference.path || reference.path.startsWith("/") || /^[a-z]:/i.test(reference.path) || reference.path.split("/").includes("..")) {
      problems.push("A base reference needs the repository-relative path of the note.");
    }
    if (reference.revision !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(reference.revision)) {
      problems.push("A base revision must be a full 40- or 64-character lowercase commit ID, never a branch name.");
    }
    if (reference.kind === "file") {
      if (!/^sha256:[0-9a-f]{64}$/.test(String(reference.sha256))) {
        problems.push("A known base file needs sha256:<64 lowercase hex> computed over its exact bytes.");
      }
    } else if (reference.kind === "new") {
      if (reference.sha256 !== undefined) {
        problems.push("A new-file base has no content, so it must not carry a sha256.");
      }
    } else if (reference.kind === "unknown") {
      if (reference.sha256 !== undefined || reference.revision !== undefined) {
        problems.push("An unknown base must not claim a sha256 or revision.");
      }
      if (typeof reference.reason !== "string" || !reference.reason.trim()) {
        problems.push("An unknown base needs a reason that says why the base could not be identified.");
      }
    } else {
      problems.push("A base reference kind must be file, new, or unknown.");
    }
    return problems;
  }

  return {
    PROFILE_VERSION,
    MARKER,
    MAX_NOTE_LENGTH,
    MAX_LABEL_LENGTH,
    MAX_NODE_ID_LENGTH,
    DIRECTIONS,
    SECTIONS,
    DIAGNOSTIC_CODES,
    parseNote,
    parseTicketReference,
    resolveTicket,
    validateGraph,
    formatFlowchart,
    replaceFlow,
    validateBaseReference,
  };
});
