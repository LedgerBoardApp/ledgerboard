(function defineOneDriveDiagramPanel(root) {
  "use strict";

  function create(editor) {
    const byId = (suffix) => document.getElementById(`diagramOneDrive${suffix}`);
    const panel = byId("Versions");
    const status = byId("Status");
    const connect = byId("Connect");
    const save = byId("Save");
    const list = byId("List");
    const disconnect = byId("Disconnect");
    const reconcile = byId("Reconcile");
    const items = byId("ListItems");
    let connected = false;
    let pending = false;
    let busy = false;
    let parent = null;
    let attemptedId;

    function update() {
      connect.hidden = connected;
      connect.disabled = busy;
      list.hidden = disconnect.hidden = save.hidden = !connected;
      list.disabled = disconnect.disabled = busy;
      save.disabled = busy || pending || !editor.isOpen();
      reconcile.hidden = !connected || !pending;
      reconcile.disabled = busy;
      items.inert = busy;
    }

    async function request(action, data) {
      const result = await editor.request(`diagramOneDrive${action}`, data);
      if (typeof result.connected === "boolean") {
        connected = result.connected;
        pending = result.pending;
      }
      if (!result.ok) status.textContent = result.message || "The OneDrive version operation did not complete.";
      return result;
    }

    async function run(operation, returnFocus) {
      if (busy) return;
      busy = true;
      const focus = document.activeElement;
      update();
      try {
        await operation();
      } finally {
        busy = false;
        update();
        if (returnFocus && (document.activeElement === document.body || document.activeElement === focus)) returnFocus.focus();
      }
    }

    async function refresh(message) {
      const result = await request("List");
      if (!result.ok) {
        if (message) status.textContent = `${message} ${status.textContent}`;
        return;
      }
      items.replaceChildren(...result.versions.map((version) => {
        const row = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "diagram-outline-item";
        const date = typeof version.created === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(version.created)
          ? ` (${version.created.slice(0, 10)} ${version.created.slice(11, 19)} UTC)` : "";
        button.textContent = `Open version ${version.id.slice(0, 8)}${date}`;
        button.addEventListener("click", () => void run(async () => {
          const { sequence } = editor.current();
          const opened = await request("Open", { version: version.name });
          if (!opened.ok) return;
          if (editor.openVersion({ name: opened.title, source: opened.source }, sequence)) {
            parent = { id: editor.current().id, version: version.name };
            status.textContent = "Verified and opened as an unsaved local copy.";
          } else {
            status.textContent = "The current diagram stayed open. Choose the OneDrive version again to retry.";
          }
        }, button));
        row.append(button);
        if (version.sibling) {
          const note = document.createElement("small");
          note.textContent = "Sibling head: this diagram has more than one latest version.";
          row.append(note);
        }
        return row;
      }));
      status.textContent = message || (result.versions.length
        ? `${result.versions.length} OneDrive diagram versions.` : "No OneDrive diagram versions yet.");
    }

    async function completeSave(result) {
      if (!result.ok) return;
      parent = { id: attemptedId, version: result.version };
      attemptedId = undefined;
      status.textContent = "OneDrive version saved and verified.";
      await refresh(status.textContent);
    }

    connect.addEventListener("click", () => void run(async () => {
      const result = await request("Connect");
      if (result.ok) await refresh();
    }, list));
    save.addEventListener("click", () => {
      const source = editor.versionSnapshot();
      if (!source) {
        status.textContent = "Finish editing the diagram before saving a OneDrive version.";
        return;
      }
      if (!root.confirm("Save a new version of the open diagram to OneDrive? No board files will be sent.")) return;
      void run(async () => {
        attemptedId = editor.current().id;
        await completeSave(await request("Save", {
          source,
          parent: parent?.id === attemptedId ? parent.version : undefined,
        }));
      }, list);
    });
    list.addEventListener("click", () => void run(() => refresh(), list));
    reconcile.addEventListener("click", () => void run(async () => {
      await completeSave(await request("Reconcile"));
    }, list));
    disconnect.addEventListener("click", () => void run(async () => {
      const result = await request("Disconnect");
      if (!connected) {
        items.replaceChildren();
        parent = null;
        attemptedId = undefined;
      }
      if (result.ok) status.textContent = "Disconnected. No OneDrive files were deleted.";
    }, connect));

    return {
      async start() { panel.hidden = !(await request("Status")).available; },
      update,
    };
  }

  root.LedgerBoardDiagramOneDrivePanel = Object.freeze({ create });
})(window);
