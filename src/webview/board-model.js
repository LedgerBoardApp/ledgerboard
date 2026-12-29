// Shared by the extension host and the generated self-contained web app.
(function initBoardModel(root, factory) {
  const api = factory(root);

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.LedgerBoardModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createBoardModel(root) {
  "use strict";

  const storage = typeof module === "object" && module.exports
    ? require("./storage-contract.js")
    : root.LedgerBoardStorage;
  const COLUMNS = [
    { id: "inbox", label: "Inbox", heading: /^## Inbox\s*$/ },
    { id: "next", label: "Next", heading: /^## Next\s*$/ },
    { id: "doing", label: "Doing", heading: /^## Doing(?:\s+`[^`]+`)?\s*$/ },
    { id: "blocked", label: "Review / Blocked", heading: /^## Review \/ Blocked\s*$/ },
    { id: "done", label: "Done", heading: /^## Done\s*$/ },
  ];
  const MIN_COLUMNS = 1;
  const MAX_COLUMNS = 10;
  const MAX_COLUMN_NAME_LENGTH = 40;
  const MAX_TITLE_LENGTH = 140;
  const MAX_DESCRIPTION_LENGTH = 10000;
  const COLUMN_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
  const COLUMN_MARKER_PATTERN = /^##\s+(.+?)\s*<!--\s*ledgerboard-column:([a-z0-9][a-z0-9-]*)\s*-->\s*$/;
  const UNSAFE_CONFIG = /(^|\.)(__proto__|constructor|prototype)(\.|$)/;
  const CONFIG_FENCE_PATTERN = /```json\s*([\s\S]*?)```/i;
  const BUNDLE_FORMAT_VERSION = 1;
  const SUPPORTED_BUNDLE_VERSIONS = Object.freeze([BUNDLE_FORMAT_VERSION]);
  const CONFIG_FIELDS = new Set([
    "version",
    "workspace",
    "appearance",
    "entities",
    "customers",
    "people",
    "columns",
  ]);
  const WORKSPACE_FIELDS = new Set(["name", "boardTitle", "timezone"]);
  const APPEARANCE_FIELDS = new Set(["accent", "density"]);
  const DIRECTORY_FIELDS = new Set(["id", "name", "color"]);
  const COLUMN_FIELDS = new Set(["id", "name"]);
  const HISTORY_EVENT_FIELDS = new Set([
    "at",
    "card",
    "event",
    "duplicatedFrom",
    "from",
    "to",
    "area",
    "priority",
    "title",
    "changes",
    "assignee",
    "previousAssignee",
    "actor",
  ]);

  const CARD_PATTERN = /^- \[([ xX])\] (AO-\d{3,}) — (.+) · (P[1-4]) · area:([a-z0-9][a-z0-9-]*)$/;
  const DETAIL_PATTERN = /^\s{4}- \*\*([^*]+):\*\*[^\S\u00a0]*(.*)$/;
  const DESCRIPTION_CONTINUATION_PATTERN = /^ {6}(?! )(.*)$/;
  const LEADING_TEXT_ESCAPE_PATTERN = /^(?:\u00a0|\\u00a0)+/;
  const LEADING_TEXT_TOKEN_PATTERN = /\u00a0|\\u00a0/g;
  const DETAIL_FIELDS = [
    { key: "description", label: "Description" },
    { key: "assignee", label: "Assignee" },
    { key: "diagramPicture", label: "Diagram picture" },
  ];
  const DETAIL_KEY_BY_LABEL = new Map(
    DETAIL_FIELDS.map((field) => [field.label.toLowerCase(), field.key]),
  );
  const HISTORY_EVENTS = new Set(["baseline", "created", "moved", "updated", "deleted"]);
  const BOARD_FILES = ["BOARD.md", "KANBAN-CONFIG.md", "KANBAN-HISTORY.md"];
  const SAFE_NORMALIZATION_CODES = new Set([
    "card-separator",
    "mixed-line-endings",
    "noncanonical-formatting",
  ]);
  const manualRepair = () => ({});
  const tidyRepair = () => ({ action: "LedgerBoard can correct this." });
  const migrationRepair = () => ({ action: "LedgerBoard can update it without changing ticket, label, person or column IDs." });
  const entryRepair = () => ({ action: "LedgerBoard can add it." });
  const REPAIR_STEP_ACTIONS = Object.freeze({
    "board-parse": manualRepair,
    "board-invalid": manualRepair,
    "duplicate-card": (ticket) => ({ copy: `Two tickets use ${ticket || "the same number"}.`, action: "Please give one of them a new number." }),
    "git-conflict": manualRepair,
    "card-separator": tidyRepair,
    "mixed-line-endings": tidyRepair,
    "noncanonical-formatting": tidyRepair,
    "detail-indentation": manualRepair,
    "duplicate-detail": manualRepair,
    "description-continuation": manualRepair,
    "multiline-detail": manualRepair,
    "unsupported-card-content": manualRepair,
    "config-invalid": manualRepair,
    "missing-config-comma": manualRepair,
    "invalid-bundle-version": manualRepair,
    "unsupported-bundle-version": manualRepair,
    "history-invalid": manualRepair,
    "declare-version": migrationRepair,
    "rename-customers-to-entities": migrationRepair,
    "materialize-v1-defaults": migrationRepair,
    "missing-label": entryRepair,
    "missing-person": entryRepair,
  });
  const REPAIR_ENTRY_COLOR = "#64748b";
  const BOARD_TEMPLATE = [
    "# Kanban Board",
    "",
    "> Markdown is the source of truth. Status is the column. Description, Assignee and Diagram picture are optional detail fields.",
    "> **Card format:** `AO-NNN — Ticket title · P1|P2|P3|P4 · area:<label-id>`",
    "",
    "---",
    "",
    "## Inbox <!-- ledgerboard-column:inbox -->",
    "_Captured tickets awaiting triage and commitment._",
    "",
    "<!-- empty -->",
    "",
    "---",
    "",
    "## Next <!-- ledgerboard-column:next -->",
    "_Accepted and ready to pull._",
    "",
    "<!-- empty -->",
    "",
    "---",
    "",
    "## Doing <!-- ledgerboard-column:doing -->",
    "_Actively receiving attention._",
    "",
    "<!-- empty -->",
    "",
    "---",
    "",
    "## Review / Blocked <!-- ledgerboard-column:blocked -->",
    "_Waiting for review or an external dependency._",
    "",
    "<!-- empty -->",
    "",
    "---",
    "",
    "## Done <!-- ledgerboard-column:done -->",
    "_Delivered or conclusively closed._",
    "",
    "<!-- empty -->",
    "",
  ].join("\n");
  const HISTORY_TEMPLATE = [
    "# Kanban History",
    "",
    "Append-only semantic event ledger for LedgerBoard.",
    "",
    "- Events use the actual ISO timestamp at which a change is saved.",
    "- Existing event rows must never be edited, reordered, or deleted.",
    "- A baseline means “observed in this state,” not created at that time.",
    "- Assignment updates record previous and new person IDs. Actor is included only when available.",
    "",
    "## Events",
    "",
  ].join("\n");
  const reorderedByDocument = new WeakMap();
  const cardSources = new WeakMap();
  const columnSources = new WeakMap();

  function normalizeText(value, field = "name") {
    const text = String(value ?? "");
    const lines = text.replace(/\r\n|[\r\n\u2028\u2029]/g, "\n")
      .split("\n").map((line) => line.replace(/^[ \t]+/, (prefix) => prefix.replace(/\t/g, "    ")).replace(/ +$/g, ""));
    if (field === "line") return lines.join("\n");
    if (field === "description") return lines.join("\n").trim();
    const single = lines.join(" ");
    return field === "title" ? single.replace(/ +$/g, "") : single.trim();
  }

  function encodeLeadingText(text) {
    const leading = text.match(/^[ \u00a0]*/)[0];
    const encoded = leading.replace(/[ \u00a0]/g, (character) => character === " " ? "\u00a0" : "\\u00a0");
    return { encoded, remainder: text.slice(leading.length) };
  }

  function decodeLeadingText(text) {
    const leading = text.match(LEADING_TEXT_ESCAPE_PATTERN)?.[0] || "";
    return {
      decoded: leading.replace(LEADING_TEXT_TOKEN_PATTERN, (token) => token === "\u00a0" ? " " : "\u00a0"),
      remainder: text.slice(leading.length),
    };
  }

  function continuationMarker(text) {
    return text.trim() === "---" || text.startsWith("```");
  }

  function escapeText(text, continuation = false) {
    const { encoded, remainder } = encodeLeadingText(text);
    if (continuation && continuationMarker(remainder)) return `${encoded}\\${remainder}`;
    if (/^\\+u00a0/.test(remainder)
      || (continuation && /^\\+(?:---\s*$|```)/.test(remainder))) return `${encoded}\\${remainder}`;
    return `${encoded}${remainder}`;
  }

  function unescapeText(text, continuation = false) {
    const { decoded, remainder } = decodeLeadingText(text);
    if (/^\\+u00a0/.test(remainder) || (continuation && /^\\+(?:---\s*$|```)/.test(remainder))) {
      return decoded + remainder.slice(1);
    }
    return decoded + remainder;
  }

  function serializeTitle(title, cardId) {
    const value = normalizeText(title, "title");
    if (!value.trim()) throw new Error(`Ticket title for ${cardId} is required.`);
    return value;
  }

  function ticketTextIssue(error) {
    const message = error?.message || String(error || "");
    const keys = { description: "description", details: "description", assignee: "assignee", person: "assignee",
      title: "title", priority: "priority", label: "area", area: "area", column: "column" };
    const id = typeof error?.ticketId === "string" ? error.ticketId : typeof error?.card === "string" ? error.card : null;
    const key = typeof error?.field === "string" ? error.field.toLowerCase() : "";
    const field = Object.hasOwn(keys, key) ? keys[key] : null;
    if (id && field) return { ticketId: id, field };
    const before = message.match(/\b(Description|Details|Assignee|Person|Title|Priority|Label|Area|Column)\s+(?:for|of)\s+(AO-\d{3,})\b/i);
    const after = message.match(/\b(AO-\d{3,})\s*:\s*(Description|Details|Assignee|Person|Title|Priority|Label|Area|Column)\b/i);
    const match = before || after;
    if (!match) return null;
    return before ? { ticketId: before[2], field: keys[before[1].toLowerCase()] }
      : { ticketId: after[1], field: keys[after[2].toLowerCase()] };
  }

  function cardSnapshot(card) {
    return {
      id: card.id,
      title: card.title,
      priority: card.priority,
      area: card.area,
      checked: card.checked,
      columnId: card.columnId,
      description: card.detailValues.description,
      assignee: card.detailValues.assignee,
      diagramPicture: card.detailValues.diagramPicture || "",
      raw: card.rawDetailLines.slice(),
    };
  }

  function unchangedCard(card) {
    const snapshot = cardSources.get(card.rawDetailLines);
    return snapshot && sameMergeValue(snapshot.values, cardSnapshot(card));
  }

  function rememberCard(card, lines) {
    cardSources.set(card.rawDetailLines, { lines: lines.slice(), values: cardSnapshot(card) });
  }

  function rememberColumn(column) {
    columnSources.set(column, {
      cards: column.cards.slice(),
      ids: column.cards.map((card) => card.id),
      label: column.label,
    });
  }

  function unchangedColumn(column) {
    const snapshot = columnSources.get(column);
    return snapshot && snapshot.label === column.label
      && sameMergeValue(snapshot.ids, column.cards.map((card) => card.id))
      && column.cards.every((card, index) => snapshot.cards[index] === card && unchangedCard(card));
  }

  function parseBoard(markdown) {
    if (typeof markdown !== "string") {
      throw new TypeError("Board content must be a string.");
    }

    const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
    const lines = markdown.split(/\r?\n/);
    const headings = findColumnHeadings(lines);

    validateColumnHeadings(headings);

    const columns = headings.map((heading, index) => {
      const nextHeading = headings[index + 1];
      const sectionLimit = nextHeading ? nextHeading.headingIndex : lines.length;
      const separatorIndex = findSeparator(lines, heading.headingIndex + 1, sectionLimit);
      const sectionEnd = separatorIndex === -1 ? sectionLimit : separatorIndex;
      return parseColumn(lines, heading, sectionEnd);
    });

    const document = { source: markdown, newline, lines, columns };
    validateBoard(document);
    return document;
  }

  function analyzeBoardSource(markdown) {
    if (typeof markdown !== "string") {
      throw new TypeError("Board content must be a string.");
    }

    const diagnostics = [];
    const lineEndings = inspectLineEndings(markdown);
    const conflict = gitConflict(markdown, BOARD_FILES[0]);
    if (conflict) {
      diagnostics.push(createDiagnostic("git-conflict", "error", conflict.message, conflict.line));
      return buildAnalysis(markdown, null, null, diagnostics, lineEndings.preferred);
    }
    if (lineEndings.mixed) {
      diagnostics.push(createDiagnostic(
        "mixed-line-endings",
        "error",
        `BOARD.md uses mixed line endings near line ${lineEndings.firstMixedLine}. Run LedgerBoard: Normalize BOARD.md Formatting.`,
        lineEndings.firstMixedLine,
      ));
    }

    const parseSource = normalizeLineEndings(markdown, lineEndings.preferred);
    let board;
    try {
      board = parseBoard(parseSource);
    } catch (error) {
      diagnostics.push(createDiagnostic(
        "board-parse",
        "error",
        error.message || String(error),
        undefined,
        { ...(error.repairCode ? { repairCode: error.repairCode } : {}), ...(error.ticketId ? { card: error.ticketId } : {}) },
      ));
      return buildAnalysis(markdown, null, null, diagnostics, lineEndings.preferred);
    }

    diagnostics.push(...inspectCardLayout(parseSource));
    const canonicalSource = serializeBoard(board, true);
    if (canonicalSource !== parseSource && !diagnostics.some((item) => item.severity === "error")) {
      const difference = firstLineDifference(parseSource, canonicalSource);
      diagnostics.push(createDiagnostic(
        "noncanonical-formatting",
        "error",
        `BOARD.md differs from canonical formatting near line ${difference.line}. Expected ${quoteLine(difference.expected)} but found ${quoteLine(difference.actual)}. Run LedgerBoard: Normalize BOARD.md Formatting.`,
        difference.line,
      ));
    }

    return buildAnalysis(markdown, board, canonicalSource, diagnostics, lineEndings.preferred);
  }

  function validateBundleSources(boardSource, configSource, historySource) {
    const boardConflict = gitConflict(boardSource, BOARD_FILES[0]);
    if (boardConflict) throw boardConflict;
    let configAnalysis;
    try { configAnalysis = analyzeConfigSource(configSource); }
    catch (error) { throw troubleFile(error, BOARD_FILES[1]); }
    const analysis = analyzeBoardSource(boardSource);
    if (analysis.errors.length > 0) {
      throw diagnosticError(analysis);
    }

    const config = configAnalysis.config;
    try { validateBoardColumnsAgainstConfig(analysis.board, config.columns); }
    catch (error) { throw troubleFile(error, BOARD_FILES[0]); }
    let history;
    try { history = parseHistory(historySource); }
    catch (error) { throw troubleFile(error, BOARD_FILES[2]); }
    const cards = analysis.board.columns.flatMap((column) => column.cards);
    const entityIds = new Set(config.entities.map((entity) => entity.id));
    const missing = [...new Set(cards.map((card) => card.area).filter((area) => !entityIds.has(area)))];
    if (missing.length > 0) {
      const error = new Error(`Missing label configuration: ${missing.join(", ")}.`);
      error.ticketId = cards.find((card) => card.area === missing[0]).id;
      error.reference = missing[0];
      throw troubleFile(error, BOARD_FILES[0]);
    }
    const personIds = new Set(config.people.map((person) => person.id));
    const missingPeople = [...new Set(cards
      .map((card) => card.detailValues.assignee)
      .filter((assignee) => assignee && !personIds.has(assignee)))];
    if (missingPeople.length > 0) {
      const error = new Error(`Missing person configuration: ${missingPeople.join(", ")}.`);
      error.ticketId = cards.find((card) => card.detailValues.assignee === missingPeople[0]).id;
      error.reference = missingPeople[0];
      throw troubleFile(error, BOARD_FILES[0]);
    }

    return {
      board: analysis.board,
      config,
      historyEvents: history.events,
      cardCount: cards.length,
      bundleVersion: configAnalysis.config.version,
      declaredBundleVersion: configAnalysis.declaredVersion,
      requiresMigration: configAnalysis.migrations.length > 0,
      migrations: configAnalysis.migrations,
      diagnostics: analysis.diagnostics,
      warnings: [
        ...analysis.warnings,
        ...configAnalysis.warnings,
        ...history.warnings,
      ],
    };
  }

  function bundleFile(value) {
    return typeof value === "string" ? BOARD_FILES.find((file) => file.toLowerCase() === value.toLowerCase()) || null : null;
  }

  function troubleFile(error, fileName) {
    if (!error || typeof error !== "object") return error;
    if (!bundleFile(error.fileName)) error.fileName = fileName;
    else error.fileName = bundleFile(error.fileName);
    if (error.line === undefined && error.fileName === fileName) {
      const match = error.message?.match(/\bline (\d+)\b/i);
      if (match) error.line = Number(match[1]);
    }
    return error;
  }

  function gitConflict(source, fileName) {
    if (typeof source !== "string") return null;
    const line = source.split(/\r?\n/).findIndex((value) => value.startsWith("<<<<<<<"));
    if (line < 0) return null;
    return Object.assign(new Error(`${fileName} has an open Git conflict in line ${line + 1}.`),
      { code: "git-conflict", fileName, line: line + 1, canNormalize: false });
  }

  function boardTrouble(failure, sources = {}) {
    const message = typeof failure === "string" ? failure : failure?.message || "The board could not be opened.";
    const data = typeof failure === "object" && failure ? failure : {};
    const lower = message.toLowerCase();
    const lineMatch = message.match(/\bline (\d+)\b/i);
    let line = Number.isInteger(data.line) ? data.line : lineMatch ? Number(lineMatch[1]) : null;
    let file = bundleFile(data.fileName) || (lower.includes("kanban-config.md") ? BOARD_FILES[1]
      : lower.includes("kanban-history.md") || /history (?:event|json)/i.test(message) ? BOARD_FILES[2] : BOARD_FILES[0]);
    let title = `${file} has a mistake`;
    let copy = "Correct the file in a text editor and try again. Nothing was changed.";
    let text = null;
    let help = false;
    let canRepair = true;
    const ticket = data.ticketId || message.match(/\bAO-\d{3,}\b/)?.[0];
    const source = file === BOARD_FILES[1] ? sources.configSource : file === BOARD_FILES[2] ? sources.historySource : sources.boardSource;
    const lines = typeof source === "string" ? source.split(/\r?\n/) : [];
    const locate = (pattern) => {
      const index = lines.findIndex((item) => pattern.test(item));
      if (index >= 0) line = index + 1;
    };
    if (data.code === "git-conflict" || /open Git conflict/i.test(message)) {
      title = `${file} has an open Git conflict${line ? ` in line ${line}` : ""}`;
      copy = "Two versions of the same place stand in the file. Keep the lines you want, delete the ones that start with <<<<<<<, ======= and >>>>>>>, and try again. Nothing was changed.";
    } else if (data.code === "duplicate-import-file" || /appears more than once in the selected import/i.test(message)) {
      file = bundleFile(data.fileName) || bundleFile(message.match(/(?:BOARD|KANBAN-CONFIG|KANBAN-HISTORY)\.md/i)?.[0]) || file;
      title = `${file} was selected twice`;
      copy = `${file} was selected more than once. Choose it only once, then try again. Nothing was changed.`;
    } else if (data.code === "empty-import" || /no Markdown files were selected for import/i.test(message)) {
      title = "No board files were selected";
      copy = "Choose BOARD.md, KANBAN-CONFIG.md and KANBAN-HISTORY.md, then try again. Nothing was changed.";
    } else if (data.code === "missing-bundle-file" || /(?:missing|not found|could not find|does not exist)/i.test(message) && /(?:BOARD|KANBAN-CONFIG|KANBAN-HISTORY)\.md/i.test(message)) {
      file = bundleFile(data.fileName) || bundleFile(message.match(/(?:BOARD|KANBAN-CONFIG|KANBAN-HISTORY)\.md/i)?.[0]) || BOARD_FILES[0];
      title = `${file} is missing${data.folderName ? ` from ${data.folderName}` : ""}`;
      const others = Array.isArray(data.folderFiles) ? data.folderFiles.filter((item) => item.name !== file) : [];
      const listed = Array.isArray(data.folderFiles) ? [] : [...new Set(message.match(/(?:BOARD|KANBAN-CONFIG|KANBAN-HISTORY)\.md/gi) || [])];
      const missing = others.filter((item) => !item.found).map((item) => item.name);
      if (listed.length > 1) missing.push(...listed.filter((name) => name !== file));
      const found = others.filter((item) => item.found).length;
      const remaining = found === 2 ? " The other files in the folder are still there."
        : found === 1 ? " The other file in the folder is still there."
        : !Array.isArray(data.folderFiles) && !missing.length ? " The other files in the folder are still there." : "";
      const alsoMissing = missing.length ? ` ${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} also missing.` : "";
      copy = file === BOARD_FILES[0] ? `The tickets are in that file. It may have been renamed, moved or deleted.${remaining}${alsoMissing} Nothing was changed.`
        : file === BOARD_FILES[1] ? "The columns, people and labels are in that file. It may have been renamed, moved or deleted. Nothing was changed."
        : "The record of changes is in that file. It may have been renamed, moved or deleted. Nothing was changed.";
      if (file !== BOARD_FILES[0] && alsoMissing) copy = `${copy.replace(" Nothing was changed.", "")}${alsoMissing} Nothing was changed.`;
      line = null;
    } else if (/at least (?:one board column|1 column)|found none|no columns/i.test(message)) {
      title = `${file} has no columns`;
      copy = file === BOARD_FILES[1] ? "A board needs at least one column. Add one in KANBAN-CONFIG.md and try again. Nothing was changed."
        : "A board needs at least one, a heading such as ## Next. Correct the file in a text editor and try again. Nothing was changed.";
      help = true;
    } else if (/maximum of 10 columns|between 1 and 10 columns/i.test(message)) {
      title = "This board has too many columns";
      copy = "A board can have up to 10 columns. Remove any extra columns and try again. Nothing was changed.";
    } else if (/columns do not match|column .* does not match|must be named/i.test(message)) {
      title = "The columns in the two files do not match";
      copy = "BOARD.md and KANBAN-CONFIG.md must list the same columns in the same order, with the same names. Correct them and try again. Nothing was changed.";
    } else if (/expected five board columns/i.test(message)) {
      copy = "The columns in BOARD.md do not match the board format. Keep all five headings, or add a column marker to each heading. Correct the file and try again. Nothing was changed.";
      help = true;
    } else if (/custom board columns must include/i.test(message)) {
      copy = "Every column heading in BOARD.md needs its own column marker. Add the missing markers and try again. Nothing was changed.";
      help = true;
    } else if (/duplicate board column id|duplicate column id/i.test(message)) {
      copy = "Two columns use the same ID. Give one a different ID in BOARD.md and KANBAN-CONFIG.md and try again. Nothing was changed.";
    } else if (/invalid (?:board )?column id/i.test(message)) {
      copy = "A column ID must start with a letter or number and use only lower-case letters, numbers and hyphens. Correct it and try again. Nothing was changed.";
    } else if (/column names/i.test(message)) {
      copy = "Column names must be different, not empty, and no longer than 40 characters. Use ordinary text. Nothing was changed.";
    } else if (/duplicate card id/i.test(message)) {
      copy = `Two tickets use ${ticket || "the same number"}. Give one a new ticket number. Nothing was changed.`;
      if (ticket) {
        const occurrences = lines.flatMap((item, index) => new RegExp(`^- \\[[ xX]\\] ${ticket} — `).test(item) ? [index + 1] : []);
        line = occurrences[1] || occurrences[0] || line;
      }
    } else if (data.code === "duplicate-detail" || /duplicate .* detail/i.test(message)) {
      const field = data.field || message.match(/duplicate ([^ ]+) detail/i)?.[1] || "field";
      copy = `${ticket || "This ticket"} has two ${field === "description" ? "descriptions" : field === "assignee" ? "people listed" : "diagram picture settings"}. Keep one of them and try again. Nothing was changed.`;
    } else if (/must use \[x\]|must use \[ \]/i.test(message)) {
      copy = `${ticket || "This ticket"} has the wrong box for its column. Use [x] only in Done and [ ] in every other column. Nothing was changed.`;
      if (ticket) locate(new RegExp(`\\b${ticket}\\b`));
    } else if (/missing label configuration/i.test(message)) {
      const reference = data.reference || message.match(/configuration:\s*([^.,]+)/i)?.[1];
      copy = `${ticket || "A ticket"} uses ${reference ? `the label ${reference}, which` : "a label that"} is not in KANBAN-CONFIG.md. Add it there or choose one that already exists. Nothing was changed.`;
      if (ticket) locate(new RegExp(`\\b${ticket}\\b`));
    } else if (/missing person configuration/i.test(message)) {
      const reference = data.reference || message.match(/configuration:\s*([^.,]+)/i)?.[1];
      copy = `${ticket || "A ticket"} names ${reference ? `the person ${reference}, who` : "a person who"} is not in KANBAN-CONFIG.md. Add them there or choose someone who is already listed. Nothing was changed.`;
      if (ticket) {
        locate(new RegExp(`\\b${ticket}\\b`));
        const start = line ? line - 1 : 0;
        const field = lines.findIndex((item, index) => index > start && /^\s{4}- \*\*Assignee:\*\*/i.test(item)
          && (!reference || item.includes(reference)));
        if (field >= 0) line = field + 1;
      }
    } else if (/four spaces|detail indentation/i.test(message)) {
      copy = `This line${ticket ? ` belongs to ${ticket} and` : ""} needs four spaces in front of it. Correct it in a text editor and try again. Nothing was changed.`;
      help = true;
    } else if (/six spaces|description-continuation/i.test(message)) {
      copy = `This line${ticket ? ` belongs to ${ticket} and` : ""} needs six spaces in front of it to continue the description. Correct it and try again. Nothing was changed.`;
      help = true;
    } else if (/must stay on one physical line|multiline/i.test(message)) {
      copy = `This line${ticket ? ` belongs to ${ticket} and` : ""} must stay on one line. Put all of it after the field name and try again. Nothing was changed.`;
      help = true;
    } else if (/invalid card format|unable to parse card|unsupported content/i.test(message)) {
      copy = "This ticket line is not written in the board format. Check its number, title, priority and label, then try again. Nothing was changed.";
      help = true;
    } else if (/mixed line endings/i.test(message)) {
      copy = "It mixes two kinds of line endings. Use Tidy the file to make them match. Nothing was changed.";
    } else if (/separated by exactly one blank/i.test(message)) {
      const ids = message.match(/\bAO-\d{3,}\b/g);
      copy = ids?.length > 1 ? `There is no empty line between ${ids[0]} and ${ids[1]}. Use Tidy the file, then try again. Nothing was changed.`
        : "Leave exactly one empty line between tickets. Use Tidy the file, then try again. Nothing was changed.";
      if (ids?.length > 1) line = lines.findIndex((item) => item.includes(`] ${ids[1]} — `)) + 1 || line;
    } else if (/canonical formatting/i.test(message)) {
      copy = "Some spacing in BOARD.md does not match the board format. Use Tidy the file to put it right. Nothing was changed.";
    } else if (data.code === "unsupported-bundle-version" || /unsupported-bundle-version|bundle format .*not supported/i.test(message)) {
      title = `${file} uses a newer version`;
      copy = "This version of LedgerBoard cannot open that file. Open it with a newer version of LedgerBoard. Nothing was changed.";
      canRepair = false;
    } else if (/bundle version must/i.test(message)) {
      copy = "The version in KANBAN-CONFIG.md must be a positive whole number. Correct it and try again. Nothing was changed.";
    } else if (/does not declare a bundle version/i.test(message)) {
      copy = "The settings file is from an older version and can be updated. Nothing was changed.";
    } else if (/requires a previewed|older version and must/i.test(message)) {
      copy = "The settings file is from an older version and must be updated before settings can be saved. Nothing was changed.";
    } else if (/uses the legacy "customers"/i.test(message)) {
      copy = "The settings file uses an older name for labels. It can be updated without changing their IDs. Nothing was changed.";
    } else if (/omits canonical people or column defaults/i.test(message)) {
      copy = "The settings file is missing the usual people or columns. They can be added without changing their IDs. Nothing was changed.";
    } else if (/fenced json|syntaxerror|json|double-quoted|expected property|unexpected token/i.test(message) && file === BOARD_FILES[1]) {
      copy = data.code === "missing-config-comma" ? "A comma is missing at the end of this line. Add it and try again. Nothing was changed."
        : "The columns, people and labels of the board are in that file. Correct it in a text editor and try again. Nothing was changed.";
      const json = message.match(/\bline (\d+) column (\d+)\b/i);
      if (json && typeof source === "string" && !Number.isInteger(data.line)) {
        const fence = source.match(/^```json[^\S\n]*\r?$/im);
        if (fence) line = source.slice(0, fence.index + fence[0].length).split(/\r?\n/).length + Number(json[1]);
      }
      if (json && !Number.isInteger(data.line) && data.code !== "missing-config-comma" && /expected .*[,]|expected .*after property value/i.test(message)) {
        const rawLine = Number(json[1]);
        const column = Number(json[2]);
        if (rawLine > 1 && line && line > 1 && lines[line - 1]?.slice(0, column - 1).trim() === "") {
          line -= 1;
          copy = "A comma is missing at the end of this line. Add it and try again. Nothing was changed.";
        }
      }
    } else if (/cannot contain both|legacy "customers"/i.test(message)) {
      copy = "The file lists labels twice, under both entities and customers. Keep one list and its IDs, then try again. Nothing was changed.";
    } else if (/configuration requires|kanban configuration must/i.test(message)) {
      copy = /people array/i.test(message) ? "KANBAN-CONFIG.md needs a list of people. Add it there, even if it is empty, and try again. Nothing was changed."
        : "KANBAN-CONFIG.md is missing a setting the board needs. Check workspace.name, entities for labels, people and columns, then try again. Nothing was changed.";
    } else if (/ticket references missing (label|person)/i.test(message)) {
      const reference = message.match(/missing (label|person) "([^"]+)"/i);
      if (reference) {
        file = BOARD_FILES[1];
        line = null;
        copy = `The ${reference[1]} ${reference[2]} is missing. Nothing was changed.`;
      }
    } else if (/duplicate label name/i.test(message)) {
      copy = "Two labels have the same name. Give one a different name and keep their IDs unchanged so tickets still point to the right label. Nothing was changed.";
    } else if (/label id .*used by more than one|duplicate .* id/i.test(message)) {
      copy = "Two entries in KANBAN-CONFIG.md use the same ID. Give one a different ID and update any tickets that use it. Nothing was changed.";
    } else if (/label names cannot be blank|invalid name/i.test(message)) {
      copy = "A name in KANBAN-CONFIG.md is missing. Give that label or person a name and try again. Nothing was changed.";
    } else if (/invalid .* entry|invalid .* id/i.test(message)) {
      copy = "An entry in KANBAN-CONFIG.md has an invalid ID or is not written correctly. Use lower-case letters, numbers and hyphens for IDs. Nothing was changed.";
    } else if (/invalid color/i.test(message)) {
      copy = "A colour in KANBAN-CONFIG.md is not valid. Use a six-digit colour such as #7257b5 and try again. Nothing was changed.";
    } else if (/history (?:event|json)|invalid history/i.test(message)) {
      file = BOARD_FILES[2];
      title = `${file} has a mistake`;
      copy = "A row in the history cannot be read. Correct that row in a text editor and try again. Nothing was changed.";
    } else if (data.code === "folder-not-found" || /notfound|not found|cannot be found/i.test(message) && /folder|directory/i.test(message)) {
      title = data.folderName ? `${data.folderName} cannot be found` : "This folder cannot be found";
      copy = "The folder may have been renamed, moved or deleted, or its drive is not connected. Nothing was changed.";
    } else if (/cannot read|could not read|notreadable|not readable/i.test(message)) {
      title = `${file} could not be read`;
      copy = "Check that the file is still there and that you can read it, then try again. Nothing was changed.";
    } else if (data.code === "permission" || /permission|notallowed|reauthori/i.test(message)) {
      title = `Open ${data.folderName || "this project"} again`;
      copy = `After a restart, your browser asks before a site may use a folder.${data.denied ? " Your browser did not allow it. Nothing was changed." : ""}`;
    }
    if (line && !text && lines[line - 1] !== undefined) text = lines[line - 1];
    if (line && title === `${file} has a mistake`) title = `${file} has a mistake in line ${line}`;
    return { title, copy, file, line, text, help, technical: message, canNormalize: Boolean(data.canNormalize), canRepair, ticket };
  }

  function planBundleSave(request) {
    try {
      return planBundleSaveUnchecked(request);
    } catch (error) {
      if (error instanceof storage.BundleStorageError) throw error;
      throw new storage.BundleStorageError(
        error instanceof Error ? error.message : "The board files could not be saved.",
        "validation-error",
      );
    }
  }

  function planBundleSaveUnchecked({
    current,
    base,
    nextBoardSource,
    nextConfigSource,
    saveBoard,
    saveConfig,
    duplicateSources,
    reorderedCardIds,
    recovery = null,
    at,
  }) {
    const eventTimestamp = recovery?.eventTimestamp || at;
    if (!eventTimestamp) {
      throw new TypeError("Saving a board requires the time of the change.");
    }
    storage.assertSaveBase(current, base, recovery);
    if (!saveBoard && duplicateSources && Object.keys(duplicateSources).length > 0) {
      throw new Error("Duplicate source metadata requires a board save.");
    }
    if (!saveBoard && reorderedCardIds?.length) {
      throw new Error("Reordered ticket metadata requires a board save.");
    }

    const baseValidation = validateBundleSources(
      base.boardSource,
      base.configSource,
      base.historySource,
    );
    if (saveConfig && baseValidation.requiresMigration) {
      throw new Error(
        "KANBAN-CONFIG.md is from an older version and must be updated before settings can be saved. "
          + "See the repair first.",
      );
    }

    const boardSource = saveBoard ? nextBoardSource : base.boardSource;
    const configSource = saveConfig ? nextConfigSource : base.configSource;
    const events = saveBoard
      ? diffBoardEvents(
        parseBoard(base.boardSource),
        parseBoard(boardSource),
        eventTimestamp,
        duplicateSources,
        undefined,
        reorderedCardIds,
      )
      : [];
    const historySource = appendHistory(base.historySource, events);
    const next = { boardSource, configSource, historySource };
    validateBundleSources(next.boardSource, next.configSource, next.historySource);

    const changedFiles = storage.BUNDLE_FILES.filter(
      (fileName) => storage.bundleSource(base, fileName) !== storage.bundleSource(next, fileName),
    );
    return { bundle: next, events, changedFiles };
  }

  function sameMergeValue(left, right) {
    if (left === right) return true;
    if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
    if (Array.isArray(left) || Array.isArray(right)) {
      return Array.isArray(left) && Array.isArray(right) && left.length === right.length
        && left.every((value, index) => sameMergeValue(value, right[index]));
    }
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length
      && keys.every((key) => Object.hasOwn(right, key) && sameMergeValue(left[key], right[key]));
  }

  function historyKey(value) {
    if (Array.isArray(value)) return `[${value.map(historyKey).join(",")}]`;
    if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${historyKey(value[key])}`).join(",")}}`;
    return JSON.stringify(value);
  }

  function projectHistory(external, local, base) {
    const newline = external.includes("\r\n") ? "\r\n" : "\n";
    const rows = (source) => source.split(/\r?\n/).flatMap((line) => {
      const match = line.match(/^ {4}(\{.*\})$/);
      return match ? [{ line, event: JSON.parse(match[1]) }] : [];
    });
    const remote = rows(external).map(({ event }) => historyKey(event));
    const known = new Set(remote);
    const original = rows(base || "").map(({ event }) => historyKey(event));
    if (original.some((key) => !known.has(key))) for (const key of original) known.add(key);
    const append = [];
    for (const { line, event } of rows(local)) {
      const key = historyKey(event);
      if (known.has(key)) continue;
      known.add(key);
      append.push(line);
    }
    if (!append.length) return external;
    const separator = external && !external.endsWith("\n") ? newline : "";
    return `${external}${separator}${append.join(newline)}${newline}`;
  }

  function mergeBundlesMatch(left, right) {
    return storage.BUNDLE_FILES.every((name) => storage.bundleSource(left, name) === storage.bundleSource(right, name));
  }

  function mergeChoice(resolutions, conflict, fallback) {
    const choice = resolutions?.[conflict.id];
    if (typeof choice === "object" && choice?.choice === "combine"
      && conflict.kind === "field" && conflict.field === "description" && typeof choice.value === "string") {
      return { selected: true, value: choice.value };
    }
    if (choice === "mine" || choice === "local") return { selected: true, value: conflict.local };
    if (choice === "external" || choice === "on-disk") return { selected: true, value: conflict.external };
    if (conflict.kind === "delete-edit" && (choice === "keep-edited" || choice === "delete")) {
      return { selected: true, value: choice === "delete" ? null : conflict.local ?? conflict.external };
    }
    if (conflict.kind === "id-collision" && (choice === "keep-both" || choice?.choice === "keep-both")) {
      return { selected: true, value: conflict.external };
    }
    return { selected: false, value: fallback };
  }

  function mergeField(base, local, external, conflict, resolutions, conflicts) {
    if (sameMergeValue(local, external) || sameMergeValue(base, local)) return external;
    if (sameMergeValue(base, external)) return local;
    const decision = mergeChoice(resolutions, conflict, external);
    if (!decision.selected) conflicts.push(conflict);
    return decision.value;
  }

  function ticketConflict(ticketId, field, base, local, external, kind = "field") {
    const title = field === "title" && typeof base === "string" && base ? base
      : local?.title || external?.title || base?.title || ticketId;
    const column = local?.columnId || external?.columnId || base?.columnId || null;
    return {
      id: `ticket:${ticketId}:${field}`,
      scope: "ticket",
      kind,
      ticketId,
      title,
      column,
      field,
      base,
      local,
      external,
    };
  }

  function fieldQuestion(value) {
    return Boolean(value?.id && (value.scope === "ticket" || value.scope === "config")
      && (value.kind === "field" || value.kind === "delete-edit" || value.kind === "id-collision")
      && !(value.scope === "ticket" && (value.field === "order" || value.kind === "id-collision")));
  }

  function boardQuestions(values = {}) {
    if (Array.isArray(values)) values = Object.fromEntries(values.map((value) => [value.id, value]));
    return Object.fromEntries(Object.entries(values).filter(([, value]) => fieldQuestion(value)));
  }

  function questionPath(field) {
    if (UNSAFE_CONFIG.test(field)) throw new Error("This settings field cannot be changed.");
    return field.split(".");
  }

  function configQuestionValue(config, path) {
    let value = config;
    for (const part of path) {
      if (Array.isArray(value)) value = value.find((item) => item.id === part);
      else value = value && Object.hasOwn(value, part) ? value[part] : undefined;
    }
    return value ?? null;
  }

  function questionValue(bundle, question) {
    if (question.scope === "config") {
      const config = bundle.config || parseConfigJson(bundle.configSource);
      if (question.field.endsWith(".order")) {
        return configQuestionValue(config, questionPath(question.field.slice(0, -6)))?.map((item) => item.id) ?? [];
      }
      if (question.kind === "id-collision" || question.kind === "delete-edit") {
        return configQuestionValue(config, questionPath(question.field));
      }
      return configQuestionValue(config, questionPath(question.field));
    }
    const board = bundle.board || parseBoard(bundle.boardSource);
    const found = findCard(board, question.ticketId);
    return found ? question.field === "column" ? found.column.id : ticketField(found.card, question.field) : null;
  }

  function ticketField(card, field) {
    if (field === "ticket") return card;
    if (field === "column") return card.columnId;
    if (field === "details") return unknownCardDetails(card);
    if (["description", "assignee", "diagramPicture"].includes(field)) return card.detailValues[field] || "";
    return card[field] ?? null;
  }

  const ENTRY_LISTS = { column: "columns", area: "entities", assignee: "people" };

  function usedEntries(cards, questions = []) {
    const used = { columns: new Set(), entities: new Set(), people: new Set() };
    const add = (card) => {
      if (!card) return;
      used.columns.add(card.columnId);
      used.entities.add(card.area);
      if (card.detailValues?.assignee) used.people.add(card.detailValues.assignee);
    };
    cards.forEach(add);
    for (const question of questions) {
      if (question.scope !== "ticket") continue;
      if (question.field === "ticket") { add(question.local); add(question.external); }
      const list = ENTRY_LISTS[question.field];
      if (list) for (const value of [question.local, question.external]) if (value) used[list].add(value);
    }
    return used;
  }

  function restoreEntries(entries, source, needed) {
    const result = [...entries];
    for (const [index, entry] of source.entries()) {
      if (!needed.has(entry.id) || result.some((item) => item.id === entry.id)) continue;
      const previous = source.slice(0, index).findLast((item) => result.some((other) => other.id === item.id));
      result.splice(previous ? result.findIndex((item) => item.id === previous.id) + 1 : 0, 0, entry);
    }
    return result;
  }

  function separateNames(entries, external, limit = 0) {
    const theirs = new Map(external.map((entry) => [entry.id, entry.name]));
    const names = new Set();
    const assigned = new Map();
    const key = (name) => name.trim().toLocaleLowerCase();
    const ordered = [...entries].sort((left, right) => Number(theirs.get(right.id) === right.name) - Number(theirs.get(left.id) === left.name));
    for (const entry of ordered) {
      let name = entry.name;
      for (let count = 2; names.has(key(name)); count++) {
        const suffix = ` ${count}`;
        const room = limit ? limit - suffix.length : entry.name.length;
        name = `${entry.name.slice(0, room)}${suffix}`;
      }
      names.add(key(name));
      assigned.set(entry.id, name);
    }
    return entries.map((entry) => assigned.get(entry.id) === entry.name ? entry : { ...entry, name: assigned.get(entry.id) });
  }

  function completeBundle(bundle, ...others) {
    const config = parseConfig(bundle.configSource);
    const board = parseBoard(bundle.boardSource);
    const used = usedEntries(board.columns.flatMap((column) => column.cards));
    // The three files travel separately; a reference may arrive before its directory entry.
    const plain = (ids) => [...ids].map((id) => ({ id, name: id, color: "#7257b5" }));
    const spare = { columns: board.columns.map((column) => ({ id: column.id, name: column.label })), entities: plain(used.entities), people: plain(used.people) };
    const complete = { ...parseConfigJson(bundle.configSource) };
    const entriesOf = (other, list) => {
      const source = parseConfigJson(other.configSource);
      return source[list] || (list === "entities" ? source.customers : null) || [];
    };
    let changed = false;
    for (const list of Object.values(ENTRY_LISTS)) {
      let entries = config[list];
      const known = new Set(entries.map((entry) => entry.id));
      const missing = new Set([...used[list]].filter((id) => !known.has(id)));
      if (!missing.size) continue;
      for (const other of others) {
        entries = restoreEntries(entries, entriesOf(other, list), missing);
        if ([...missing].every((id) => entries.some((entry) => entry.id === id))) break;
      }
      entries = restoreEntries(entries, spare[list], missing);
      if (entries.length === config[list].length) continue;
      const key = list === "entities" && !Array.isArray(complete.entities) && Array.isArray(complete.customers) ? "customers" : list;
      complete[key] = list === "people" ? entries : separateNames(entries, config[list], list === "columns" ? MAX_COLUMN_NAME_LENGTH : 0);
      changed = true;
    }
    const columns = changed ? complete.columns || config.columns : config.columns;
    const aligned = sameMergeValue(board.columns.map((column) => [column.id, column.label]), columns.map((column) => [column.id, column.name]));
    if (!changed && aligned) return bundle;
    return { ...bundle, configSource: changed ? serializeMergeConfig(bundle.configSource, complete) : bundle.configSource,
      boardSource: aligned ? bundle.boardSource : serializeBoard(reconfigureColumns(board, columns)) };
  }

  function setConfigQuestion(config, field, value) {
    if (field.endsWith(".order")) {
      const directory = configQuestionValue(config, questionPath(field.slice(0, -6)));
      if (Array.isArray(directory) && Array.isArray(value)) {
        const priority = new Map(value.map((id, index) => [id, index]));
        directory.sort((left, right) => (priority.get(left.id) ?? Infinity) - (priority.get(right.id) ?? Infinity));
      }
      return;
    }
    const parts = questionPath(field);
    const key = parts.pop();
    let parent = config;
    for (const part of parts) {
      parent = Array.isArray(parent) ? parent.find((item) => item.id === part)
        : parent && Object.hasOwn(parent, part) ? parent[part] : undefined;
      if (!parent) return;
    }
    if (Array.isArray(parent)) {
      const index = parent.findIndex((item) => item.id === key);
      if (value === null || value === undefined) { if (index >= 0) parent.splice(index, 1); }
      else if (index >= 0) parent.splice(index, 1, value);
      else parent.push(value);
    } else if (value === null || value === undefined) delete parent[key];
    else parent[key] = value;
  }

  function setTicketQuestion(board, question, value) {
    const found = findCard(board, question.ticketId);
    if (question.field === "ticket") {
      if (value) value = { ...value, detailValues: { ...value.detailValues }, rawDetailLines: [...value.rawDetailLines] };
      if (!value) {
        if (found) found.column.cards.splice(found.cardIndex, 1);
      } else if (found) {
        if (found.column.id === value.columnId) found.column.cards.splice(found.cardIndex, 1, value);
        else {
          const target = board.columns.find((item) => item.id === value.columnId);
          if (!target) return;
          found.column.cards.splice(found.cardIndex, 1);
          target.cards.push(value);
        }
      } else {
        const column = board.columns.find((item) => item.id === value.columnId);
        if (!column) return;
        const order = (question.position || []).filter((id) => column.cards.some((card) => card.id === id));
        const index = question.position?.indexOf(question.ticketId) ?? -1;
        const next = index < 0 ? -1 : order.findIndex((id) => question.position.indexOf(id) > index);
        const previous = index < 0 ? null : order.findLast((id) => question.position.indexOf(id) < index);
        const at = next >= 0 ? column.cards.findIndex((card) => card.id === order[next])
          : previous ? column.cards.findIndex((card) => card.id === previous) + 1 : column.cards.length;
        column.cards.splice(at, 0, value);
      }
      return;
    }
    if (!found) return;
    const card = found.card;
    if (question.field === "column") {
      if (value) moveCard(board, question.ticketId, value);
    } else if (question.field === "details") {
      card.rawDetailLines = [...card.rawDetailLines.filter((line) => {
        const match = line.match(DETAIL_PATTERN);
        return Boolean(match && DETAIL_KEY_BY_LABEL.has(match[1].trim().toLowerCase()));
      }), ...(Array.isArray(value) ? value : [])];
    } else if (["description", "assignee", "diagramPicture"].includes(question.field)) {
      if (question.field === "diagramPicture" && !value) delete card.detailValues[question.field];
      else card.detailValues[question.field] = value ?? "";
    } else card[question.field] = value;
  }

  function applyBoardQuestions(bundle, values, side = "local", received = bundle) {
    const questions = Object.values(boardQuestions(values));
    if (!questions.length) return bundle;
    let board;
    let config;
    let boardChanged = false;
    let configChanged = false;
    const picked = questions.map((question) => {
      const value = typeof side === "object" && side ? side[question.id] : question[side];
      return { ...question, local: value, external: value };
    }).filter((question) => question.local !== undefined);
    const current = parseConfigJson(bundle.configSource);
    const source = parseConfigJson(received.configSource);
    const needed = usedEntries(parseBoard(bundle.boardSource).columns.flatMap((column) => column.cards), picked);
    for (const list of Object.values(ENTRY_LISTS)) {
      const entries = restoreEntries(current[list], source[list] || [], needed[list]);
      if (entries.length === current[list].length) continue;
      config ||= parseConfigJson(bundle.configSource);
      config[list] = list === "people" ? entries : separateNames(entries, source[list] || [], list === "columns" ? MAX_COLUMN_NAME_LENGTH : 0);
      configChanged = true;
    }
    if (configChanged) board = reconfigureColumns(parseBoard(bundle.boardSource), config.columns);
    for (const question of questions) {
      const value = typeof side === "object" && side ? side[question.id] : question[side];
      if (value === undefined || sameMergeValue(questionValue(bundle, question), value)) continue;
      if (question.scope === "config") {
        config ||= parseConfigJson(bundle.configSource);
        setConfigQuestion(config, question.field, value);
        for (const list of ["columns", "entities"]) config[list] = separateNames(config[list], source[list] || [], list === "columns" ? MAX_COLUMN_NAME_LENGTH : 0);
        configChanged = true;
      } else {
        board ||= parseBoard(bundle.boardSource);
        setTicketQuestion(board, question, value);
        boardChanged = true;
      }
    }
    let boardSource = bundle.boardSource;
    let configSource = bundle.configSource;
    if (configChanged) configSource = serializeMergeConfig(configSource, config);
    if (configChanged && config.columns) {
      board = reconfigureColumns(board || parseBoard(boardSource), config.columns);
      boardChanged = true;
    }
    if (boardChanged) boardSource = serializeBoard(board);
    return boardChanged || configChanged ? { ...bundle, boardSource, configSource } : bundle;
  }

  function joinGoneTickets(questions, bundle, there) {
    const here = boardCardMap(parseBoard(bundle.boardSource));
    const theirs = boardCardMap(parseBoard(there.boardSource));
    for (const [id, question] of Object.entries(questions)) {
      if (question.scope === "config") {
        const path = questionPath(question.field);
        if (path.length === 3 && [bundle, there].some((side) => configQuestionValue(parseConfigJson(side.configSource), path.slice(0, 2)) === null)) delete questions[id];
        continue;
      }
      const mine = here.get(question.ticketId);
      const other = theirs.get(question.ticketId);
      if (!mine && !other) { delete questions[id]; continue; }
      if (question.field === "ticket") {
        if (mine && other) continue;
        question.deleted = mine ? "there" : "here";
        question.local = mine?.card ?? null;
        question.external = other?.card ?? null;
        continue;
      }
      if (mine && other) continue;
      delete questions[id];
      const joined = ticketConflict(question.ticketId, "ticket", null, mine?.card ?? null, other?.card ?? null, "delete-edit");
      const board = parseBoard(mine ? bundle.boardSource : there.boardSource);
      questions[joined.id] ||= { ...joined, title: question.title, deleted: mine ? "there" : "here",
        position: board.columns.find((column) => column.id === (mine ?? other).card.columnId).cards.map((card) => card.id),
        localChanged: question.localChanged, remoteChanged: question.remoteChanged };
    }
  }

  function reconcileBoardQuestions({ bundle, external, received = external, conflicts = [], pending = {}, incoming = false, when = {} }) {
    const questions = { ...boardQuestions(pending) };
    for (const conflict of conflicts) {
      if (!fieldQuestion(conflict)) continue;
      if (conflict.scope === "ticket" && conflict.field === "ticket") {
        for (const [id, item] of Object.entries(questions)) if (item.scope === "ticket" && item.ticketId === conflict.ticketId && item.field !== "ticket") delete questions[id];
      }
      if (questions[conflict.id]) continue;
      questions[conflict.id] = { ...conflict, local: conflict.local, external: conflict.external, ...when };
    }
    const there = incoming ? external : received;
    if (there) joinGoneTickets(questions, bundle, there);
    for (const [id, question] of Object.entries(questions)) {
      const mine = questionValue(bundle, question);
      const theirs = incoming && external ? questionValue(external, question) : question.external;
      if (sameMergeValue(mine, theirs)) { delete questions[id]; continue; }
      const next = { ...question, local: mine, external: theirs };
      if (question.kind === "delete-edit" && question.scope === "ticket") {
        next.deleted = mine === null ? "here" : theirs === null ? "there" : question.deleted;
      }
      if (when.localChanged && !sameMergeValue(question.local, mine)) next.localChanged = when.localChanged;
      if (when.remoteChanged && !sameMergeValue(question.external, theirs)) next.remoteChanged = when.remoteChanged;
      questions[id] = next;
    }
    const projected = applyBoardQuestions(bundle, questions, "local", there || bundle);
    return { bundle: projected, questions };
  }

  function fileNumbers(base, local, external, renames) {
    if (!Object.keys(renames).length) return { numbers: {}, base, local };
    const board = parseBoard(local.boardSource);
    const there = parseBoard(external.boardSource);
    const numbers = {};
    for (const [id, next] of Object.entries(renames)) {
      if (id === next) continue;
      const from = findCard(board, id);
      const to = findCard(board, next);
      const theirs = findCard(there, id);
      const assigned = findCard(there, next);
      if (from && to) {
        if (theirs && !sameMergeValue(from.card, theirs.card) && assigned) {
          if (!sameMergeValue({ ...from.card, id: next }, assigned.card) && sameMergeValue(to.card, assigned.card)) to.column.cards[to.cardIndex] = { ...from.card, id: next };
          from.column.cards[from.cardIndex] = theirs.card;
          numbers[id] = next;
        } else if (!theirs && sameMergeValue({ ...from.card, id: next }, to.card)) {
          from.column.cards.splice(from.cardIndex, 1);
          numbers[id] = next;
        }
      } else if (from && (!theirs || !sameMergeValue(from.card, theirs.card))) {
        from.card.id = next;
        numbers[id] = next;
        if (theirs) {
          const column = board.columns.find((item) => item.id === theirs.column.id);
          if (column) column.cards.splice(Math.min(theirs.cardIndex, column.cards.length), 0, theirs.card);
        }
      } else if (!from && to) numbers[id] = next;
      if (assigned && !findCard(parseBoard(base.boardSource), next)) {
        const question = { ...ticketConflict(next, "ticket", undefined, assigned.card, undefined, "delete-edit"),
          position: assigned.column.cards.map((card) => card.id) };
        base = applyBoardQuestions(base, { [question.id]: question }, "local");
      }
    }
    const source = serializeBoard(board);
    return { numbers, base, local: source === local.boardSource ? local
      : { ...local, boardSource: source, historySource: renumberHistory(local.historySource, numbers, base.historySource) } };
  }

  function reconcileFileBundle({ base, local, external, pending = {}, conflicts = [], resolutions = {}, renames = {}, when = {} }) {
    const numbered = fileNumbers(base, local, external, renames);
    local = numbered.local;
    pending = renumberBoardQuestions(pending, numbered.numbers);
    const known = { ...boardQuestions(pending), ...boardQuestions(conflicts) };
    for (const id of Object.keys(resolutions)) delete known[id];
    const unsafe = {};
    for (const [id, question] of Object.entries(known)) if (question.scope === "config" && UNSAFE_CONFIG.test(question.field)) {
      unsafe[id] = question;
      delete known[id];
    }
    const merged = mergeBoardBundles({ base: numbered.base, local, external, resolutions, keepNewTickets: true, project: true, pending: known, strictExternal: true });
    if (merged.conflicts.some((conflict) => conflict.kind === "bundle-invalid")) {
      return { base, bundle: local, questions: known, conflicts: [...merged.conflicts, ...Object.values(unsafe)], changes: [] };
    }
    for (const question of conflicts.filter(fieldQuestion)) if (known[question.id]) {
      const value = questionValue(local, question);
      merged.bundle = applyBoardQuestions(merged.bundle, { [question.id]: question }, { [question.id]: value }, external);
    }
    const open = reconcileBoardQuestions({ bundle: merged.bundle, external, conflicts: merged.conflicts, pending: known,
      incoming: true, when });
    const numbers = { ...numbered.numbers, ...merged.renames };
    return { base: external, bundle: open.bundle, questions: open.questions,
      conflicts: [...Object.values(open.questions), ...Object.values(unsafe), ...[...conflicts, ...merged.conflicts].filter((conflict) => !fieldQuestion(conflict))],
      changes: merged.changes, ...(Object.keys(numbers).length ? { renames: numbers } : {}) };
  }

  function chooseBoardQuestions(bundle, values, choices, received = bundle) {
    const questions = boardQuestions(values);
    const selected = {};
    const remaining = { ...questions };
    for (const [id, question] of Object.entries(questions)) {
      const choice = typeof choices === "string" ? choices : choices[id];
      if (!choice) continue;
      if (choice === "mine" || choice === "local" || choice === "keep") selected[id] = questionValue(bundle, question);
      else if (choice === "other" || choice === "external" || choice === "delete") selected[id] = question.external;
      else if (choice === "both" && question.field === "description") selected[id] = [questionValue(bundle, question), question.external].filter(Boolean).join("\n\n");
      else continue;
      delete remaining[id];
    }
    return { bundle: applyBoardQuestions(bundle, questions, selected, received), questions: remaining };
  }

  function renumberBoardQuestions(values, numbers) {
    if (!Object.keys(numbers).length) return boardQuestions(values);
    const follow = (id) => numbers[id] ?? id;
    const card = (value) => value?.id && numbers[value.id] ? { ...value, id: numbers[value.id] } : value;
    return Object.fromEntries(Object.values(boardQuestions(values)).map((question) => {
      if (question.scope !== "ticket" || !Object.hasOwn(numbers, question.ticketId)) return [question.id, question];
      const ticketId = follow(question.ticketId);
      const id = `ticket:${ticketId}:${question.field}`;
      const value = (item) => question.field === "ticket" ? card(item) : item;
      return [id, { ...question, id, ticketId, base: value(question.base), local: value(question.local), external: value(question.external),
        ...(question.position ? { position: question.position.map(follow) } : {}) }];
    }));
  }

  function configConflict(path, base, local, external, conflicts, resolutions) {
    const conflict = { id: `config:${path}`, scope: "config", kind: "field", field: path, base, local, external };
    return mergeField(base, local, external, conflict, resolutions, conflicts);
  }

  function isNamePath(path) {
    return /^(?:workspace\.(?:name|boardTitle)|(?:columns|entities|people)\.[^.]+\.name)$/.test(path);
  }

  function mergeObject(base, local, external, path, conflicts, resolutions) {
    if (sameMergeValue(local, external) || sameMergeValue(base, local)) return external;
    if (sameMergeValue(base, external)) return local;
    const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(external)]);
    const result = { ...external };
    for (const key of keys) {
      const nextPath = path ? `${path}.${key}` : key;
      const before = base[key];
      const here = local[key];
      const there = external[key];
      if (["entities", "people", "columns"].includes(nextPath)
        && Array.isArray(before) && Array.isArray(here) && Array.isArray(there)) {
        result[key] = mergeDirectory(before, here, there, nextPath, conflicts, resolutions);
      } else if (isMergeObject(before) && isMergeObject(here) && isMergeObject(there)) {
        result[key] = mergeObject(before, here, there, nextPath, conflicts, resolutions);
      } else if (!isNamePath(nextPath)) {
        const value = sameMergeValue(before, here) ? there : here;
        if (value === undefined) delete result[key];
        else result[key] = value;
      } else {
        const value = configConflict(nextPath, before, here, there, conflicts, resolutions);
        if (value === undefined) delete result[key];
        else result[key] = value;
      }
    }
    return result;
  }

  function isMergeObject(value) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
  }

  function mergeDirectory(base, local, external, path, conflicts, resolutions) {
    const before = new Map(base.map((entry) => [entry.id, entry]));
    const here = new Map(local.map((entry) => [entry.id, entry]));
    const there = new Map(external.map((entry) => [entry.id, entry]));
    const chosen = new Map();
    for (const id of new Set([...before.keys(), ...here.keys(), ...there.keys()])) {
      const old = before.get(id);
      const mine = here.get(id);
      const theirs = there.get(id);
      if (mine && theirs) {
        chosen.set(id, mergeObject(old ?? {}, mine, theirs, `${path}.${id}`, conflicts, resolutions));
      } else {
        const remaining = mine || theirs;
        if (remaining && (!old || !sameMergeValue(old, remaining))) chosen.set(id, remaining);
      }
    }
    const order = mergeOrder(base.map((entry) => entry.id), local.map((entry) => entry.id),
      external.map((entry) => entry.id), new Set(chosen.keys()));
    const ids = order.conflict ? [...new Set([...local, ...external, ...base].map((entry) => entry.id))].filter((id) => chosen.has(id)) : order.ids;
    const entries = ids.map((id) => chosen.get(id));
    return !entries.length && path === "columns" ? external : entries;
  }

  function stableMergeIds(base, side) {
    const indexes = new Map(base.map((id, index) => [id, index]));
    const values = side.filter((id) => indexes.has(id)).map((id) => indexes.get(id));
    const tails = [];
    const previous = new Array(values.length).fill(-1);
    values.forEach((value, index) => {
      let low = 0;
      let high = tails.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (values[tails[middle]] < value) low = middle + 1;
        else high = middle;
      }
      if (low > 0) previous[index] = tails[low - 1];
      tails[low] = index;
    });
    const stable = new Set();
    let index = tails.at(-1) ?? -1;
    while (index !== -1) {
      stable.add(base[values[index]]);
      index = previous[index];
    }
    return stable;
  }

  function mergeOrder(base, local, external, available) {
    if (sameMergeValue(local, external) || sameMergeValue(base, local)) {
      return { ids: [...new Set([...external, ...local])].filter((id) => available.has(id)) };
    }
    if (sameMergeValue(base, external)) {
      return { ids: [...new Set([...local, ...external])].filter((id) => available.has(id)) };
    }
    const baseSet = new Set(base);
    const localStable = stableMergeIds(base, local);
    const externalStable = stableMergeIds(base, external);
    const localMoved = new Set([...local.filter((id) => !baseSet.has(id) || !localStable.has(id))]);
    const externalMoved = new Set([...external.filter((id) => !baseSet.has(id) || !externalStable.has(id))]);
    const stable = new Set(base.filter((id) => localStable.has(id) && externalStable.has(id) && available.has(id)));
    const moved = new Set([...localMoved, ...externalMoved].filter((id) => available.has(id)));
    const orderCache = new Map();
    const orderedSide = (side) => {
      if (!orderCache.has(side)) {
        const ids = side.filter((item) => baseSet.has(item) && available.has(item));
        orderCache.set(side, { ids, positions: new Map(ids.map((id, index) => [id, index])) });
      }
      return orderCache.get(side);
    };
    const neighbors = (side, id) => {
      const { ids, positions } = orderedSide(side);
      const index = positions.get(id) ?? -1;
      return index < 0 ? null : [ids[index - 1] ?? null, ids[index + 1] ?? null];
    };
    const relativeChanged = (side, id) => {
      const { ids, positions } = orderedSide(side);
      const before = neighbors(base, id);
      const index = positions.get(id);
      return (before[0] !== null && positions.has(before[0]) && positions.get(before[0]) > index)
        || (before[1] !== null && positions.has(before[1]) && positions.get(before[1]) < index)
        || (before[0] === null && index !== 0)
        || (before[1] === null && index !== ids.length - 1);
    };
    for (const id of base) {
      if (!available.has(id)) continue;
      const here = neighbors(local, id);
      const there = neighbors(external, id);
      if (here && there && relativeChanged(local, id) && relativeChanged(external, id)
        && !sameMergeValue(here, there)) {
        return { ids: external.filter((item) => available.has(item)), conflict: id };
      }
    }
    const edges = new Map();
    const incoming = new Map();
    const priority = new Map();
    [...base, ...external, ...local].forEach((id) => {
      if (!available.has(id) || priority.has(id)) return;
      priority.set(id, priority.size);
    });
    for (const id of available) {
      edges.set(id, new Set());
      incoming.set(id, 0);
    }
    const edge = (from, to) => {
      if (!from || !to || from === to || !available.has(from) || !available.has(to) || edges.get(from).has(to)) return;
      edges.get(from).add(to);
      incoming.set(to, incoming.get(to) + 1);
    };
    const baseStable = base.filter((id) => stable.has(id));
    baseStable.forEach((id, index) => { if (index) edge(baseStable[index - 1], id); });
    for (const [side, sideMoved] of [[local, localMoved], [external, externalMoved]]) {
      let previous = null;
      const group = [];
      const flush = (next) => {
        group.forEach((id, index) => {
          if (index) edge(group[index - 1], id);
          else edge(previous, id);
        });
        if (group.length) edge(group.at(-1), next);
        group.length = 0;
      };
      for (const id of side) {
        if (stable.has(id)) {
          flush(id);
          previous = id;
        } else if (available.has(id) && sideMoved.has(id)) {
          group.push(id);
        }
      }
      flush(null);
    }
    const ready = [...available].filter((id) => !incoming.get(id));
    const ids = [];
    while (ready.length) {
      ready.sort((a, b) => priority.get(a) - priority.get(b));
      const id = ready.shift();
      ids.push(id);
      for (const to of edges.get(id)) {
        incoming.set(to, incoming.get(to) - 1);
        if (!incoming.get(to)) ready.push(to);
      }
    }
    if (ids.length !== available.size) {
      const fallback = [];
      for (const id of new Set([...external, ...local])) {
        if (available.has(id)) fallback.push(id);
      }
      return { ids: fallback, conflict: [...moved][0] };
    }
    return { ids };
  }

  function unknownCardDetails(card) {
    const lines = [];
    let previous = "";
    for (const line of card.rawDetailLines) {
      const match = line.match(DETAIL_PATTERN);
      if (match) {
        previous = DETAIL_KEY_BY_LABEL.get(match[1].trim().toLowerCase()) || "";
        if (!previous) lines.push(line);
      } else if (previous !== "description" || !DESCRIPTION_CONTINUATION_PATTERN.test(line)) {
        lines.push(line);
        previous = "";
      }
    }
    return lines;
  }

  function mergeTicketFields(base, local, external, conflicts, resolutions) {
    const card = { ...external, detailValues: { ...external.detailValues } };
    const ticketId = card.id;
    for (const field of ["title", "priority", "area", "description", "assignee", "diagramPicture", "column"]) {
      const value = (item) => ["description", "assignee", "diagramPicture"].includes(field)
        ? (item.detailValues[field] || "")
        : field === "column" ? item.columnId : item[field];
      const before = value(base);
      const here = value(local);
      const there = value(external);
      const conflict = ticketConflict(ticketId, field, before, here, there);
      conflict.title = field === "title" ? base.title : local.title;
      conflict.column = local.columnId;
      const chosen = mergeField(before, here, there, conflict, resolutions, conflicts);
      if (["description", "assignee", "diagramPicture"].includes(field)) {
        if (field === "diagramPicture" && !chosen) delete card.detailValues[field];
        else card.detailValues[field] = chosen;
      }
      else if (field === "column") card.columnId = chosen;
      else card[field] = chosen;
    }
    const rawConflict = ticketConflict(ticketId, "details", unknownCardDetails(base), unknownCardDetails(local), unknownCardDetails(external));
    rawConflict.title = local.title;
    const raw = mergeField(rawConflict.base, rawConflict.local, rawConflict.external, rawConflict, resolutions, conflicts);
    if (!sameMergeValue(raw, unknownCardDetails(card))) {
      card.rawDetailLines = [...card.rawDetailLines.filter((line) => {
        const match = line.match(DETAIL_PATTERN);
        return Boolean(match && DETAIL_KEY_BY_LABEL.has(match[1].trim().toLowerCase()))
          || (line.match(DESCRIPTION_CONTINUATION_PATTERN) && !raw.includes(line));
      }), ...raw];
    }
    card.checked = card.columnId === "done";
    return card;
  }

  function mergeHistory(base, local, external) {
    if (local === base) return external;
    if (external === base) return local;
    return projectHistory(external, local, base);
  }

  function describeBundleChanges(base, external) {
    const before = parseBoard(base.boardSource);
    const after = parseBoard(external.boardSource);
    const beforeCards = boardCardMap(before);
    const afterCards = boardCardMap(after);
    const changes = [];
    for (const [id, current] of afterCards) {
      const previous = beforeCards.get(id);
      if (!previous) {
        changes.push({ id: `ticket:${id}`, kind: "ticket-added", ticketId: id, title: current.card.title, column: current.columnId,
          message: `${id} · ${current.card.title} was added to ${columnMergeLabel(after, current.columnId)}.` });
        continue;
      }
      if (previous.columnId !== current.columnId) {
        changes.push({ id: `ticket:${id}:column`, kind: "ticket-moved", ticketId: id, title: current.card.title, column: current.columnId,
          field: "column", message: `${id} · ${current.card.title} was moved to ${columnMergeLabel(after, current.columnId)}.` });
      }
      for (const field of ["title", "priority", "area", "description", "assignee", "diagramPicture"]) {
        const value = (item) => ["description", "assignee", "diagramPicture"].includes(field)
          ? (item.card.detailValues[field] || "") : item.card[field];
        if (value(previous) !== value(current)) {
          changes.push({ id: `ticket:${id}:${field}`, kind: "ticket-updated", ticketId: id, title: current.card.title, column: current.columnId,
            field, message: `${id} · ${current.card.title}: ${field} changed.` });
        }
      }
    }
    for (const [id, previous] of beforeCards) {
      if (!afterCards.has(id)) {
        changes.push({ id: `ticket:${id}`, kind: "ticket-deleted", ticketId: id, title: previous.card.title, column: previous.columnId,
          message: `${id} · ${previous.card.title} was deleted.` });
      }
    }
    for (const column of before.columns) {
      const next = after.columns.find((item) => item.id === column.id);
      if (next && !sameMergeValue(column.cards.map((card) => card.id).filter((id) => afterCards.get(id)?.columnId === column.id
        && beforeCards.get(id)?.columnId === column.id),
      next.cards.map((card) => card.id).filter((id) => beforeCards.get(id)?.columnId === column.id))) {
        changes.push({ id: `column:${column.id}:order`, kind: "column-reordered", column: column.id,
          message: `Tickets in ${columnMergeLabel(after, column.id)} were reordered.` });
      }
    }
    if (base.configSource !== external.configSource) {
      changes.push({ id: "config", kind: "config-changed", message: "Board configuration changed outside LedgerBoard." });
    }
    if (base.historySource !== external.historySource) {
      const count = parseHistory(external.historySource).events.length - parseHistory(base.historySource).events.length;
      if (count > 0) changes.push({ id: "history", kind: "history-added", message: `${count} history ${count === 1 ? "event was" : "events were"} added outside LedgerBoard.` });
    }
    return changes;
  }

  function columnMergeLabel(board, id) {
    return board.columns.find((column) => column.id === id).label;
  }

  function ticketIds(source) {
    return source ? parseBoard(source).columns.flatMap((column) => column.cards.map((card) => card.id)) : [];
  }

  function renumberTickets(source, numbers) {
    if (!Object.keys(numbers).length) return source;
    const board = parseBoard(source);
    for (const card of board.columns.flatMap((column) => column.cards)) {
      if (Object.hasOwn(numbers, card.id)) card.id = numbers[card.id];
    }
    return serializeBoard(board);
  }

  function renumberHistory(source, numbers, known) {
    if (!Object.keys(numbers).length) return source;
    const previous = new Map();
    for (const line of known.split(/\r?\n/)) previous.set(line, (previous.get(line) ?? 0) + 1);
    return source.split("\n").map((raw) => {
      const line = raw.replace(/\r$/, "");
      if (previous.get(line)) { previous.set(line, previous.get(line) - 1); return raw; }
      const match = line.match(/^ {4}(\{.*\})$/);
      if (!match) return raw;
      const event = JSON.parse(match[1]);
      let changed = false;
      for (const field of ["card", "duplicatedFrom"]) if (Object.hasOwn(numbers, event[field])) {
        event[field] = numbers[event[field]];
        changed = true;
      }
      return changed ? `    ${JSON.stringify(event)}` : raw;
    }).join("\n");
  }

  function freeNumbers(...bundles) {
    let highest = 0;
    for (const bundle of bundles) {
      const ids = [...ticketIds(bundle.boardSource), ...parseHistory(bundle.historySource).events.map((item) => item.card)];
      for (const id of ids) highest = Math.max(highest, Number(id.slice(3)) || 0);
    }
    return () => `AO-${String(++highest).padStart(3, "0")}`;
  }

  function newHistoryIds(known, source) {
    const previous = new Set(known.split(/\r?\n/));
    return new Set(source.split(/\r?\n/).filter((line) => !previous.has(line)).flatMap((line) => {
      const match = line.match(/^ {4}(\{.*\})$/);
      const event = match ? JSON.parse(match[1]) : null;
      return event?.event === "created" ? [event.card] : [];
    }));
  }

  function arrivedBoard({ base, sent, external }) {
    const board = parseBoard(base);
    const before = boardCardMap(parseBoard(base));
    const ours = boardCardMap(parseBoard(sent));
    const there = boardCardMap(parseBoard(external));
    const columns = new Set(board.columns.map((column) => column.id));
    let changed = false;
    const put = (ticketId, field, value) => {
      setTicketQuestion(board, ticketConflict(ticketId, field), value);
      changed = true;
    };
    for (const [id, { card }] of ours) {
      const old = before.get(id)?.card;
      const now = there.get(id)?.card;
      if (!now) continue;
      if (!old) {
        if (now.title === card.title && columns.has(card.columnId)) put(id, "ticket", card);
        continue;
      }
      for (const field of ["title", "priority", "area", "column", "description", "assignee", "diagramPicture", "details"]) {
        const value = ticketField(card, field);
        if (sameMergeValue(ticketField(old, field), value) || !sameMergeValue(ticketField(now, field), value)) continue;
        if (field !== "column" || columns.has(value)) put(id, field, value);
      }
    }
    for (const id of before.keys()) if (!ours.has(id) && !there.has(id)) put(id, "ticket", null);
    return changed ? serializeBoard(board) : base;
  }

  function arrivedConfig(base, sent, external) {
    const before = parseConfigJson(base);
    const ours = parseConfigJson(sent);
    const there = parseConfigJson(external);
    const value = (old, local, remote) => {
      if (sameMergeValue(local, remote)) return remote;
      if (Array.isArray(old) && Array.isArray(local) && Array.isArray(remote)
        && [...old, ...local, ...remote].every((entry) => typeof entry?.id === "string")) {
        const mine = new Map(local.map((entry) => [entry.id, entry]));
        const theirs = new Map(remote.map((entry) => [entry.id, entry]));
        const result = new Map(old.filter((entry) => mine.has(entry.id) || theirs.has(entry.id)).map((entry) => [entry.id, entry]));
        for (const [id, entry] of mine) if (theirs.has(id)) result.set(id, value(result.get(id), entry, theirs.get(id)));
        const order = sameMergeValue([...mine.keys()], [...theirs.keys()]) ? local : [...result.values()];
        return order.map((entry) => result.get(entry.id));
      }
      if (!isMergeObject(old) || !isMergeObject(local) || !isMergeObject(remote)) return old;
      const result = { ...old };
      for (const key of new Set([...Object.keys(old), ...Object.keys(local)])) {
        const next = value(old[key], local[key], remote[key]);
        if (next === undefined) delete result[key];
        else result[key] = next;
      }
      return result;
    };
    const result = value(before, ours, there);
    return sameMergeValue(before, result) ? base : serializeMergeConfig(base, result);
  }

  function incomingNumbers({ base, local, external }) {
    const before = new Set(ticketIds(base.boardSource));
    const here = boardCardMap(parseBoard(local.boardSource));
    const there = boardCardMap(parseBoard(external.boardSource));
    const next = freeNumbers(base, local, external);
    const numbers = {};
    const mine = newHistoryIds(base.historySource, local.historySource);
    const theirs = newHistoryIds(base.historySource, external.historySource);
    for (const id of new Set([...here.keys(), ...mine])) {
      if (before.has(id) || !there.has(id) && !theirs.has(id)) continue;
      if (here.has(id) && there.has(id) && sameMergeValue(here.get(id).card, there.get(id).card)) continue;
      numbers[id] = next();
    }
    return numbers;
  }

  function savedNumbers({ base, next, current, steps = [], known = {} }) {
    const before = new Map(ticketIds(base.boardSource).map((id) => [id, steps.reduce((now, step) => step[now] ?? now, id)]));
    const taken = new Set([...ticketIds(current.boardSource), ...before.values(),
      ...parseHistory(base.historySource).events.map((item) => item.card),
      ...parseHistory(current.historySource).events.map((item) => item.card)]);
    const free = freeNumbers(base, current, { boardSource: next, historySource: base.historySource });
    const available = () => { let id; do { id = free(); } while (taken.has(id)); return id; };
    const numbers = {};
    const ids = ticketIds(next);
    const aliases = new Map(ids.filter((id) => Object.hasOwn(known, id)).map((id) => [id, known[id]]));
    for (const id of aliases.values()) taken.add(id);
    for (const id of ids) {
      const now = aliases.get(id) || before.get(id) || (taken.has(id) ? available() : id);
      taken.add(now);
      if (now !== id) numbers[id] = now;
    }
    return { numbers, base: Object.fromEntries([...before].filter(([id, now]) => id !== now)) };
  }

  function mergeBoardBundles({ base, local, external, resolutions = {}, keepNewTickets = true, project = false, pending = {}, strictExternal }) {
    base = completeBundle(base, local);
    validateBundleSources(base.boardSource, base.configSource, base.historySource);
    validateBundleSources(local.boardSource, local.configSource, local.historySource);
    try {
      if (!strictExternal) external = completeBundle(external, base, local);
      validateBundleSources(external.boardSource, external.configSource, external.historySource);
    } catch (error) {
      const trouble = boardTrouble(error, external);
      return {
        bundle: project ? { ...local } : { ...external },
        conflicts: [{ id: "bundle:invalid", scope: "bundle", kind: "bundle-invalid", field: "bundle",
          base, local, external, message: `The board files from outside LedgerBoard cannot be loaded: ${trouble.title}. ${trouble.copy}` }],
        changes: [],
      };
    }
    if (mergeBundlesMatch(base, external)) {
      const conflicts = [];
      const historySource = mergeHistory(base.historySource, local.historySource, external.historySource);
      return { bundle: { ...local, historySource }, conflicts, changes: [] };
    }
    if (mergeBundlesMatch(base, local)) {
      const conflicts = [];
      const historySource = mergeHistory(base.historySource, local.historySource, external.historySource);
      return { bundle: { ...external, historySource }, conflicts, changes: describeBundleChanges(base, external) };
    }
    const conflicts = [];
    const baseBoard = parseBoard(base.boardSource);
    const localBoard = parseBoard(local.boardSource);
    const externalBoard = parseBoard(external.boardSource);
    const before = boardCardMap(baseBoard);
    const here = boardCardMap(localBoard);
    const there = boardCardMap(externalBoard);
    const tickets = new Set([...before.keys(), ...here.keys(), ...there.keys()]);
    const chosen = new Map();
    const renames = new Map();
    for (const id of tickets) {
      const old = before.get(id)?.card;
      const mine = here.get(id)?.card;
      const theirs = there.get(id)?.card;
      if (!old && mine && theirs) {
        if (sameMergeValue(mine, theirs)) { chosen.set(id, theirs); continue; }
        const conflict = ticketConflict(id, "id", null, mine, theirs, "id-collision");
        conflict.position = externalBoard.columns.find((column) => column.id === theirs.columnId).cards.map((card) => card.id);
        const existing = resolutions[conflict.id];
        const choice = project || keepNewTickets ? existing === "keep-both" || existing?.choice === "keep-both" ? existing : "keep-both" : existing;
        const decision = mergeChoice({ [conflict.id]: choice }, conflict, theirs);
        const requested = choice?.renamedId;
        if (!decision.selected) conflicts.push(conflict);
        if (decision.selected && (choice === "keep-both" || choice?.choice === "keep-both")) {
          const already = requested && /^AO-\d{3,}$/.test(requested) && !before.has(requested)
            && (here.has(requested) && !there.has(requested) || there.has(requested) && !here.has(requested)
              && sameMergeValue({ ...mine, id: requested }, there.get(requested).card));
          if (already) { chosen.set(id, decision.value); continue; }
          const highest = [...tickets, ...parseHistory(base.historySource).events.map((item) => item.card),
            ...parseHistory(local.historySource).events.map((item) => item.card),
            ...parseHistory(external.historySource).events.map((item) => item.card), ...renames.values()]
            .map((item) => Number(item.slice(3))).filter(Number.isFinite);
          let next = highest.reduce((maximum, value) => Math.max(maximum, value), 0) + 1;
          let newId = `AO-${String(next).padStart(3, "0")}`;
          while (tickets.has(newId) || chosen.has(newId)) newId = `AO-${String(++next).padStart(3, "0")}`;
          if (requested && /^AO-\d{3,}$/.test(requested) && !tickets.has(requested) && !chosen.has(requested)) newId = requested;
          renames.set(id, newId);
          chosen.set(newId, { ...mine, id: newId, detailValues: { ...mine.detailValues }, rawDetailLines: [...mine.rawDetailLines] });
        }
        chosen.set(id, decision.value);
      } else if (old && (!mine || !theirs)) {
        if (mine === undefined && theirs === undefined) continue;
        if (sameMergeValue(old, mine ?? theirs)) {
          if (mine && !theirs) continue;
          if (theirs && !mine) continue;
        } else {
          const conflict = ticketConflict(id, "ticket", old, mine ?? null, theirs ?? null, "delete-edit");
          conflict.deleted = mine ? "there" : "here";
          conflict.position = (here.get(id) ? localBoard.columns.find((column) => column.id === here.get(id).columnId)
            : externalBoard.columns.find((column) => column.id === there.get(id).columnId)).cards.map((card) => card.id);
          const decision = mergeChoice(resolutions, conflict, theirs ?? null);
          if (!decision.selected) conflicts.push(conflict);
          if (decision.value) chosen.set(id, decision.value);
        }
      } else if (mine || theirs) {
        if (old && sameMergeValue(mine, theirs)) chosen.set(id, theirs);
        else if (old && sameMergeValue(old, mine)) chosen.set(id, theirs);
        else if (old && sameMergeValue(old, theirs)) chosen.set(id, mine);
        else if (old) chosen.set(id, mergeTicketFields(old, mine, theirs, conflicts, resolutions));
        else chosen.set(id, mine || theirs);
      }
    }
    const baseConfig = parseConfigJson(base.configSource);
    const localConfig = parseConfigJson(local.configSource);
    const externalConfig = parseConfigJson(external.configSource);
    const mergedConfig = { ...mergeObject(baseConfig, localConfig, externalConfig, "", conflicts, resolutions) };
    const used = usedEntries([...chosen.values()], [...Object.values(boardQuestions(pending)), ...conflicts.filter(fieldQuestion)]);
    for (const list of Object.values(ENTRY_LISTS)) {
      let entries = mergedConfig[list];
      for (const source of [localConfig, externalConfig, baseConfig]) entries = restoreEntries(entries, source[list] || [], used[list]);
      mergedConfig[list] = list === "people" ? entries : separateNames(entries, externalConfig[list] || [], list === "columns" ? MAX_COLUMN_NAME_LENGTH : 0);
    }
    while (mergedConfig.columns.length > MAX_COLUMNS) {
      const known = new Set(externalConfig.columns.map((column) => column.id));
      const old = new Set(baseConfig.columns.map((column) => column.id));
      const surplus = mergedConfig.columns.findLast((column) => !known.has(column.id) && !used.columns.has(column.id))
        || mergedConfig.columns.findLast((column) => !old.has(column.id) && !used.columns.has(column.id))
        || mergedConfig.columns.findLast((column) => !known.has(column.id));
      const index = mergedConfig.columns.indexOf(surplus);
      const neighbor = mergedConfig.columns[index ? index - 1 : 1].id;
      mergedConfig.columns = mergedConfig.columns.filter((column) => column !== surplus);
      for (const [id, card] of chosen) if (card.columnId === surplus.id) chosen.set(id, { ...card, columnId: neighbor, checked: neighbor === "done" });
    }
    const configSource = sameMergeValue(mergedConfig, externalConfig) ? external.configSource
      : serializeMergeConfig(external.configSource, mergedConfig);
    const finalConfig = parseConfig(configSource);
    const board = parseBoard(external.boardSource);
    const externalColumns = externalBoard.columns.map((column) => ({ id: column.id, name: column.label }));
    const finalColumns = finalConfig.columns;
    const kept = new Set(finalColumns.map((column) => column.id));
    for (const column of board.columns) if (!kept.has(column.id)) column.cards = [];
    const aligned = sameMergeValue(externalColumns, finalColumns)
      ? board : reconfigureColumns(board, finalColumns);
    for (const column of aligned.columns) {
      const baseIds = baseBoard.columns.find((item) => item.id === column.id)?.cards.map((card) => card.id) || [];
      const localIds = localBoard.columns.find((item) => item.id === column.id)?.cards.map((card) => card.id) || [];
      const externalIds = externalBoard.columns.find((item) => item.id === column.id)?.cards.map((card) => card.id) || [];
      const available = new Set([...chosen].filter(([, card]) => card.columnId === column.id).map(([id]) => id));
      const localOrder = localIds.flatMap((id) => renames.has(id) ? [renames.get(id)] : [id]);
      const ordered = new Set([...baseIds, ...localOrder, ...externalIds]);
      for (const id of available) if (!ordered.has(id)) localOrder.push(id);
      const order = mergeOrder(baseIds, localOrder, externalIds, available);
      if (order.conflict) {
        order.ids = [...new Set([...localOrder, ...externalIds, ...available])].filter((id) => available.has(id));
      }
      column.cards = order.ids.map((id) => chosen.get(id));
    }
    // Never silently drop a ticket if a future change breaks column restoration.
    const missingColumns = [...chosen.values()].filter((card) => !aligned.columns.some((column) => column.id === card.columnId));
    if (missingColumns.length) {
      conflicts.push({ id: "bundle:reference", scope: "bundle", kind: "reference", field: "column",
        message: `Tickets reference a column that is no longer configured: ${missingColumns.map((card) => card.id).join(", ")}.`,
        base, local, external });
    }
    const historySource = mergeHistory(base.historySource, local.historySource, external.historySource);
    let boardSource = sameMergeValue(
      externalBoard.columns.map((column) => [column.id, column.cards.map((card) => card)]),
      aligned.columns.map((column) => [column.id, column.cards.map((card) => card)]),
    ) && sameMergeValue(externalColumns, finalColumns) ? external.boardSource : serializeBoard(aligned);
    const bundle = { boardSource, configSource, historySource };
    try {
      validateBundleSources(bundle.boardSource, bundle.configSource, bundle.historySource);
    } catch (error) {
      conflicts.push({ id: "bundle:reference", scope: "bundle", kind: "reference", field: "bundle",
        base, local, external, message: error.message });
      return { bundle: { ...local }, conflicts, changes: describeBundleChanges(base, external),
        ...(renames.size ? { renames: Object.fromEntries(renames) } : {}) };
    }
    const result = { bundle, conflicts, changes: describeBundleChanges(base, external),
      ...(renames.size ? { renames: Object.fromEntries(renames) } : {}) };
    if (project) {
      const fallback = {};
      for (const conflict of conflicts) {
        if (Object.hasOwn(resolutions, conflict.id)) continue;
        if (conflict.kind === "delete-edit") fallback[conflict.id] = "mine";
        else if (conflict.kind === "field") fallback[conflict.id] = "mine";
      }
      if (Object.keys(fallback).length) {
        const chosen = mergeBoardBundles({ base, local, external, resolutions: { ...resolutions, ...fallback }, keepNewTickets, project, pending, strictExternal });
        return { ...chosen, conflicts };
      }
    }
    return result;
  }

  function serializeMergeConfig(markdown, config) {
    return replaceConfigJson(markdown, JSON.stringify(config, null, 2));
  }

  function planBundleMergeSave({ request, current, at }) {
    const modelPlan = planBundleSave({
      ...request,
      recovery: undefined,
      current: request.base,
      at,
    });
    const local = {
      boardSource: request.saveBoard ? request.nextBoardSource : request.base.boardSource,
      configSource: request.saveConfig ? request.nextConfigSource : request.base.configSource,
      historySource: request.base.historySource,
    };
    const result = mergeBoardBundles({ base: request.base, local, external: current, resolutions: request.resolutions,
      keepNewTickets: request.keepNewTickets, project: request.project, pending: request.questions, strictExternal: !request.project });
    const currentBoard = (() => {
      try { return parseBoard(current.boardSource); } catch { return null; }
    })();
    const nextBoard = (() => {
      try { return parseBoard(result.bundle.boardSource); } catch { return null; }
    })();
    const blocked = result.conflicts.some((item) => ["bundle-invalid", "reference"].includes(item.kind));
    const duplicateSources = Object.fromEntries(Object.entries(request.duplicateSources || {}).filter(([id, source]) =>
      !modelCardExists(currentBoard, id) && modelCardExists(nextBoard, id)
      && (modelCardExists(currentBoard, source) || modelCardExists(nextBoard, source)
        || modelCardExists(parseBoard(request.base.boardSource), source))));
    const events = !blocked && currentBoard && nextBoard
      ? diffBoardEvents(currentBoard, nextBoard, at, duplicateSources,
        boardCardMap(parseBoard(request.base.boardSource)), request.reorderedCardIds) : [];
    const bundle = blocked ? { ...current } : {
      ...result.bundle,
      historySource: appendHistory(result.bundle.historySource, events),
    };
    const changedFiles = blocked ? [] : storage.BUNDLE_FILES.filter((name) =>
      storage.bundleSource(current, name) !== storage.bundleSource(bundle, name));
    if (!blocked) validateBundleSources(bundle.boardSource, bundle.configSource, bundle.historySource);
    return { bundle, events, changedFiles, conflicts: result.conflicts, changes: result.changes,
      ...(result.renames ? { renames: result.renames } : {}),
      safeChanges: !blocked && changedFiles.length > 0, semantic: true, modelPlan };
  }

  function modelCardExists(board, id) {
    return Boolean(board && findCard(board, id));
  }

  function normalizeBoardSource(markdown) {
    const analysis = analyzeBoardSource(markdown);
    if (!analysis.board || !analysis.canNormalize) {
      throw diagnosticError(analysis);
    }
    return {
      source: analysis.canonicalSource,
      diagnostics: analysis.diagnostics,
      changed: analysis.canonicalSource !== markdown,
    };
  }

  function planBundleRepair(boardSource, configSource, historySource) {
    const repairs = [];
    const remainingIssues = [];
    let nextBoardSource = boardSource;
    let nextConfigSource = configSource;
    let configAnalysis;
    try {
      configAnalysis = analyzeConfigSource(configSource);
    } catch (error) {
      remainingIssues.push(repairIssue(
        "KANBAN-CONFIG.md",
        sourceErrorLine(error),
        error.message || String(error),
        "Correct the settings by hand because their intended value is unclear.",
        error.code,
      ));
      return repairPlan(nextBoardSource, nextConfigSource, historySource, repairs, remainingIssues);
    }

    const analysis = analyzeBoardSource(boardSource);

    if (analysis.errors.length > 0) {
      if (!analysis.canNormalize) {
        remainingIssues.push(...analysis.errors.map((diagnostic) => repairIssue(
          "BOARD.md",
          diagnostic.line,
          diagnostic.message,
          "Correct this file by hand because LedgerBoard cannot make a safe change.",
          diagnostic.repairCode || diagnostic.code,
        )));
        return repairPlan(nextBoardSource, nextConfigSource, historySource, repairs, remainingIssues);
      }

      nextBoardSource = analysis.canonicalSource;
      repairs.push(...analysis.errors.map((diagnostic) => repairIssue(
        "BOARD.md",
        diagnostic.line,
        diagnostic.message,
        "Restore canonical formatting without changing ticket fields or history.",
        diagnostic.code,
      )));
    }

    const board = analysis.board;

    let config = configAnalysis.config;
    if (configAnalysis.migrations.length > 0) {
      nextConfigSource = serializeConfig(nextConfigSource, config);
      configAnalysis.migrations.forEach((migration) => {
        repairs.push(repairIssue(
          "KANBAN-CONFIG.md",
          null,
          migration.description,
          `Apply the deterministic bundle format ${BUNDLE_FORMAT_VERSION} migration without changing ticket, label, person, or column IDs.`,
          migration.code,
        ));
      });
    }

    try {
      parseHistory(historySource);
    } catch (error) {
      remainingIssues.push(repairIssue(
        "KANBAN-HISTORY.md",
        sourceErrorLine(error),
        error.message || String(error),
        "Correct the history by hand to keep all its entries.",
        error.code,
      ));
      return repairPlan(nextBoardSource, nextConfigSource, historySource, repairs, remainingIssues);
    }

    const cards = board.columns.flatMap((column) => column.cards);
    const labels = new Set(config.entities.map((entity) => entity.id));
    const people = new Set(config.people.map((person) => person.id));
    const missingLabels = [...new Set(cards.map((card) => card.area).filter((area) => !labels.has(area)))];
    const missingPeople = [...new Set(cards
      .map((card) => card.detailValues.assignee)
      .filter((assignee) => assignee && !people.has(assignee)))];

    if (missingLabels.length > 0 || missingPeople.length > 0) {
      config = {
        ...config,
        entities: [
          ...config.entities,
          ...missingLabels.map((id) => ({ id, name: id, color: REPAIR_ENTRY_COLOR })),
        ],
        people: [
          ...config.people,
          ...missingPeople.map((id) => ({ id, name: id, color: REPAIR_ENTRY_COLOR })),
        ],
      };
      nextConfigSource = serializeConfig(nextConfigSource, config);

      missingLabels.forEach((id) => {
        repairs.push(repairIssue(
          "BOARD.md",
          sourceLineForCard(nextBoardSource, cards.find((card) => card.area === id)?.id),
          `Ticket references missing label "${id}".`,
          `Add "${id}" to KANBAN-CONFIG.md without changing the ticket reference.`,
          "missing-label",
        ));
      });
      missingPeople.forEach((id) => {
        repairs.push(repairIssue(
          "BOARD.md",
          sourceLineForCard(nextBoardSource, cards.find((card) => card.detailValues.assignee === id)?.id),
          `Ticket references missing person "${id}".`,
          `Add "${id}" to KANBAN-CONFIG.md without changing the ticket reference.`,
          "missing-person",
        ));
      });
    }

    try {
      validateBundleSources(nextBoardSource, nextConfigSource, historySource);
    } catch (error) {
      remainingIssues.push(repairIssue(
        bundleFile(error.fileName) || "BOARD.md",
        sourceErrorLine(error),
        error.message || String(error),
        "Correct this by hand, then try the repair again.",
        error.code,
      ));
    }

    return repairPlan(nextBoardSource, nextConfigSource, historySource, repairs, remainingIssues);
  }

  function repairPlan(boardSource, configSource, historySource, repairs, remainingIssues) {
    return {
      boardSource,
      configSource,
      historySource,
      repairs,
      remainingIssues,
      canApply: repairs.length > 0 && remainingIssues.length === 0,
    };
  }

  function repairIssue(fileName, line, diagnosis, proposedFix, code) {
    const fallback = fileName === "KANBAN-CONFIG.md" ? "config-invalid" : fileName === "KANBAN-HISTORY.md" ? "history-invalid" : "board-invalid";
    const key = typeof code === "string" && code.startsWith("multiline-") ? "multiline-detail" : code;
    return {
      fileName,
      line: line || null,
      diagnosis,
      proposedFix,
      code: Object.hasOwn(REPAIR_STEP_ACTIONS, key) ? key : fallback,
    };
  }

  function repairStepCodes() {
    return Object.keys(REPAIR_STEP_ACTIONS);
  }

  function repairStepAction(code, ticket) {
    return Object.hasOwn(REPAIR_STEP_ACTIONS, code) ? REPAIR_STEP_ACTIONS[code](ticket) : {};
  }

  function sourceLineForCard(source, cardId) {
    return source.split(/\r?\n/).findIndex((line) => line.includes(`] ${cardId} — `)) + 1;
  }

  function sourceErrorLine(error) {
    if (Number.isInteger(error?.line) && error.line > 0) return error.line;
    const message = error?.message || String(error);
    const match = message.match(/\bline (\d+)\b/i);
    return match ? Number(match[1]) : null;
  }

  function inspectLineEndings(markdown) {
    const styles = [];
    let line = 1;
    for (let index = 0; index < markdown.length; index += 1) {
      if (markdown[index] === "\r" && markdown[index + 1] === "\n") {
        styles.push({ style: "crlf", line });
        index += 1;
        line += 1;
      } else if (markdown[index] === "\n") {
        styles.push({ style: "lf", line });
        line += 1;
      } else if (markdown[index] === "\r") {
        styles.push({ style: "cr", line });
        line += 1;
      }
    }

    const counts = styles.reduce((result, item) => {
      result[item.style] = (result[item.style] || 0) + 1;
      return result;
    }, {});
    const used = Object.keys(counts);
    const preferredStyle = (counts.crlf || 0) > (counts.lf || 0) ? "crlf" : "lf";
    const firstMixed = styles.find((item) => item.style !== preferredStyle);
    return {
      mixed: used.length > 1 || used.includes("cr"),
      preferred: preferredStyle === "crlf" ? "\r\n" : "\n",
      firstMixedLine: firstMixed?.line || 1,
    };
  }

  function normalizeLineEndings(markdown, newline) {
    return markdown.replace(/\r\n|\r|\n/g, "\n").replace(/\n/g, newline);
  }

  function inspectCardLayout(markdown) {
    const lines = markdown.split(/\r?\n/);
    const diagnostics = [];
    const headings = findColumnHeadings(lines);

    headings.forEach((heading, columnIndex) => {
      const nextHeading = headings[columnIndex + 1];
      const sectionLimit = nextHeading ? nextHeading.headingIndex : lines.length;
      const separatorIndex = findSeparator(lines, heading.headingIndex + 1, sectionLimit);
      const sectionEnd = separatorIndex === -1 ? sectionLimit : separatorIndex;
      const cardStarts = [];
      for (let lineIndex = heading.headingIndex + 1; lineIndex < sectionEnd; lineIndex += 1) {
        if (CARD_PATTERN.test(lines[lineIndex])) cardStarts.push(lineIndex);
      }

      for (let cardIndex = 0; cardIndex < cardStarts.length; cardIndex += 1) {
        const cardStart = cardStarts[cardIndex];
        const nextCardStart = cardStarts[cardIndex + 1] ?? sectionEnd;
        const cardId = lines[cardStart].match(CARD_PATTERN)?.[2] || "card";
        inspectCardDetails(lines, cardStart, nextCardStart, cardId, diagnostics);

        if (cardIndex > 0) {
          const previousId = lines[cardStarts[cardIndex - 1]].match(CARD_PATTERN)?.[2] || "previous card";
          let blankLines = 0;
          for (let lineIndex = cardStart - 1; lineIndex >= cardStarts[cardIndex - 1] + 1
            && lines[lineIndex].trim() === ""; lineIndex -= 1) {
            blankLines += 1;
          }
          if (blankLines !== 1) {
            diagnostics.push(createDiagnostic(
              "card-separator",
              "error",
              `Cards ${previousId} and ${cardId} must be separated by exactly one blank physical line near line ${cardStart + 1}; found ${blankLines}. Run LedgerBoard: Normalize BOARD.md Formatting.`,
              cardStart + 1,
              { cards: [previousId, cardId], found: blankLines },
            ));
          }
        }
      }
    });
    return diagnostics;
  }

  function inspectCardDetails(lines, cardStart, nextCardStart, cardId, diagnostics) {
    let previousDetailLabel = "";
    let previousDetailKey = "";
    const fields = new Set();
    for (let lineIndex = cardStart + 1; lineIndex < nextCardStart; lineIndex += 1) {
      const line = lines[lineIndex];
      if (previousDetailKey === "description" && DESCRIPTION_CONTINUATION_PATTERN.test(line)) {
        continue;
      }
      if (line.trim() === "") {
        previousDetailLabel = "";
        previousDetailKey = "";
        continue;
      }
      if (/^\s{0,3}- \*\*[^*]+:\*\*/.test(line)) {
        const field = line.match(/- \*\*([^*]+):\*\*/)?.[1] || "Detail";
        diagnostics.push(createDiagnostic("detail-indentation", "error",
          `${field} for ${cardId} needs exactly four spaces before it on line ${lineIndex + 1}.`,
          lineIndex + 1, { card: cardId, field }));
        previousDetailLabel = "";
        previousDetailKey = "";
        continue;
      }
      const detailMatch = line.match(DETAIL_PATTERN);
      if (detailMatch) {
        const label = detailMatch[1].trim();
        previousDetailLabel = label;
        previousDetailKey = DETAIL_KEY_BY_LABEL.get(label.toLowerCase()) || "";
        if (previousDetailKey && fields.has(previousDetailKey)) {
          diagnostics.push(createDiagnostic("duplicate-detail", "error",
            `${cardId} has duplicate ${previousDetailKey} detail on line ${lineIndex + 1}.`,
            lineIndex + 1, { card: cardId, field: previousDetailKey }));
        } else if (previousDetailKey) fields.add(previousDetailKey);
        if (!DETAIL_KEY_BY_LABEL.has(label.toLowerCase())) {
          diagnostics.push(createDiagnostic(
            "unsupported-detail",
            "warning",
            `${cardId} has unsupported detail field "${label}" on line ${lineIndex + 1}. LedgerBoard preserves it but cannot edit it visually.`,
            lineIndex + 1,
            { card: cardId, field: label },
          ));
        }
        continue;
      }
      if (/^\s+\S/.test(line)) {
        const field = previousDetailLabel || "Detail";
        if (previousDetailKey === "description") {
          diagnostics.push(createDiagnostic(
            "description-continuation",
            "error",
            `Description for ${cardId} must use exactly six spaces before its continuation on line ${lineIndex + 1}.`,
            lineIndex + 1,
            { card: cardId, field },
          ));
          previousDetailLabel = "";
          previousDetailKey = "";
          continue;
        }
        diagnostics.push(createDiagnostic(
          `multiline-${field.toLowerCase()}`,
          "error",
          `${field} for ${cardId} must stay on one physical line; continuation found on line ${lineIndex + 1}.`,
          lineIndex + 1,
          { card: cardId, field },
        ));
      } else if (previousDetailLabel || line.trim()) {
        diagnostics.push(createDiagnostic(
          "unsupported-card-content",
          "error",
          `${cardId} has unsupported content on line ${lineIndex + 1}. Card details must use indented Description, Assignee or Diagram picture lines.`,
          lineIndex + 1,
          { card: cardId },
        ));
      }
      previousDetailLabel = "";
      previousDetailKey = "";
    }
  }

  function buildAnalysis(source, board, canonicalSource, diagnostics, newline) {
    const errors = diagnostics.filter((item) => item.severity === "error");
    const warnings = diagnostics.filter((item) => item.severity === "warning");
    return {
      source,
      board,
      canonicalSource,
      newline,
      diagnostics,
      errors,
      warnings,
      isCanonical: errors.length === 0 && canonicalSource === source,
      canNormalize: Boolean(board) && errors.every((item) => SAFE_NORMALIZATION_CODES.has(item.code)),
    };
  }

  function createDiagnostic(code, severity, message, line, data = {}) {
    return { code, severity, message, line: line || null, ...data };
  }

  function diagnosticError(analysis) {
    const first = analysis.errors[0];
    const error = new Error(first.message);
    error.code = first.code;
    error.line = first.line || sourceErrorLine(first);
    error.fileName = "BOARD.md";
    error.diagnostics = analysis.diagnostics;
    error.canNormalize = analysis.canNormalize;
    if (first.card) error.ticketId = first.card;
    if (first.field) error.field = first.field;
    return error;
  }

  function firstLineDifference(actual, expected) {
    const actualLines = actual.split(/\r?\n/);
    const expectedLines = expected.split(/\r?\n/);
    const length = Math.max(actualLines.length, expectedLines.length);
    for (let index = 0; index < length; index += 1) {
      if (actualLines[index] !== expectedLines[index]) {
        return { line: index + 1, actual: actualLines[index], expected: expectedLines[index] };
      }
    }
  }

  function quoteLine(line) {
    return line === undefined ? "end of file" : JSON.stringify(line);
  }

  function findColumnHeadings(lines) {
    const headings = [];
    let insideFence = false;

    lines.forEach((line, lineIndex) => {
      if (/^\s*```/.test(line)) {
        insideFence = !insideFence;
        return;
      }

      if (insideFence) {
        return;
      }

      const customHeading = line.match(COLUMN_MARKER_PATTERN);
      if (customHeading) {
        headings.push({
          id: customHeading[2],
          label: customHeading[1].trim(),
          headingIndex: lineIndex,
          custom: true,
        });
        return;
      }

      const definition = COLUMNS.find((column) => column.heading.test(line));
      if (definition) {
        headings.push({ ...definition, headingIndex: lineIndex, custom: false });
      }
    });

    return headings;
  }

  function validateColumnHeadings(headings) {
    if (headings.length === 0) {
      throw new Error("Expected at least one board column; found none.");
    }
    if (headings.length > MAX_COLUMNS) {
      throw new Error(`A board can have a maximum of ${MAX_COLUMNS} columns.`);
    }

    const ids = new Set();
    headings.forEach((heading) => {
      if (ids.has(heading.id)) {
        throw new Error(`Duplicate board column ID: ${heading.id}.`);
      }
      ids.add(heading.id);
    });

    const usesCustomColumns = headings.some((heading) => heading.custom);
    if (!usesCustomColumns) {
      if (headings.length !== COLUMNS.length
        || headings.some((heading, index) => heading.id !== COLUMNS[index].id)) {
        const found = headings.map((item) => item.id).join(", ") || "none";
        throw new Error(`Expected five board columns; found ${found}.`);
      }
      return;
    }

    if (headings.some((heading) => !heading.custom)) {
      throw new Error("Custom board columns must include a ledgerboard-column marker in every heading.");
    }
  }

  function validateBoardColumnsAgainstConfig(document, columns) {
    if (document.columns.length !== columns.length) {
      throw new Error("BOARD.md columns do not match the configured column count.");
    }

    document.columns.forEach((column, index) => {
      const configured = columns[index];
      if (column.id !== configured.id) {
        throw new Error(`BOARD.md column ${column.label} does not match configured column ${configured.name}.`);
      }
      if (column.label !== configured.name) {
        throw new Error(`BOARD.md column ${column.id} must be named ${configured.name}.`);
      }
    });
  }

  function findSeparator(lines, start, end) {
    for (let lineIndex = start; lineIndex < end; lineIndex += 1) {
      if (lines[lineIndex].trim() === "---") {
        return lineIndex;
      }
    }
    return -1;
  }

  function parseColumn(lines, heading, sectionEnd) {
    const cardStarts = [];
    let emptyMarkerIndex = -1;

    for (let lineIndex = heading.headingIndex + 1; lineIndex < sectionEnd; lineIndex += 1) {
      if (CARD_PATTERN.test(lines[lineIndex])) {
        cardStarts.push(lineIndex);
      } else if (lines[lineIndex].trim() === "<!-- empty -->") {
        emptyMarkerIndex = lineIndex;
      } else if (/^- \[[^\]]*\] AO-/.test(lines[lineIndex])) {
        throw new Error(`Invalid card format on line ${lineIndex + 1}.`);
      }
    }

    let zoneStart;
    let zoneEnd;

    if (cardStarts.length > 0) {
      zoneStart = cardStarts[0];
      zoneEnd = trimTrailingBlankLines(lines, sectionEnd, zoneStart);
    } else if (emptyMarkerIndex !== -1) {
      zoneStart = emptyMarkerIndex;
      zoneEnd = emptyMarkerIndex + 1;
    } else {
      zoneStart = trimTrailingBlankLines(lines, sectionEnd, heading.headingIndex + 1);
      zoneEnd = zoneStart;
    }

    const cards = cardStarts.map((cardStart, cardIndex) => {
      const nextCardStart = cardStarts[cardIndex + 1] ?? zoneEnd;
      const cardEnd = trimTrailingBlankLines(lines, nextCardStart, cardStart + 1);
      return parseCard(lines.slice(cardStart, cardEnd), heading.id);
    });

    const column = {
      id: heading.id,
      label: heading.label,
      headingIndex: heading.headingIndex,
      sectionEnd,
      zoneStart,
      zoneEnd,
      cards,
    };
    rememberColumn(column);
    return column;
  }

  function trimTrailingBlankLines(lines, end, minimum) {
    let result = end;
    while (result > minimum && lines[result - 1].trim() === "") {
      result -= 1;
    }
    return result;
  }

  function parseCard(cardLines, columnId) {
    const match = cardLines[0].match(CARD_PATTERN);
    if (!match) {
      throw new Error(`Unable to parse card: ${cardLines[0]}`);
    }

    const detailValues = emptyDetailValues();
    const rawDetailLines = cardLines.slice(1);
    let previousDetailKey = "";

    rawDetailLines.forEach((line) => {
      const detailMatch = line.match(DETAIL_PATTERN);
      if (!detailMatch) {
        const continuation = previousDetailKey === "description"
          ? line.match(DESCRIPTION_CONTINUATION_PATTERN)
          : null;
        if (continuation) {
          detailValues.description += `\n${normalizeText(unescapeText(continuation[1], true), "line")}`;
          return;
        }
        previousDetailKey = "";
        return;
      }

      const key = DETAIL_KEY_BY_LABEL.get(detailMatch[1].trim().toLowerCase());
      previousDetailKey = key || "";
      if (key) {
        if (key === "diagramPicture" && detailMatch[2].trim().toLowerCase() !== "off") return;
        detailValues[key] = key === "description"
          ? normalizeText(unescapeText(detailMatch[2]), "line")
          : key === "diagramPicture" ? "off" : detailMatch[2].trim();
      }
    });
    detailValues.description = normalizeText(detailValues.description, "description");

    const card = {
      checked: match[1].trim().toLowerCase() === "x",
      id: match[2],
      title: match[3],
      priority: match[4],
      area: match[5],
      columnId,
      detailValues,
      rawDetailLines,
    };
    rememberCard(card, cardLines);
    return card;
  }

  function emptyDetailValues() {
    return { description: "", assignee: "" };
  }

  function serializeBoard(document, canonical = false) {
    validateBoard(document);
    const lines = document.lines.slice();
    if (!canonical && document.source === lines.join(document.newline)
      && document.columns.every(unchangedColumn)) return document.source;

    [...document.columns]
      .sort((left, right) => right.zoneStart - left.zoneStart)
      .forEach((column) => {
        if (!canonical && unchangedColumn(column)) return;
        const replacement = column.cards.length > 0
          ? serializeCards(column.cards, canonical)
          : ["<!-- empty -->"];
        lines.splice(column.zoneStart, column.zoneEnd - column.zoneStart, ...replacement);
      });

    return lines.join(document.newline);
  }

  function reconfigureColumns(document, columns) {
    validateBoard(document);
    const configuredColumns = normalizeColumns(columns);
    validateColumns(configuredColumns);
    if (sameMergeValue(document.columns.map((column) => ({ id: column.id, name: column.label })),
      configuredColumns.map((column) => ({ id: column.id, name: column.name })))) {
      return document;
    }

    const currentById = new Map(document.columns.map((column) => [column.id, column]));
    const configuredIds = new Set(configuredColumns.map((column) => column.id));
    const finalColumn = document.columns.at(-1);
    const trailingContent = document.lines.slice(finalColumn.zoneEnd);
    document.columns.forEach((column) => {
      if (!configuredIds.has(column.id) && column.cards.length > 0) {
        throw new Error(
          `${column.label} still contains ${column.cards.length} ticket${column.cards.length === 1 ? "" : "s"}. Move ${column.cards.length === 1 ? "it" : "them"} before removing this column.`,
        );
      }
    });

    const prefix = document.lines.slice(0, document.columns[0].headingIndex);
    const lines = prefix.slice();
    configuredColumns.forEach((configured, index) => {
      const current = currentById.get(configured.id);
      if (lines.length > 0 && lines.at(-1) !== "") {
        lines.push("");
      }
      lines.push(`## ${configured.name} <!-- ledgerboard-column:${configured.id} -->`);

      const preamble = current
        ? document.lines.slice(current.headingIndex + 1, current.zoneStart)
        : [""];
      if (preamble.length > 0) {
        lines.push(...preamble);
      }
      if (lines.at(-1) !== "") {
        lines.push("");
      }
      lines.push(...(current?.cards.length ? serializeCards(current.cards) : ["<!-- empty -->"]));
      if (current && current !== finalColumn) {
        lines.push(...document.lines.slice(current.zoneEnd, current.sectionEnd));
      }

      if (index < configuredColumns.length - 1) {
        lines.push("", "---", "");
      }
    });

    lines.push(...trailingContent);
    if (document.source.endsWith(document.newline) && lines.at(-1) !== "") {
      lines.push("");
    }
    return parseBoard(lines.join(document.newline));
  }

  function serializeCards(cards, canonical = false) {
    const lines = [];
    cards.forEach((card, index) => {
      if (index > 0) {
        lines.push("");
      }
      lines.push(...serializeCard(card, canonical));
    });
    return lines;
  }

  function serializeCard(card, canonical = false) {
    const snapshot = cardSources.get(card.rawDetailLines);
    if (!canonical && unchangedCard(card)) return snapshot.lines.slice();
    const checkbox = card.columnId === "done" || card.checked ? "x" : " ";
    const title = snapshot && snapshot.values.title === card.title ? card.title : serializeTitle(card.title, card.id);
    const lines = [
      `- [${checkbox}] ${card.id} — ${title} · ${card.priority} · area:${card.area}`,
    ];
    if (snapshot && snapshot.lines[0] === lines[0]) lines[0] = snapshot.lines[0];
    const emittedFields = new Set();
    let previousDetailKey = "";

    card.rawDetailLines.forEach((line) => {
      const detailMatch = line.match(DETAIL_PATTERN);
      if (!detailMatch) {
        if (previousDetailKey === "description" && DESCRIPTION_CONTINUATION_PATTERN.test(line)) {
          if (!canonical && snapshot && snapshot.values.description === card.detailValues.description) lines.push(line);
          return;
        }
        lines.push(line);
        previousDetailKey = "";
        return;
      }

      const key = DETAIL_KEY_BY_LABEL.get(detailMatch[1].trim().toLowerCase());
      if (!key) {
        lines.push(line);
        previousDetailKey = "";
        return;
      }

      emittedFields.add(key);
      const field = DETAIL_FIELDS.find((item) => item.key === key);
      if (key === "diagramPicture" && card.detailValues[key] !== "off") {
        previousDetailKey = key;
        return;
      }
      if (!canonical && snapshot && snapshot.values[key] === (card.detailValues[key] || "")) lines.push(line);
      else lines.push(...serializeDetailValue(field, card.detailValues[key]));
      previousDetailKey = key;
    });

    DETAIL_FIELDS.forEach((field) => {
      if (!emittedFields.has(field.key)) {
        lines.push(...serializeDetailValue(field, card.detailValues[field.key]));
      }
    });

    return lines;
  }

  function serializeDetailValue(field, value) {
    if (field.key === "diagramPicture" && value !== "off") return [];
    const normalized = normalizeText(value, field.key);
    if (!normalized) {
      return [];
    }
    if (field.key !== "description") {
      return [`    - **${field.label}:** ${normalized.trim()}`];
    }

    const [firstLine, ...continuationLines] = normalized.split("\n");
    return [
      `    - **${field.label}:**${firstLine ? ` ${escapeText(firstLine)}` : ""}`,
      ...continuationLines.map((line) => `      ${escapeText(line, true)}`),
    ];
  }

  function validateBoard(document) {
    const seenIds = new Set();
    const seenColumns = new Set();
    const issues = [];
    let ticketIssue = null;
    let duplicateId = null;

    if (!document || !Array.isArray(document.columns)
      || document.columns.length < MIN_COLUMNS || document.columns.length > MAX_COLUMNS) {
      throw new Error(`A board must contain between ${MIN_COLUMNS} and ${MAX_COLUMNS} columns.`);
    }

    document.columns.forEach((column) => {
      if (!COLUMN_ID_PATTERN.test(column.id || "")) {
        issues.push(`Invalid board column ID ${column.id || "empty"}.`);
      } else if (seenColumns.has(column.id)) {
        issues.push(`Duplicate board column ID ${column.id}.`);
      }
      seenColumns.add(column.id);
      column.cards.forEach((card) => {
        if (seenIds.has(card.id)) {
          issues.push(`Duplicate card ID ${card.id}.`);
          duplicateId = card.id;
        }
        seenIds.add(card.id);

        if (card.columnId !== column.id) {
          card.columnId = column.id;
        }
        if (column.id === "done" && !card.checked) {
          issues.push(`${card.id} must use [x] in Done.`);
          ticketIssue = { ticketId: card.id, field: "column" };
        }
        if (column.id !== "done" && card.checked) {
          issues.push(`${card.id} must use [ ] outside Done.`);
          ticketIssue = { ticketId: card.id, field: "column" };
        }
      });
    });

    if (issues.length > 0) {
      const error = new Error(issues.join("\n"));
      if (issues.length === 1 && ticketIssue) Object.assign(error, ticketIssue);
      if (duplicateId) Object.assign(error, { repairCode: "duplicate-card", ticketId: duplicateId });
      throw error;
    }

    return true;
  }

  function nextCardId(document, historyEvents = []) {
    const boardHighest = document.columns
      .flatMap((column) => column.cards)
      .reduce((maximum, card) => {
        const value = Number.parseInt(card.id.slice(3), 10);
        return Number.isFinite(value) ? Math.max(maximum, value) : maximum;
      }, 0);
    const historyHighest = historyEvents.reduce((maximum, event) => {
      const value = Number.parseInt(String(event.card || "").slice(3), 10);
      return Number.isFinite(value) ? Math.max(maximum, value) : maximum;
    }, 0);
    const highest = Math.max(boardHighest, historyHighest);
    return `AO-${String(highest + 1).padStart(3, "0")}`;
  }

  function createCard(document, values = {}) {
    return {
      checked: false,
      id: nextCardId(document, values.historyEvents),
      title: values.title || "Untitled ticket",
      priority: values.priority || "P2",
      area: values.area || "meta",
      columnId: values.columnId || document.columns[0]?.id,
      detailValues: { ...emptyDetailValues(), ...(values.detailValues || {}) },
      rawDetailLines: [],
    };
  }

  function duplicateCard(document, cardId, historyEvents = []) {
    const source = findCard(document, cardId);
    if (!source) {
      throw new Error(`Could not find ${cardId} to duplicate.`);
    }

    const duplicate = createCard(document, {
      historyEvents,
      title: `${source.card.title} (Copy)`,
      priority: source.card.priority,
      area: source.card.area,
      columnId: source.column.id,
      detailValues: { ...source.card.detailValues },
    });
    duplicate.checked = source.column.id === "done";
    duplicate.rawDetailLines = [...source.card.rawDetailLines];
    source.column.cards.splice(source.cardIndex + 1, 0, duplicate);
    validateBoard(document);
    return duplicate;
  }

  function findCard(document, cardId) {
    for (const column of document.columns) {
      const cardIndex = column.cards.findIndex((card) => card.id === cardId);
      if (cardIndex !== -1) {
        return { column, card: column.cards[cardIndex], cardIndex };
      }
    }
    return null;
  }

  function moveCard(document, cardId, targetColumnId, targetIndex) {
    const source = findCard(document, cardId);
    const target = document.columns.find((column) => column.id === targetColumnId);

    if (!source || !target) {
      throw new Error("Card or target column was not found.");
    }
    const isReorder = source.column === target;
    if (isReorder && targetIndex === source.cardIndex) {
      validateBoard(document);
      return source.card;
    }

    // `targetIndex` is expressed against the column as the caller sees it, before
    // the card is lifted out. Clamp against that length so an out-of-range index
    // is not reduced twice by the reorder adjustment below.
    const hasTargetIndex = Number.isInteger(targetIndex);
    const requestedIndex = hasTargetIndex
      ? Math.max(0, Math.min(targetIndex, target.cards.length))
      : target.cards.length;

    source.column.cards.splice(source.cardIndex, 1);
    source.card.columnId = target.id;
    source.card.checked = target.id === "done";
    let insertionIndex = requestedIndex;
    if (isReorder && hasTargetIndex && source.cardIndex < requestedIndex) {
      insertionIndex -= 1;
    }
    insertionIndex = Math.min(insertionIndex, target.cards.length);
    target.cards.splice(insertionIndex, 0, source.card);
    if (isReorder && source.cardIndex !== insertionIndex) {
      const ids = reorderedByDocument.get(document) || new Set();
      ids.add(cardId);
      reorderedByDocument.set(document, ids);
    }
    validateBoard(document);
    return source.card;
  }

  function parseHistory(markdown) {
    if (typeof markdown !== "string") {
      throw new TypeError("History content must be a string.");
    }

    const events = [];
    const warnings = [];
    const reportedFields = new Set();
    markdown.split(/\r?\n/).forEach((line, index) => {
      const match = line.match(/^ {4}(\{.*\})$/);
      if (!match) {
        return;
      }

      let event;
      try {
        event = JSON.parse(match[1]);
      } catch (error) {
        throw troubleFile(new Error(`Invalid history JSON on line ${index + 1}: ${error.message}`), "KANBAN-HISTORY.md");
      }
      try { validateHistoryEvent(event, index + 1); }
      catch (error) { throw troubleFile(error, "KANBAN-HISTORY.md"); }
      Object.keys(event).forEach((field) => {
        if (!HISTORY_EVENT_FIELDS.has(field) && !reportedFields.has(field)) {
          warnings.push(createDiagnostic(
            "unknown-history-field",
            "warning",
            `KANBAN-HISTORY.md field "${field}" is not interpreted by bundle format ${BUNDLE_FORMAT_VERSION}; LedgerBoard preserves the append-only source.`,
            index + 1,
            { field },
          ));
          reportedFields.add(field);
        }
      });
      events.push(event);
    });

    return {
      source: markdown,
      newline: markdown.includes("\r\n") ? "\r\n" : "\n",
      events,
      warnings,
    };
  }

  function appendHistory(markdown, events) {
    if (!Array.isArray(events) || events.length === 0) {
      return markdown;
    }
    events.forEach((event) => validateHistoryEvent(event));
    const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
    const separator = markdown.length > 0 && !markdown.endsWith(newline) ? newline : "";
    const lines = events.map((event) => `    ${JSON.stringify(event)}`).join(newline);
    return `${markdown}${separator}${lines}${newline}`;
  }

  function validateHistoryEvent(event, lineNumber) {
    const location = lineNumber ? ` on line ${lineNumber}` : "";
    if (!event || typeof event !== "object") {
      throw new Error(`History event${location} must be an object.`);
    }
    const timestamp = new Date(event.at || "");
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(event.at || "")
      || !Number.isFinite(timestamp.valueOf())) {
      throw new Error(`History event${location} requires an ISO timestamp.`);
    }
    if (!/^AO-\d{3,}$/.test(event.card || "")) {
      throw new Error(`History event${location} requires a card ID.`);
    }
    if (event.duplicatedFrom !== undefined) {
      if (event.event !== "created") {
        throw new Error(`Duplicate source history event${location} must be a creation.`);
      }
      if (!/^AO-\d{3,}$/.test(event.duplicatedFrom) || event.duplicatedFrom === event.card) {
        throw new Error(`History event${location} has an invalid duplicate source.`);
      }
    }
    if (!HISTORY_EVENTS.has(event.event)) {
      throw new Error(`History event${location} has an unsupported type.`);
    }
    ["from", "to"].forEach((field) => {
      if (event[field] !== undefined && !COLUMN_ID_PATTERN.test(event[field])) {
        throw new Error(`History event${location} has an invalid ${field} status.`);
      }
    });
    ["assignee", "previousAssignee"].forEach((field) => {
      if (event[field] !== undefined && event[field] !== null
        && !/^[a-z0-9][a-z0-9-]*$/.test(event[field])) {
        throw new Error(`History event${location} has an invalid ${field}.`);
      }
    });
    if (event.actor !== undefined && (typeof event.actor !== "string" || !event.actor.trim())) {
      throw new Error(`History event${location} has an invalid actor.`);
    }
    if (event.event === "updated" && event.changes?.includes("assignee")
      && (!Object.hasOwn(event, "previousAssignee") || !Object.hasOwn(event, "assignee"))) {
      throw new Error(`Assignment history event${location} requires previousAssignee and assignee.`);
    }
    return true;
  }

  function createBaselineEvents(document, at) {
    validateBoard(document);
    return document.columns.flatMap((column) => column.cards.map((card) => historyEvent(
      at,
      card,
      "baseline",
      { to: column.id },
    )));
  }

  function diffBoardEvents(before, after, at, duplicateSources = undefined, sourceCards = new Map(), reorderedCardIds = []) {
    validateBoard(before);
    validateBoard(after);
    const events = [];
    const beforeCards = boardCardMap(before);
    const afterCards = boardCardMap(after);
    const sourcesByDuplicate = normalizeDuplicateSources(duplicateSources, beforeCards, afterCards, sourceCards);
    const reordered = findReorderedCards(before, after, reorderedCardIds);

    afterCards.forEach((current, cardId) => {
      const previous = beforeCards.get(cardId);
      if (!previous) {
        const duplicatedFrom = sourcesByDuplicate.get(cardId);
        events.push(historyEvent(at, current.card, "created", {
          to: current.columnId,
          ...(duplicatedFrom ? { duplicatedFrom } : {}),
        }));
        return;
      }

      if (previous.columnId !== current.columnId) {
        events.push(historyEvent(at, current.card, "moved", {
          from: previous.columnId,
          to: current.columnId,
        }));
      } else if (reordered.has(cardId)) {
        events.push(historyEvent(at, current.card, "moved", {
          from: previous.columnId,
          to: current.columnId,
        }));
      }

      const changes = [];
      if (previous.card.title !== current.card.title) changes.push("title");
      if (previous.card.detailValues.description !== current.card.detailValues.description) changes.push("description");
      if (previous.card.area !== current.card.area) changes.push("area");
      if (previous.card.priority !== current.card.priority) changes.push("priority");
      const previousAssignee = previous.card.detailValues.assignee || null;
      const assignee = current.card.detailValues.assignee || null;
      if (previousAssignee !== assignee) changes.push("assignee");
      if (changes.length > 0) {
        events.push(historyEvent(at, current.card, "updated", {
          to: current.columnId,
          changes,
          ...(previousAssignee !== assignee ? { previousAssignee, assignee } : {}),
        }));
      }
    });

    beforeCards.forEach((previous, cardId) => {
      if (!afterCards.has(cardId)) {
        events.push(historyEvent(at, previous.card, "deleted", { from: previous.columnId }));
      }
    });

    return events;
  }

  function findReorderedCards(before, after, explicitIds) {
    if (!Array.isArray(explicitIds) || explicitIds.some((id) => typeof id !== "string" || !/^AO-\d{3,}$/.test(id))) {
      throw new Error("Reordered ticket metadata must contain valid card IDs.");
    }
    const known = new Set([...explicitIds, ...(reorderedByDocument.get(after) || [])]);
    const moved = new Set();
    for (const column of before.columns) {
      const next = after.columns.find((item) => item.id === column.id);
      if (!next) continue;
      const nextIds = new Set(next.cards.map((card) => card.id));
      const beforeIds = column.cards.map((card) => card.id).filter((id) => nextIds.has(id));
      const beforeSet = new Set(beforeIds);
      const afterIds = next.cards.map((card) => card.id).filter((id) => beforeSet.has(id));
      if (sameMergeValue(beforeIds, afterIds)) continue;
      const marked = [...known].filter((id) => beforeSet.has(id));
      if (marked.length) {
        // Adjacent swaps cannot reveal which ticket moved; the UI and model carry that identity.
        const beforeIndexes = new Map(beforeIds.map((id, index) => [id, index]));
        const afterIndexes = new Map(afterIds.map((id, index) => [id, index]));
        marked.filter((id) => beforeIndexes.get(id) !== afterIndexes.get(id)).forEach((id) => moved.add(id));
      } else {
        const stable = stableMergeIds(beforeIds, afterIds);
        afterIds.filter((id) => !stable.has(id)).forEach((id) => moved.add(id));
      }
    }
    return moved;
  }

  function boardCardMap(document) {
    return new Map(document.columns.flatMap((column) => column.cards.map((card) => [
      card.id,
      { card, columnId: column.id },
    ])));
  }

  function normalizeDuplicateSources(duplicateSources, beforeCards, afterCards, sourceCards) {
    if (duplicateSources === undefined) {
      return new Map();
    }
    if (!duplicateSources || typeof duplicateSources !== "object" || Array.isArray(duplicateSources)) {
      throw new Error("Duplicate sources must map duplicated card IDs to source card IDs.");
    }

    return new Map(Object.entries(duplicateSources).map(([cardId, sourceCardId]) => {
      if (!/^AO-\d{3,}$/.test(cardId) || !/^AO-\d{3,}$/.test(sourceCardId)) {
        throw new Error("Duplicate sources must use valid card IDs.");
      }
      if (cardId === sourceCardId) {
        throw new Error("A duplicated card cannot be its own source.");
      }
      if (beforeCards.has(cardId) || !afterCards.has(cardId)) {
        throw new Error(`Duplicate source metadata must identify a newly created card: ${cardId}.`);
      }
      if (!beforeCards.has(sourceCardId) && !afterCards.has(sourceCardId) && !sourceCards.has(sourceCardId)) {
        throw new Error(`Duplicate source card was not found: ${sourceCardId}.`);
      }
      return [cardId, sourceCardId];
    }));
  }

  function historyEvent(at, card, event, extra) {
    return {
      at,
      card: card.id,
      event,
      ...extra,
      ...(card.detailValues.assignee ? { assignee: card.detailValues.assignee } : {}),
      area: card.area,
      priority: card.priority,
      title: card.title,
    };
  }

  function buildAnalyticsOverview(document) {
    validateBoard(document);
    const columns = document.columns.map(({ id, label, cards }) => ({
      id, label, count: cards.length, cardIds: cards.map((card) => card.id),
    }));
    const completionColumn = columns.find((column) => column.id === "done") || null;
    const completed = completionColumn?.count || 0;
    const total = columns.reduce((sum, column) => sum + column.count, 0);
    const workload = new Map();
    const critical = [];
    document.columns.forEach((column) => {
      if (column.id === completionColumn?.id) return;
      column.cards.forEach((card) => {
        const assignee = card.detailValues.assignee || null;
        if (!workload.has(assignee)) workload.set(assignee, { assignee, cardIds: [] });
        workload.get(assignee).cardIds.push(card.id);
        if (card.priority === "P1") critical.push(card.id);
      });
    });
    return {
      total, completed, percent: total ? Math.round(completed * 100 / total) : 0,
      completionColumn: completionColumn ? { id: completionColumn.id, label: completionColumn.label } : null,
      columns, workload: [...workload.values()], critical,
    };
  }

  function buildAnalytics(document, historyEvents, options = {}) {
    validateBoard(document);
    const columns = document.columns.map(({ id, label }) => ({ id, label }));
    const completionColumn = columns.find((column) => column.id === "done") || null;
    const doneColumnId = completionColumn?.id || null;
    const now = options.now ? new Date(options.now) : new Date();
    if (!Number.isFinite(now.valueOf())) {
      throw new Error("Analytics requires a valid current timestamp.");
    }

    const timeZone = resolveAnalyticsTimeZone(options.timeZone);
    const dateFormatter = createDateKeyFormatter(timeZone);
    const range = resolveAnalyticsRange(options, now, dateFormatter);
    const filters = normalizeAnalyticsFilters(options.filters, columns);
    const allCards = document.columns.flatMap((column) => column.cards.map((card) => ({
      ...card,
      columnId: column.id,
      assignee: card.detailValues.assignee || null,
    })));
    const cards = allCards.filter((card) => cardMatchesFilters(card, filters));
    const cardsById = new Map(cards.map((card) => [card.id, card]));
    const indexedEvents = indexAnalyticsEvents(historyEvents, dateFormatter)
      .filter((item) => eventMatchesFilters(item.record, cardsById, filters));
    const history = analyzeHistory(indexedEvents, cardsById, now, columns);
    const activeCards = cards.filter((card) => !card.checked);
    const wipColumns = columns.filter((column) => column.id !== doneColumnId);
    const status = Object.fromEntries(columns.map((column) => [column.id, 0]));
    const priority = { P1: 0, P2: 0, P3: 0, P4: 0 };
    const labels = {};
    const assignees = {};
    const wipStatus = Object.fromEntries(wipColumns.map((column) => [column.id, 0]));
    const wipPriority = { P1: 0, P2: 0, P3: 0, P4: 0 };
    const wipLabels = {};
    const wipAssignees = {};

    cards.forEach((card) => {
      if (Object.hasOwn(status, card.columnId)) status[card.columnId] += 1;
      priority[card.priority] += 1;
      labels[card.area] = (labels[card.area] || 0) + 1;
      const key = card.assignee || "unassigned";
      assignees[key] = (assignees[key] || 0) + 1;
      if (!card.checked) {
        if (Object.hasOwn(wipStatus, card.columnId)) wipStatus[card.columnId] += 1;
        wipPriority[card.priority] += 1;
        wipLabels[card.area] = (wipLabels[card.area] || 0) + 1;
        wipAssignees[key] = (wipAssignees[key] || 0) + 1;
      }
    });

    const daily = range.dateKeys.map((date) => ({
      date,
      activity: 0,
      created: 0,
      completed: 0,
      reopened: 0,
      activityCardIds: [],
      createdCardIds: [],
      completedCardIds: [],
      reopenedCardIds: [],
    }));
    const dailyByDate = new Map(daily.map((bucket) => [bucket.date, bucket]));
    const previous = { activity: 0, created: 0, completed: 0, reopened: 0 };
    const previousCompletedCardIds = [];
    const rangeEvents = [];

    indexedEvents.forEach((item) => {
      if (item.record.event === "baseline") {
        return;
      }
      const bucket = dailyByDate.get(item.date);
      const counters = bucket || (isDateInRange(item.date, range.previousStart, range.previousEnd) ? previous : null);
      if (!counters) {
        return;
      }
      if (bucket) {
        rangeEvents.push(item);
      }
      counters.activity += 1;
      if (counters.activityCardIds) counters.activityCardIds.push(item.record.card);
      if (isCreated(item.record)) {
        counters.created += 1;
        if (counters.createdCardIds) counters.createdCardIds.push(item.record.card);
      }
      if (isCompletion(item.record, doneColumnId)) {
        counters.completed += 1;
        if (counters.completedCardIds) counters.completedCardIds.push(item.record.card);
        else previousCompletedCardIds.push(item.record.card);
      }
      if (isReopen(item.record, doneColumnId)) {
        counters.reopened += 1;
        if (counters.reopenedCardIds) counters.reopenedCardIds.push(item.record.card);
      }
    });

    const cycleTimes = completedFlowTimes(history.eventsByCard, doneColumnId);
    const aging = buildAging(
      activeCards,
      history.cardStates,
      history.lastMeaningfulEventByCard,
      now,
      columns,
    );
    const quality = buildDataQuality(activeCards, history, now);
    const workload = buildWorkload(activeCards, rangeEvents, cardsById, doneColumnId);
    const cumulativeFlow = buildCumulativeFlow(indexedEvents, range, columns);
    const completedInRange = daily.reduce((sum, bucket) => sum + bucket.completed, 0);
    const createdInRange = daily.reduce((sum, bucket) => sum + bucket.created, 0);
    const activityInRange = daily.reduce((sum, bucket) => sum + bucket.activity, 0);
    const reworkCount = daily.reduce((sum, bucket) => sum + bucket.reopened, 0);
    const reopenedCardIds = [...new Set(daily.flatMap((bucket) => bucket.reopenedCardIds))];
    const periodComparison = {
      current: { activity: activityInRange, created: createdInRange, completed: completedInRange, reopened: reworkCount },
      previous,
      completionChange: completedInRange - previous.completed,
      netWorkChange: createdInRange - completedInRange,
    };
    const insights = buildInsights({
      activeCards,
      status,
      aging,
      quality,
      cumulativeFlow,
      periodComparison,
      reworkCount,
      reopenedCardIds,
    });
    const forecast = buildForecast(activeCards.length, daily, range, options.forecastDate);
    const historySince = indexedEvents.length > 0
      ? indexedEvents.reduce((earliest, item) => item.timestamp < earliest.timestamp ? item : earliest).record.at
      : null;
    const recent = [...rangeEvents]
      .sort((left, right) => right.timestamp - left.timestamp || right.index - left.index)
      .slice(0, 12)
      .map((item) => item.record);

    return {
      total: cards.length,
      active: activeCards.length,
      done: doneColumnId ? status[doneColumnId] : cards.filter((card) => card.checked).length,
      blocked: status.blocked || 0,
      completionRate: cards.length === 0 ? 0 : Math.round(
        (cards.filter((card) => card.checked).length / cards.length) * 100,
      ),
      activeLabels: new Set(activeCards.map((card) => card.area)).size,
      activeEntities: new Set(activeCards.map((card) => card.area)).size,
      transitions: rangeEvents.filter((item) => item.record.event === "moved" && !isSameColumnMove(item.record)).length,
      completedInRange,
      createdInRange,
      activityInRange,
      reworkCount,
      reopenedCardIds,
      previousCompletedCardIds,
      medianCycleDays: cycleTimes.cycle.medianDays,
      status,
      priority,
      labels,
      entities: labels,
      assignees,
      wip: {
        total: activeCards.length,
        columns: wipColumns,
        status: wipStatus,
        priority: wipPriority,
        labels: wipLabels,
        entities: wipLabels,
        assignees: wipAssignees,
        cards: activeCards.map((card) => analyticsCard(card)),
      },
      completedWork: {
        column: completionColumn,
        total: completedInRange,
        throughput: aggregateAnalyticsBuckets(daily, options.aggregation),
        comparison: {
          current: completedInRange,
          previous: previous.completed,
          change: completedInRange - previous.completed,
        },
      },
      daily,
      throughput: aggregateAnalyticsBuckets(daily, options.aggregation),
      cumulativeFlow,
      cumulativeFlowEvents: [...indexedEvents].sort((left, right) => left.timestamp - right.timestamp || left.index - right.index)
        .map(({ date, record }) => ({ date, card: record.card, event: record.event, to: record.to, from: record.from })),
      leadTime: cycleTimes.lead,
      cycleTime: cycleTimes.cycle,
      timeInStatus: history.timeInStatus,
      aging,
      quality,
      workload,
      insights,
      forecast,
      comparison: periodComparison,
      recent,
      cards: cards.map((card) => analyticsCard(card)),
      historySince,
      historyEvents: indexedEvents.length,
      rangeDays: range.days,
      metadata: {
        timeZone,
        range,
        filters,
        historyCoverage: historySince
          ? "History-derived metrics exclude unrecorded activity before the first ledger event."
          : "No history is available yet. Time-based metrics need future recorded changes.",
      },
      definitions: {
        completion: doneColumnId
          ? `A completion is a created or moved event whose destination is ${completionColumn.label}, the configured completion column.`
          : "Completion metrics are unavailable until the board contains a completion column.",
        workInProgress: doneColumnId
          ? `Work in progress shows current tickets outside ${completionColumn.label}, the configured completion column.`
          : "Work in progress shows all current tickets because the board has no configured completion column.",
        completedWork: doneColumnId
          ? "Completed work counts recorded arrivals in the configured completion column during the selected period."
          : "Completed work is unavailable until the board contains a completion column.",
        leadTime: "Lead time runs from a recorded creation to the first recorded completion. Baselines are excluded.",
        cycleTime: "Cycle time runs from the first recorded move to the active column to the first recorded completion. Baselines are excluded.",
        aging: "Age runs from the latest recorded entry into the current status. A baseline is an observed lower bound, not a start date.",
        timeInStatus: "Only intervals with a recorded non-baseline entry and exit are included.",
        forecast: "Forecasts use observed completion throughput and describe a range, not a delivery promise.",
      },
    };
  }

  function resolveAnalyticsTimeZone(timeZone) {
    const candidate = typeof timeZone === "string" && timeZone.trim()
      ? timeZone
      : Intl.DateTimeFormat().resolvedOptions().timeZone || "Etc/UTC";
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format();
      return candidate;
    } catch {
      return "Etc/UTC";
    }
  }

  function createDateKeyFormatter(timeZone) {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }

  function analyticsDateKey(date, formatter) {
    const parts = Object.fromEntries(formatter.formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function resolveAnalyticsRange(options, now, formatter) {
    const end = normalizeDateKey(options.endDate) || analyticsDateKey(now, formatter);
    const requestedStart = normalizeDateKey(options.startDate);
    const requestedDays = Number.isInteger(options.days) && options.days > 0 ? options.days : 30;
    const start = requestedStart || addDaysToDateKey(end, -(requestedDays - 1));
    if (start > end) {
      throw new Error("Analytics start date must not be after its end date.");
    }
    const days = dateKeyDistance(start, end) + 1;
    if (days > 3660) {
      throw new Error("Analytics date ranges cannot exceed ten years.");
    }
    return {
      start,
      end,
      days,
      dateKeys: Array.from({ length: days }, (_, index) => addDaysToDateKey(start, index)),
      previousStart: addDaysToDateKey(start, -days),
      previousEnd: addDaysToDateKey(start, -1),
    };
  }

  function normalizeDateKey(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return null;
    }
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value ? value : null;
  }

  function addDaysToDateKey(dateKey, days) {
    const date = new Date(`${dateKey}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  function dateKeyDistance(start, end) {
    return Math.round((new Date(`${end}T00:00:00Z`) - new Date(`${start}T00:00:00Z`)) / 86400000);
  }

  function normalizeAnalyticsFilters(filters = {}, columns = []) {
    return {
      statuses: normalizeFilterValues(filters.statuses, columns.map((column) => column.id)),
      priorities: normalizeFilterValues(filters.priorities, ["P1", "P2", "P3", "P4"]),
      areas: normalizeFilterValues(filters.areas),
      assignees: normalizeFilterValues(filters.assignees, undefined, true),
      search: typeof filters.search === "string" ? filters.search.trim().toLocaleLowerCase() : "",
    };
  }

  function normalizeFilterValues(values, allowed, allowUnassigned = false) {
    if (!Array.isArray(values) || values.length === 0) {
      return [];
    }
    return [...new Set(values.filter((value) => typeof value === "string"
      && (allowUnassigned ? value === "unassigned" || value : true)
      && (!allowed || allowed.includes(value))))];
  }

  function cardMatchesFilters(card, filters) {
    if (filters.statuses.length > 0 && !filters.statuses.includes(card.columnId)) return false;
    if (filters.priorities.length > 0 && !filters.priorities.includes(card.priority)) return false;
    if (filters.areas.length > 0 && !filters.areas.includes(card.area)) return false;
    const assignee = card.assignee || "unassigned";
    if (filters.assignees.length > 0 && !filters.assignees.includes(assignee)) return false;
    if (filters.search) {
      const value = [card.id, card.title, card.area, card.assignee, card.detailValues.description]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase();
      if (!value.includes(filters.search)) return false;
    }
    return true;
  }

  function eventMatchesFilters(event, cardsById, filters) {
    if (cardsById.has(event.card)) {
      return true;
    }
    if (filters.statuses.length > 0 && !filters.statuses.includes(event.to || event.from || "")) return false;
    if (filters.priorities.length > 0 && !filters.priorities.includes(event.priority)) return false;
    if (filters.areas.length > 0 && !filters.areas.includes(event.area)) return false;
    const assignee = event.assignee || "unassigned";
    if (filters.assignees.length > 0 && !filters.assignees.includes(assignee)) return false;
    if (filters.search) {
      const value = [event.card, event.title, event.area, event.assignee].filter(Boolean).join(" ").toLocaleLowerCase();
      if (!value.includes(filters.search)) return false;
    }
    return true;
  }

  function indexAnalyticsEvents(historyEvents, formatter) {
    return historyEvents.map((record, index) => {
      const timestamp = new Date(record.at);
      return {
        record,
        index,
        timestamp,
        date: Number.isFinite(timestamp.valueOf()) ? analyticsDateKey(timestamp, formatter) : null,
      };
    }).filter((item) => item.date);
  }

  function isDateInRange(date, start, end) {
    return date >= start && date <= end;
  }

  function isCreated(event) {
    return event.event === "created";
  }

  function isSameColumnMove(event) {
    return event.event === "moved" && event.from !== undefined && event.from === event.to;
  }

  function isCompletion(event, doneColumnId) {
    return Boolean(doneColumnId)
      && (event.event === "created" || event.event === "moved")
      && event.to === doneColumnId
      && !isSameColumnMove(event);
  }

  function isReopen(event, doneColumnId) {
    return Boolean(doneColumnId)
      && event.event === "moved"
      && event.from === doneColumnId
      && event.to
      && event.to !== doneColumnId;
  }

  function analyzeHistory(indexedEvents, cardsById, now, columns) {
    const eventsByCard = new Map();
    indexedEvents.forEach((item) => {
      const events = eventsByCard.get(item.record.card) || [];
      events.push(item);
      eventsByCard.set(item.record.card, events);
    });

    const cardStates = new Map();
    const timeSamples = Object.fromEntries(columns.map((column) => [column.id, []]));
    const issues = [];
    const lastMeaningfulEventByCard = new Map();
    eventsByCard.forEach((events, cardId) => {
      events.sort((left, right) => left.timestamp - right.timestamp || left.index - right.index);
      let state = null;
      let startedAt = null;
      let startType = null;
      events.forEach((item) => {
        const event = item.record;
        if (event.event !== "baseline") {
          lastMeaningfulEventByCard.set(cardId, item);
        }
        if (isSameColumnMove(event)) return;
        if (event.from && state && event.from !== state) {
          issues.push({
            card: cardId,
            message: `Recorded from ${event.from}, but the prior known state is ${state}.`,
          });
        }
        const nextState = event.event === "deleted" ? null : event.to || state;
        if (nextState === state) {
          return;
        }
        addStatusDuration(timeSamples, state, startedAt, startType, item.timestamp);
        state = nextState;
        startedAt = nextState ? item.timestamp : null;
        startType = nextState ? event.event : null;
      });
      if (cardsById.has(cardId) && state === cardsById.get(cardId).columnId) {
        addStatusDuration(timeSamples, state, startedAt, startType, now);
        cardStates.set(cardId, { state, startedAt, startType, lastAt: events.at(-1)?.timestamp || null });
      }
    });

    return {
      eventsByCard,
      cardStates,
      issues,
      lastMeaningfulEventByCard,
      timeInStatus: columns.map((column) => ({
        status: column.id,
        ...durationStatistics(timeSamples[column.id]),
      })),
    };
  }

  function addStatusDuration(samples, status, startedAt, startType, endedAt) {
    if (!status || !startedAt || startType === "baseline") {
      return;
    }
    const durationDays = Math.max(0, (endedAt - startedAt) / 86400000);
    if (Number.isFinite(durationDays) && Object.hasOwn(samples, status)) {
      samples[status].push(durationDays);
    }
  }

  function completedFlowTimes(eventsByCard, doneColumnId) {
    const lead = [];
    const cycle = [];
    eventsByCard.forEach((events) => {
      let createdAt = null;
      let doingAt = null;
      let completed = false;
      events.forEach((item) => {
        const event = item.record;
        if (event.event === "created" && !createdAt) {
          createdAt = item.timestamp;
        }
        if (event.to === "doing" && event.event !== "baseline" && !isSameColumnMove(event) && !doingAt) {
          doingAt = item.timestamp;
        }
        if (!completed && isCompletion(event, doneColumnId)) {
          if (createdAt) {
            lead.push(Math.max(0, (item.timestamp - createdAt) / 86400000));
          }
          if (doingAt) {
            cycle.push(Math.max(0, (item.timestamp - doingAt) / 86400000));
          }
          completed = true;
        }
      });
    });
    return { lead: durationStatistics(lead), cycle: durationStatistics(cycle) };
  }

  function durationStatistics(values) {
    if (values.length === 0) {
      return { count: 0, averageDays: null, medianDays: null, p85Days: null };
    }
    return {
      count: values.length,
      averageDays: roundOne(values.reduce((sum, value) => sum + value, 0) / values.length),
      medianDays: percentile(values, 50),
      p85Days: percentile(values, 85),
    };
  }

  function percentile(values, percent) {
    const sorted = [...values].sort((left, right) => left - right);
    const position = (percent / 100) * (sorted.length - 1);
    const lower = Math.floor(position);
    const upper = Math.ceil(position);
    return roundOne(sorted[lower] + ((sorted[upper] - sorted[lower]) * (position - lower)));
  }

  function roundOne(value) {
    return Math.round(value * 10) / 10;
  }

  function buildAging(activeCards, cardStates, lastMeaningfulEventByCard, now, columns) {
    const known = [];
    const unknown = [];
    activeCards.forEach((card) => {
      const state = cardStates.get(card.id);
      if (!state || !state.startedAt) {
        unknown.push({ ...analyticsCard(card), reason: "No recorded entry into the current status." });
        return;
      }
      known.push({
        ...analyticsCard(card),
        ageDays: roundOne(Math.max(0, (now - state.startedAt) / 86400000)),
        lowerBound: state.startType === "baseline",
        basis: state.startType === "baseline" ? "Observed baseline" : `Entered ${card.columnId}`,
        lastActivityAt: lastMeaningfulEventByCard.get(card.id)?.record.at || null,
      });
    });
    known.sort((left, right) => right.ageDays - left.ageDays || left.id.localeCompare(right.id));
    return {
      items: known,
      unknown,
      stale: known.filter((item) => item.ageDays >= 14),
      byStatus: Object.fromEntries(columns
        .filter((column) => column.id !== "done")
        .map((column) => [column.id, known.filter((item) => item.columnId === column.id)])),
    };
  }

  function buildDataQuality(activeCards, history, now) {
    const missingDescriptions = activeCards
      .filter((card) => !card.detailValues.description.trim())
      .map(analyticsCard);
    const unassigned = activeCards
      .filter((card) => !card.assignee)
      .map(analyticsCard);
    const stale = activeCards
      .map((card) => {
        const item = history.lastMeaningfulEventByCard.get(card.id);
        return item
          ? { ...analyticsCard(card), staleDays: roundOne(Math.max(0, (now - item.timestamp) / 86400000)) }
          : { ...analyticsCard(card), staleDays: null, reason: "No recorded activity." };
      })
      .filter((item) => item.staleDays === null || item.staleDays >= 14);
    const titleGroups = new Map();
    activeCards.forEach((card) => {
      const key = card.title.trim().replace(/\s+/g, " ").toLocaleLowerCase();
      const group = titleGroups.get(key) || [];
      group.push(analyticsCard(card));
      titleGroups.set(key, group);
    });
    const duplicates = [...titleGroups.values()].filter((group) => group.length > 1);
    return {
      missingDescriptions,
      unassigned,
      stale,
      duplicates,
      historyIssues: history.issues,
      summary: {
        missingDescriptions: missingDescriptions.length,
        unassigned: unassigned.length,
        stale: stale.length,
        duplicateGroups: duplicates.length,
        historyIssues: history.issues.length,
      },
    };
  }

  function buildWorkload(activeCards, rangeEvents, cardsById, doneColumnId) {
    const entries = new Map();
    const include = (assignee) => {
      const key = assignee || "unassigned";
      if (!entries.has(key)) {
        entries.set(key, { assignee: key, active: 0, blocked: 0, completed: 0, cardIds: [] });
      }
      return entries.get(key);
    };
    activeCards.forEach((card) => {
      const item = include(card.assignee);
      item.active += 1;
      if (card.columnId === "blocked") item.blocked += 1;
      item.cardIds.push(card.id);
    });
    rangeEvents.filter((item) => isCompletion(item.record, doneColumnId)).forEach((item) => {
      const card = cardsById.get(item.record.card);
      include(item.record.assignee || card?.assignee).completed += 1;
    });
    return [...entries.values()].sort((left, right) => right.active - left.active || left.assignee.localeCompare(right.assignee));
  }

  function buildCumulativeFlow(indexedEvents, range, columns) {
    const states = new Map();
    const byDate = new Map();
    const columnIds = new Set(columns.map((column) => column.id));
    indexedEvents.forEach((item) => {
      const events = byDate.get(item.date) || [];
      events.push(item);
      byDate.set(item.date, events);
    });
    [...byDate.entries()]
      .filter(([date]) => date < range.start)
      .sort(([left], [right]) => left.localeCompare(right))
      .forEach(([, events]) => events.forEach((item) => applyStateEvent(states, item.record, columnIds)));

    return range.dateKeys.map((date) => {
      (byDate.get(date) || [])
        .sort((left, right) => left.timestamp - right.timestamp || left.index - right.index)
        .forEach((item) => applyStateEvent(states, item.record, columnIds));
      const counts = Object.fromEntries(columns.map((column) => [column.id, 0]));
      states.forEach((status) => {
        if (status && Object.hasOwn(counts, status)) counts[status] += 1;
      });
      return { date, ...counts, known: [...states.values()].filter(Boolean).length };
    });
  }

  function applyStateEvent(states, event, columnIds) {
    if (isSameColumnMove(event)) {
      return;
    } else if (event.event === "deleted") {
      states.delete(event.card);
    } else if (event.to && columnIds.has(event.to)) {
      states.set(event.card, event.to);
    }
  }

  function aggregateAnalyticsBuckets(daily, aggregation) {
    const mode = ["day", "week", "month"].includes(aggregation) ? aggregation : "day";
    if (mode === "day") {
      return daily.map((bucket) => ({ key: bucket.date, ...bucket }));
    }
    const buckets = new Map();
    daily.forEach((bucket) => {
      const key = mode === "week" ? startOfWeek(bucket.date) : bucket.date.slice(0, 7);
      const target = buckets.get(key) || {
        key,
        activity: 0,
        created: 0,
        completed: 0,
        reopened: 0,
        activityCardIds: [],
        createdCardIds: [],
        completedCardIds: [],
        reopenedCardIds: [],
      };
      target.activity += bucket.activity;
      target.created += bucket.created;
      target.completed += bucket.completed;
      target.reopened += bucket.reopened;
      target.activityCardIds.push(...bucket.activityCardIds);
      target.createdCardIds.push(...bucket.createdCardIds);
      target.completedCardIds.push(...bucket.completedCardIds);
      target.reopenedCardIds.push(...bucket.reopenedCardIds);
      buckets.set(key, target);
    });
    return [...buckets.values()];
  }

  function startOfWeek(dateKey) {
    const date = new Date(`${dateKey}T00:00:00Z`);
    const offset = (date.getUTCDay() + 6) % 7;
    return addDaysToDateKey(dateKey, -offset);
  }

  function buildInsights({ activeCards, status, aging, quality, cumulativeFlow, periodComparison, reworkCount, reopenedCardIds }) {
    const insights = [];
    if (status.doing > 3) {
      insights.push({
        id: "wip-limit",
        tone: "warning",
        title: "Doing exceeds its WIP limit",
        detail: `${status.doing} items are in Doing; the board limit is 3.`,
        action: "Review active work and return or finish an item before pulling more.",
        cardIds: activeCards.filter((card) => card.columnId === "doing").map((card) => card.id),
      });
    }
    if (status.blocked > 0) {
      insights.push({
        id: "blocked-work",
        tone: "warning",
        title: "Blocked work needs attention",
        detail: status.blocked === 1
          ? "1 active item is waiting for review or a dependency."
          : `${status.blocked} active items are waiting for review or dependencies.`,
        action: "Review blocked work and identify the next unblocker.",
        cardIds: activeCards.filter((card) => card.columnId === "blocked").map((card) => card.id),
      });
    }
    if (aging.stale.length > 0) {
      insights.push({
        id: "aging-work",
        tone: "warning",
        title: "Aging work is accumulating",
        detail: `${aging.stale.length} active item${aging.stale.length === 1 ? "" : "s"} have been in their current state for at least 14 recorded days.`,
        action: "Review aging work and decide whether to unblock, split, or return it to the queue.",
        cardIds: aging.stale.map((item) => item.id),
      });
    }
    if (quality.summary.unassigned > 0) {
      insights.push({
        id: "unassigned-work",
        tone: "info",
        title: "Active work is unassigned",
        detail: quality.summary.unassigned === 1
          ? "1 active item has no assignee."
          : `${quality.summary.unassigned} active items have no assignee.`,
        action: "Assign ownership where that will help work move.",
        cardIds: quality.unassigned.map((item) => item.id),
      });
    }
    if (reworkCount > 0) {
      insights.push({
        id: "rework",
        tone: "info",
        title: "Completed work returned to the board",
        detail: `${reworkCount} recorded reopen${reworkCount === 1 ? "" : "s"} occurred in the selected period.`,
        action: "Review reopened items for acceptance or handoff patterns.",
        cardIds: reopenedCardIds,
      });
    }
    if (cumulativeFlow.length > 1) {
      const start = cumulativeFlow[0];
      const end = cumulativeFlow.at(-1);
      if (end.next > start.next) {
        insights.push({
          id: "growing-queue",
          tone: "info",
          title: "The ready queue grew",
          detail: `Next increased from ${start.next} to ${end.next} recorded items during the selected period.`,
          action: "Confirm whether the queue reflects useful options or too much committed work.",
          cardIds: activeCards.filter((card) => card.columnId === "next").map((card) => card.id),
        });
      }
    }
    if (periodComparison.previous.completed > 0 && periodComparison.completionChange < 0) {
      insights.push({
        id: "throughput-change",
        tone: "info",
        title: "Completion throughput decreased",
        detail: `${Math.abs(periodComparison.completionChange)} fewer recorded completion${Math.abs(periodComparison.completionChange) === 1 ? "" : "s"} than the preceding equivalent period.`,
        action: "Review aging and blocked work before changing individual commitments.",
        cardIds: [],
      });
    }
    return insights;
  }

  function buildForecast(activeCount, daily, range, forecastDate) {
    const completed = daily.reduce((sum, bucket) => sum + bucket.completed, 0);
    if (range.days < 14 || completed < 5) {
      return {
        available: false,
        reason: "At least 14 days and 5 recorded completions are required for a cautious throughput forecast.",
      };
    }
    const weekly = aggregateAnalyticsBuckets(daily, "week").map((bucket) => bucket.completed);
    const slow = percentile(weekly, 25);
    const typical = percentile(weekly, 50);
    const fast = percentile(weekly, 75);
    const target = normalizeDateKey(forecastDate);
    const targetDays = target ? Math.max(0, dateKeyDistance(range.end, target)) : null;
    return {
      available: typical > 0,
      reason: typical > 0 ? null : "Recorded throughput is too uneven to form a useful range.",
      weeklyThroughput: { slow, typical, fast },
      finishRangeWeeks: {
        earliest: fast > 0 ? Math.ceil(activeCount / fast) : null,
        latest: slow > 0 ? Math.ceil(activeCount / slow) : null,
      },
      whatCanFinish: targetDays === null ? null : Math.floor((typical / 7) * targetDays),
      targetDate: target,
    };
  }

  function analyticsCard(card) {
    return {
      id: card.id,
      title: card.title,
      columnId: card.columnId,
      priority: card.priority,
      area: card.area,
      assignee: card.assignee || card.detailValues.assignee || null,
    };
  }

  function parseConfig(markdown) {
    return analyzeConfigSource(markdown).config;
  }

  function missingConfigComma(json) {
    // WebKit can report only "Expected '}'" and a script line, not a JSON location.
    const lines = json.split(/\r?\n/);
    const candidates = [];
    let previous = -1;
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index].trim();
      if (!line) continue;
      if (previous >= 0 && /[}\]"0-9]$|\b(?:true|false|null)$/.test(lines[previous].trim())
          && /^"(?:\\.|[^"\\])*"\s*:/.test(line)) candidates.push(previous);
      previous = index;
    }
    if (!candidates.length) return null;
    const fixed = lines.slice();
    for (const index of candidates) fixed[index] = fixed[index].replace(/\s*$/, ",$&");
    try { JSON.parse(fixed.join("\n")); } catch { return null; }
    return candidates[0];
  }

  function parseConfigJson(markdown) {
    if (typeof markdown !== "string") {
      throw new TypeError("Configuration content must be a string.");
    }
    const match = markdown.match(CONFIG_FENCE_PATTERN);
    if (!match) {
      throw new Error("KANBAN-CONFIG.md must contain one fenced JSON block.");
    }
    try { return JSON.parse(match[1]); }
    catch (error) {
      if (error.line !== undefined) error.line = undefined;
      const location = error.message.match(/\bline (\d+) column (\d+)\b/i);
      if (location) {
        const start = markdown.slice(0, match.index + match[0].indexOf(match[1])).split(/\r?\n/).length - 1;
        error.line = start + Number(location[1]);
        const jsonLines = match[1].split(/\r?\n/);
        const line = Number(location[1]);
        if (line > 1 && /expected .*[,]|expected .*after property value/i.test(error.message)
            && jsonLines[line - 1]?.slice(0, Number(location[2]) - 1).trim() === "") {
          error.line -= 1;
          error.code = "missing-config-comma";
        }
      } else {
        if (/expected .*[,}]|expected .*after property value/i.test(error.message)) {
          const comma = missingConfigComma(match[1]);
          if (comma !== null) {
            const start = markdown.slice(0, match.index + match[0].indexOf(match[1])).split(/\r?\n/).length - 1;
            error.line = start + comma + 1;
            error.code = "missing-config-comma";
          }
        }
        const unexpected = error.message.match(/Unexpected token '([^']+)',\s*([\s\S]*) is not valid JSON/i);
        if (unexpected && error.line === undefined) {
          const jsonLines = match[1].split(/\r?\n/);
          const excerpt = unexpected[2].replace(/^["']|["']$/g, "").replace(/^\.\.\.|\.\.\.$/g, "");
          const parts = excerpt.split(/\r?\n/).map((part) => part.replace(/^["']|["']$/g, "").trim())
            .filter((part) => part.length > 2 && part.includes(unexpected[1]));
          const index = jsonLines.findIndex((line) => parts.some((part) => line.includes(part)));
          if (index >= 0) {
            const start = markdown.slice(0, match.index + match[0].indexOf(match[1])).split(/\r?\n/).length - 1;
            error.line = start + index + 1;
          }
        }
      }
      throw troubleFile(error, "KANBAN-CONFIG.md");
    }
  }

  function replaceConfigJson(markdown, json) {
    const escaped = json.replace(/```/g, () => "\\u0060\\u0060\\u0060");
    const replacement = () => `\`\`\`json\n${escaped}\n\`\`\``;
    return CONFIG_FENCE_PATTERN.test(markdown) ? markdown.replace(CONFIG_FENCE_PATTERN, replacement)
      : `# Kanban Configuration\n\nManaged by the local Kanban page.\n\n${replacement()}\n`;
  }

  function analyzeConfigSource(markdown) {
    const conflict = gitConflict(markdown, BOARD_FILES[1]);
    if (conflict) throw conflict;
    const source = parseConfigJson(markdown);
    const declaredVersion = validateBundleVersion(source?.version, true);
    if (source && typeof source === "object"
      && Object.hasOwn(source, "entities") && Object.hasOwn(source, "customers")) {
      throw new Error(
        "KANBAN-CONFIG.md cannot contain both \"entities\" and legacy \"customers\"; "
        + "resolve the duplicate label directory before migrating.",
      );
    }

    const migrations = [];
    if (declaredVersion === null) {
      migrations.push(bundleMigration(
        "declare-version",
        `KANBAN-CONFIG.md does not declare a bundle version; it will be migrated to format ${BUNDLE_FORMAT_VERSION}.`,
        null,
      ));
    }
    let hasLegacyLabelField = false;
    if (source && typeof source === "object"
      && !Array.isArray(source.entities) && Array.isArray(source.customers)) {
      hasLegacyLabelField = true;
      migrations.push(bundleMigration(
        "rename-customers-to-entities",
        "KANBAN-CONFIG.md uses the legacy \"customers\" label directory; migrate it to the stable \"entities\" field.",
        declaredVersion,
      ));
    }
    if ((declaredVersion === null || hasLegacyLabelField)
      && (!Array.isArray(source?.people) || !Array.isArray(source?.columns))) {
      migrations.push(bundleMigration(
        "materialize-v1-defaults",
        "KANBAN-CONFIG.md omits canonical people or column defaults; materialize them without changing their stable IDs.",
        declaredVersion,
      ));
    }
    if (!hasLegacyLabelField && Array.isArray(source?.columns) && !Array.isArray(source?.people)) {
      throw new Error("Configuration requires a people array.");
    }

    const config = normalizeConfig(source);
    validateConfig(config);
    const warnings = [
      ...unknownConfigFieldWarnings(source),
      ...migrations.map((migration) => createDiagnostic(
        "bundle-migration-available",
        "warning",
        `${migration.description} Run LedgerBoard: Repair Board Bundle to preview it before writing.`,
        null,
        { migration: migration.code },
      )),
    ];
    return {
      source,
      config,
      declaredVersion,
      migrations,
      warnings,
    };
  }

  function bundleMigration(code, description, fromVersion) {
    return {
      code,
      description,
      fromVersion,
      toVersion: BUNDLE_FORMAT_VERSION,
    };
  }

  function validateBundleVersion(version, allowMissing = false) {
    if (version === undefined && allowMissing) {
      return null;
    }
    if (!Number.isInteger(version) || version < 1) {
      const error = new Error("KANBAN-CONFIG.md bundle version must be a positive integer.");
      error.code = "invalid-bundle-version";
      throw error;
    }
    if (!SUPPORTED_BUNDLE_VERSIONS.includes(version)) {
      const supported = SUPPORTED_BUNDLE_VERSIONS.join(", ");
      const error = new Error(
        `Bundle format ${version} is not supported by this LedgerBoard; it supports version ${supported}. `
        + "Open the bundle with a compatible LedgerBoard release. No files were changed.",
      );
      error.code = "unsupported-bundle-version";
      error.bundleVersion = version;
      error.supportedBundleVersions = [...SUPPORTED_BUNDLE_VERSIONS];
      throw error;
    }
    return version;
  }

  function unknownConfigFieldWarnings(source) {
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      return [];
    }

    const paths = [];
    collectUnknownPaths(source, CONFIG_FIELDS, "", paths);
    collectUnknownPaths(source.workspace, WORKSPACE_FIELDS, "workspace.", paths);
    collectUnknownPaths(source.appearance, APPEARANCE_FIELDS, "appearance.", paths);
    collectArrayUnknownPaths(source.entities, DIRECTORY_FIELDS, "entities", paths);
    collectArrayUnknownPaths(source.customers, DIRECTORY_FIELDS, "customers", paths);
    collectArrayUnknownPaths(source.people, DIRECTORY_FIELDS, "people", paths);
    collectArrayUnknownPaths(source.columns, COLUMN_FIELDS, "columns", paths);
    return paths.map((field) => createDiagnostic(
      "unknown-config-field",
      "warning",
      `KANBAN-CONFIG.md field "${field}" is not interpreted by bundle format ${BUNDLE_FORMAT_VERSION}; LedgerBoard preserves it during serialization.`,
      null,
      { field },
    ));
  }

  function collectUnknownPaths(value, known, prefix, paths) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return;
    }
    Object.keys(value).forEach((field) => {
      if (!known.has(field)) {
        paths.push(`${prefix}${field}`);
      }
    });
  }

  function collectArrayUnknownPaths(values, known, prefix, paths) {
    if (!Array.isArray(values)) {
      return;
    }
    values.forEach((value, index) => collectUnknownPaths(
      value,
      known,
      `${prefix}[${index}].`,
      paths,
    ));
  }

  function serializeConfig(markdown, config) {
    const normalized = normalizeConfig(config);
    validateConfig(normalized);
    if (CONFIG_FENCE_PATTERN.test(markdown)) {
      const source = analyzeConfigSource(markdown);
      if (source.declaredVersion !== null && !Object.hasOwn(source.source, "customers")
        && sameMergeValue(source.config, normalized)) return markdown;
    }
    const json = JSON.stringify(normalized, null, 2);
    return replaceConfigJson(markdown, json);
  }

  function validateConfig(config) {
    if (!config || typeof config !== "object") {
      throw new Error("Kanban configuration must be an object.");
    }
    if (!config.workspace || typeof config.workspace.name !== "string") {
      throw new Error("Configuration requires workspace.name.");
    }
    validateBundleVersion(config.version, true);
    if (!Array.isArray(config.entities)) {
      throw new Error("Configuration requires the stable entities array used to store labels.");
    }
    if (!Array.isArray(config.people)) {
      throw new Error("Configuration requires a people array.");
    }
    if (!Array.isArray(config.columns)) {
      throw new Error("Configuration requires a columns array.");
    }

    validateDirectory(config.entities, "label", true);
    validateDirectory(config.people, "person", true);
    validateColumns(config.columns);
    return true;
  }

  function validateColumns(columns) {
    if (!Array.isArray(columns)) {
      throw new Error("Configuration requires a columns array.");
    }
    if (columns.length < MIN_COLUMNS) {
      throw new Error(`A board must have at least ${MIN_COLUMNS} column.`);
    }
    if (columns.length > MAX_COLUMNS) {
      throw new Error(`A board can have a maximum of ${MAX_COLUMNS} columns.`);
    }

    const ids = new Set();
    const names = new Set();
    columns.forEach((column) => {
      if (!column || typeof column !== "object" || !COLUMN_ID_PATTERN.test(column.id || "")) {
        throw new Error(`Invalid column ID: ${column?.id || "empty"}.`);
      }
      if (ids.has(column.id)) {
        throw new Error(`Duplicate column ID: ${column.id}.`);
      }

      const name = typeof column.name === "string" ? column.name.trim() : "";
      if (!name) {
        throw new Error("Column names cannot be blank.");
      }
      if (name.length > MAX_COLUMN_NAME_LENGTH) {
        throw new Error(`Column names must be ${MAX_COLUMN_NAME_LENGTH} characters or fewer.`);
      }
      if (/[\u0000-\u001F\u007F]/.test(name) || /<!--|--!?>/.test(name)) {
        throw new Error("Column names cannot include control characters or Markdown markers.");
      }

      const nameKey = name.toLocaleLowerCase();
      if (names.has(nameKey)) {
        throw new Error("Column names must be unique without regard to case.");
      }
      ids.add(column.id);
      names.add(nameKey);
    });
  }

  function validateDirectory(items, type, requireName) {
    const ids = new Set();
    const names = new Set();
    items.forEach((item) => {
      if (!item || typeof item !== "object") {
        throw new Error(`Invalid ${type} entry.`);
      }
      if (!/^[a-z0-9][a-z0-9-]*$/.test(item.id || "")) {
        throw new Error(`Invalid ${type} ID: ${item.id || "empty"}.`);
      }
      if (ids.has(item.id)) {
        if (type === "label") {
          throw new Error(
            `Label ID "${item.id}" is used by more than one label. `
            + "Give one label a different ID and update tickets that use it.",
          );
        }
        throw new Error(`Duplicate ${type} ID: ${item.id}.`);
      }
      const name = typeof item.name === "string" ? item.name.trim() : "";
      if (requireName && !name) {
        if (type === "label") {
          throw new Error("Label names cannot be blank. Enter a label name.");
        }
        throw new Error(`Invalid name for ${item.id}.`);
      }
      if (type === "label") {
        const nameKey = name.toLocaleLowerCase();
        if (names.has(nameKey)) {
          throw new Error(
            `Duplicate label name "${name}". Labels are matched without regard to case or surrounding whitespace. `
            + "Rename one label in KANBAN-CONFIG.md while keeping label IDs unchanged so ticket references remain valid.",
          );
        }
        names.add(nameKey);
      }
      if (!/^#[0-9a-f]{6}$/i.test(item.color || "")) {
        throw new Error(`Invalid color for ${item.id}.`);
      }
      ids.add(item.id);
    });
  }

  function normalizeConfig(config) {
    if (!config || typeof config !== "object") {
      return config;
    }
    if (Object.hasOwn(config, "entities") && Object.hasOwn(config, "customers")) {
      throw new Error(
        "KANBAN-CONFIG.md cannot contain both \"entities\" and legacy \"customers\"; "
        + "resolve the duplicate label directory before migrating.",
      );
    }

    const normalized = Object.hasOwn(config, "version") && config.version !== undefined
      ? { ...config }
      : { version: BUNDLE_FORMAT_VERSION, ...config };
    if (config.version === undefined) {
      normalized.version = BUNDLE_FORMAT_VERSION;
    }
    if (!Array.isArray(normalized.entities) && Array.isArray(normalized.customers)) {
      normalized.entities = normalized.customers;
    }
    if (!Array.isArray(normalized.people)) {
      normalized.people = [];
    }
    if (normalized.workspace && typeof normalized.workspace === "object") {
      normalized.workspace = { ...normalized.workspace };
      for (const field of ["name", "boardTitle"]) {
        if (typeof normalized.workspace[field] === "string") {
          normalized.workspace[field] = normalizeText(normalized.workspace[field]);
        }
      }
    }
    normalized.entities = normalizeDirectory(normalized.entities);
    normalized.people = normalizeDirectory(normalized.people);
    normalized.columns = normalizeColumns(normalized.columns);
    delete normalized.customers;
    return normalized;
  }

  function normalizeDirectory(items) {
    if (!Array.isArray(items)) {
      return items;
    }
    return items.map((item) => {
      if (!item || typeof item !== "object") {
        return item;
      }
      return {
        ...item,
        name: typeof item.name === "string" ? normalizeText(item.name) : item.name,
      };
    });
  }

  function normalizeColumns(columns) {
    const source = Array.isArray(columns)
      ? columns
      : COLUMNS.map(({ id, label }) => ({ id, name: label }));
    return source.map((column) => {
      if (!column || typeof column !== "object") {
        return column;
      }
      return {
        ...column,
        name: typeof column.name === "string" ? normalizeText(column.name) : column.name,
      };
    });
  }

  function computerTimeZone() {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Etc/UTC";
  }

  function createDefaultConfig(timeZone = "Etc/UTC") {
    return {
      version: BUNDLE_FORMAT_VERSION,
      workspace: {
        name: "My Workspace",
        boardTitle: "LedgerBoard",
        timezone: timeZone,
      },
      appearance: {
        accent: "#e24a35",
        density: "comfortable",
      },
      entities: [
        { id: "meta", name: "Internal", color: "#167d74" },
      ],
      people: [],
      columns: COLUMNS.map(({ id, label }) => ({ id, name: label })),
    };
  }

  function createDraftBundle({ timeZone } = {}) {
    const config = createDefaultConfig(timeZone);
    config.workspace.boardTitle = "Untitled board";
    config.appearance.accent = "#f56843";
    config.entities = [
      { id: "general", name: "General", color: "#d65330" },
      { id: "design", name: "Design", color: "#7857c7" },
      { id: "engineering", name: "Engineering", color: "#3570c8" },
      { id: "content", name: "Content", color: "#1e8668" },
    ];
    return {
      boardSource: BOARD_TEMPLATE,
      configSource: serializeConfig("", config),
      historySource: HISTORY_TEMPLATE,
    };
  }

  function planBundleMigration(boardSource, configSource, historySource) {
    const configAnalysis = analyzeConfigSource(configSource);
    const migratedConfigSource = configAnalysis.migrations.length > 0
      ? serializeConfig(configSource, configAnalysis.config)
      : configSource;
    const validation = validateBundleSources(
      boardSource,
      migratedConfigSource,
      historySource,
    );
    return {
      boardSource,
      configSource: migratedConfigSource,
      historySource,
      sourceVersion: configAnalysis.declaredVersion,
      targetVersion: configAnalysis.config.version,
      migrations: configAnalysis.migrations,
      changed: migratedConfigSource !== configSource,
      warnings: validation.warnings,
    };
  }

  return {
    BUNDLE_FORMAT_VERSION,
    COLUMNS,
    MAX_COLUMNS,
    MAX_COLUMN_NAME_LENGTH,
    MAX_TITLE_LENGTH,
    MAX_DESCRIPTION_LENGTH,
    MIN_COLUMNS,
    analyzeBoardSource,
    appendHistory,
    boardTrouble,
    bundleFile,
    buildAnalytics,
    buildAnalyticsOverview,
    createCard,
    createBaselineEvents,
    createDefaultConfig,
    createDraftBundle,
    computerTimeZone,
    diffBoardEvents,
    describeBundleChanges,
    duplicateCard,
    findCard,
    mergeBoardBundles,
    completeBundle,
    fieldQuestion,
    boardQuestions,
    ticketConflict,
    configQuestionPath: questionPath,
    questionValue,
    applyBoardQuestions,
    setTicketQuestion,
    setConfigQuestion,
    reconcileBoardQuestions,
    reconcileFileBundle,
    chooseBoardQuestions,
    renumberBoardQuestions,
    sameMergeValue,
    renumberTickets,
    renumberHistory,
    incomingNumbers,
    savedNumbers,
    arrivedBoard,
    arrivedConfig,
    moveCard,
    nextCardId,
    normalizeBoardSource,
    normalizeText,
    planBundleMigration,
    planBundleRepair,
    repairStepCodes,
    repairStepAction,
    planBundleSave,
    planBundleMergeSave,
    parseBoard,
    parseConfig,
    parseHistory,
    reconfigureColumns,
    resolveAnalyticsTimeZone,
    serializeBoard,
    serializeConfig,
    SUPPORTED_BUNDLE_VERSIONS,
    ticketTextIssue,
    validateBundleSources,
    validateBoard,
    validateConfig,
  };
});