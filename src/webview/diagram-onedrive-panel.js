(function defineOneDriveDiagramPanel(root) {
  "use strict";

  function create(editor, { standalone = false } = {}) {
    const byId = (suffix) => document.getElementById(`diagramOneDrive${suffix}`);
    const panel = byId("Versions");
    const status = byId("Status");
    const connect = byId("Connect");
    const save = byId("Save");
    const list = byId("List");
    const disconnect = byId("Disconnect");
    const reconcile = byId("Reconcile");
    const items = byId("ListItems");
    const config = byId("Config");
    const clientField = byId("ClientField");
    const client = byId("Client");
    const myDrive = byId("MyDrive");
    const folderControls = byId("FolderControls");
    const path = byId("Path");
    const useFolder = byId("Folder");
    const createFolder = byId("CreateFolder");
    const folderStatus = byId("FolderStatus");
    let connected = false;
    let pending = false;
    let busy = false;
    let parent = null;
    let attemptedId;
    let folder = "";
    clientField.hidden = !standalone;

    function update() {
      connect.hidden = connected;
      connect.disabled = busy;
      config.hidden = connected;
      client.disabled = myDrive.disabled = busy;
      list.hidden = disconnect.hidden = save.hidden = !connected;
      list.disabled = disconnect.disabled = busy;
      save.disabled = busy || pending || !editor.isOpen();
      reconcile.hidden = !connected || !pending;
      reconcile.disabled = busy;
      folderControls.hidden = !connected;
      useFolder.disabled = busy || pending;
      createFolder.disabled = busy || pending || !path.value.trim();
      path.disabled = busy || pending;
      folderStatus.textContent = folder ? `Selected folder: ${folder}` : "Selected folder: root.";
      items.inert = busy;
    }

    async function request(action, data) {
      const result = await editor.request(`diagramOneDrive${action}`, data);
      if (typeof result.connected === "boolean") {
        connected = result.connected;
        pending = result.pending;
        if (typeof result.folder === "string") folder = result.folder;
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

    function showVersions(versions) {
      items.replaceChildren(...versions.map((version) => {
        const row = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "diagram-outline-item";
        const date = typeof version.created === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(version.created)
          ? ` (${version.created.slice(0, 10)} ${version.created.slice(11, 19)} UTC)` : "";
        button.textContent = version.ordinary ? `Open file ${version.name}` : `Open version ${version.id.slice(0, 8)}${date}`;
        button.addEventListener("click", () => void run(async () => {
          const { sequence } = editor.current();
          const opened = await request(version.ordinary ? "OpenFile" : "Open", version.ordinary ? { name: version.name } : { version: version.name });
          if (!opened.ok) return;
          if (editor.openVersion({ name: version.ordinary ? version.name : opened.title, source: opened.source }, sequence)) {
            parent = version.ordinary ? null : { id: editor.current().id, version: version.name };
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
    }

    async function refresh(message) {
      const result = await request("List");
      if (!result.ok) {
        if (message) status.textContent = `${message} ${status.textContent}`;
        return;
      }
      showVersions(result.versions);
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
      const result = await request("Connect", { mode: myDrive.checked ? "my-drive" : "app-folder",
        ...(standalone ? { config: { clientId: client.value.trim(), tenant: "common" } } : {}) });
      if (result.ok) await refresh();
    }, list));
    async function chooseFolder(create) {
      await run(async () => {
        const result = await request("Folder", { path: path.value.trim(), create });
        if (!result.ok) return;
        parent = null;
        showVersions(result.versions);
        status.textContent = `Selected ${folder || "root"}. ${result.versions.length} OneDrive diagram versions.`;
      }, useFolder);
    }
    useFolder.addEventListener("click", () => void chooseFolder(false));
    createFolder.addEventListener("click", () => void chooseFolder(true));
    path.addEventListener("input", update);

    async function confirmSave() {
      const message = "Save a new version of the open diagram to OneDrive? No board files will be sent.";
      const dialog = root.LedgerBoardStudio?.ui?.dialog;
      if (!dialog?.confirm) return root.confirm(message);
      return dialog.confirm({ title: "Save a OneDrive version?", message, confirmLabel: "Save version" });
    }

    save.addEventListener("click", async () => {
      if (!editor.versionSnapshot()) {
        status.textContent = "Finish editing the diagram before saving a OneDrive version.";
        return;
      }
      if (!await confirmSave()) return;
      const source = editor.versionSnapshot();
      if (!source) {
        status.textContent = "Finish editing the diagram before saving a OneDrive version.";
        return;
      }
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
