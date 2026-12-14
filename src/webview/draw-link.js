(function initDrawLink(root, factory) {
  const drawNote = typeof module === "object" && module.exports
    ? require("./draw-note.js")
    : root.LedgerBoardDrawNote;
  const api = factory(drawNote);

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.LedgerBoardDrawLink = api;
})(globalThis, function createDrawLink(drawNote) {
  "use strict";

  // Ticket-to-note association and save planning shared by every host. Pure:
  // no I/O, no DOM. The association rule is documented in docs/draw-notes.md.
  const TICKET_ID_PATTERN = /^AO-\d{3,}$/;
  const NOTE_DIRECTORY = "draw";
  const BOARD_LINK = "../BOARD.md";
  const MAX_TITLE_LENGTH = 200;
  const DEFAULT_FLOW = [
    "```mermaid",
    "flowchart LR",
    "    current[\"Current step\"]",
    "    next_step[\"Next step\"]",
    "    current --> next_step",
    "```",
  ].join("\n");

  function assertTicketId(id) {
    if (typeof id !== "string" || !TICKET_ID_PATTERN.test(id)) {
      throw new Error(`A decision note can only be linked to a ticket ID such as AO-001, not ${JSON.stringify(id)}.`);
    }
  }

  /** File name of a ticket's decision note inside the board's draw folder. */
  function noteFileNameForTicket(id) {
    assertTicketId(id);
    return `${id.toLowerCase()}.md`;
  }

  /** Board-relative path of a ticket's decision note, with `/` separators. */
  function notePathForTicket(id) {
    return `${NOTE_DIRECTORY}/${noteFileNameForTicket(id)}`;
  }

  function cleanTitle(title, fallback) {
    const text = String(title ?? "")
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^#+\s*/, "")
      .slice(0, MAX_TITLE_LENGTH)
      .trim();
    return text || fallback;
  }

  function noteBody(title, ticketLine) {
    return [
      drawNote.MARKER,
      `# ${title}`,
      "",
      ...(ticketLine ? [ticketLine, ""] : []),
      "## Reason",
      "",
      "Say what changes and why, in one or two sentences.",
      "",
      "## Unchanged",
      "",
      "Say what must stay the same, such as a path that remains synchronous.",
      "",
      "## Flow",
      "",
      DEFAULT_FLOW,
      "",
    ].join("\n");
  }

  /** A new supported note linked to a ticket on the board that contains its draw folder. */
  function createTicketNote({ id, title } = {}) {
    assertTicketId(id);
    return noteBody(cleanTitle(title, `Decision for ${id}`), `Ticket: [${id}](${BOARD_LINK})`);
  }

  /** A new supported note with no ticket line. */
  function createStandaloneNote({ title } = {}) {
    return noteBody(cleanTitle(title, "Name the design decision"), null);
  }

  function normalizeFromDrawFolder(link) {
    const parts = [NOTE_DIRECTORY];
    for (const part of String(link).split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (parts.length === 0) return null;
        parts.pop();
      } else {
        parts.push(part);
      }
    }
    return parts.join("/");
  }

  /**
   * Describe how a note found at a ticket's note path relates to that ticket.
   * Only `linked` and `location-only` are associated with the ticket; every
   * other status names a recovery. Never follows links or reads other files.
   */
  function classifyTicketNote(source, ticketId) {
    assertTicketId(ticketId);
    const path = notePathForTicket(ticketId);
    const note = drawNote.parseNote(source);
    if (note.diagnostics.some((item) => item.code === "missing-profile-marker")) {
      return {
        status: "not-a-note",
        associated: false,
        noteStatus: note.status,
        message: `${path} exists but is ordinary Markdown, not a Draw note. It is shown read-only and is never replaced.`,
      };
    }
    const ticket = note.ticket;
    if (!ticket) {
      const invalidTicket = note.diagnostics.find((item) => item.code.includes("ticket"));
      return {
        status: invalidTicket ? "invalid-ticket" : "unlinked",
        associated: false,
        noteStatus: note.status,
        message: invalidTicket
          ? `${path} has a Ticket: line LedgerBoard cannot read: ${invalidTicket.message}`
          : `${path} has no Ticket: line, so it is not linked to ${ticketId}. Add Ticket: [${ticketId}](${BOARD_LINK}) to link it.`,
      };
    }
    if (ticket.kind === "link") {
      return {
        status: "external-link",
        associated: false,
        noteStatus: note.status,
        message: `${path} links to an external issue instead of ${ticketId}. The link is not followed.`,
      };
    }
    if (ticket.id !== ticketId) {
      return {
        status: "other-ticket",
        associated: false,
        noteStatus: note.status,
        linkedTicket: ticket.id,
        message: `${path} is linked to ${ticket.id}, not ${ticketId}. It may have been moved or renamed; it is not replaced.`,
      };
    }
    if (ticket.board === null) {
      return {
        status: "location-only",
        associated: true,
        noteStatus: note.status,
        message: `${path} names ${ticketId} without a board path, so it is linked only by its location. Use Ticket: [${ticketId}](${BOARD_LINK}) to make the link unambiguous.`,
      };
    }
    if (normalizeFromDrawFolder(ticket.board) !== "BOARD.md") {
      return {
        status: "other-board",
        associated: false,
        noteStatus: note.status,
        board: ticket.board,
        message: `${path} names ${ticketId} on another board (${ticket.board}). It may have been copied or moved; it is not replaced.`,
      };
    }
    return { status: "linked", associated: true, noteStatus: note.status, message: "" };
  }

  /**
   * Decide whether a save may write. `base` is the exact text the user opened
   * (null when the file was absent and a new file was explicitly chosen);
   * `current` is the text read immediately before writing (null when absent).
   * This is a reread, not an atomic conditional write.
   */
  function planNoteSave({ base, current, proposed }) {
    if (typeof proposed !== "string") {
      throw new Error("A note save needs the proposed text.");
    }
    if (current === proposed) {
      return { action: "unchanged" };
    }
    if (base === null || base === undefined) {
      return current === null || current === undefined
        ? { action: "create" }
        : { action: "conflict", reason: "created" };
    }
    if (current === null || current === undefined) {
      return { action: "conflict", reason: "removed" };
    }
    return current === base ? { action: "write" } : { action: "conflict", reason: "changed" };
  }

  function describeConflict(reason, path) {
    const name = path || "The note";
    if (reason === "created") {
      return `${name} was created by something else after you opened this new note. Both versions are kept; compare them, reload the file, or download your version.`;
    }
    if (reason === "removed") {
      return `${name} was moved or deleted after you opened it. Your version is kept here; download it or save it as a new file.`;
    }
    return `${name} changed outside LedgerBoard after you opened it. Both versions are kept; compare them, reload the file, or download your version.`;
  }

  /** A download name for a note: the note's own file name, else a slug of its title. */
  function downloadFileName(source, path) {
    if (typeof path === "string" && /\.md$/i.test(path)) {
      return path.split("/").pop();
    }
    const title = drawNote.parseNote(String(source ?? "")).title || "decision-note";
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
    return `${slug || "decision-note"}.md`;
  }

  return {
    NOTE_DIRECTORY,
    BOARD_LINK,
    TICKET_ID_PATTERN,
    noteFileNameForTicket,
    notePathForTicket,
    createTicketNote,
    createStandaloneNote,
    classifyTicketNote,
    planNoteSave,
    describeConflict,
    downloadFileName,
  };
});
