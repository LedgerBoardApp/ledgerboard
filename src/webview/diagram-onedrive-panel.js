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
    const config = byId("Config");
    const myDrive = byId("MyDrive");
    const folderControls = byId("FolderControls");
    const path = byId("Path");
    const useFolder = byId("Folder");
    const createFolder = byId("CreateFolder");
    const folderStatus = byId("FolderStatus");
    const choose = byId("Choose");
    const picker = byId("Picker");
    const breadcrumbs = byId("Breadcrumbs");
    const folderList = byId("FolderList");
    const pickerStatus = byId("PickerStatus");
    const useCurrent = byId("UseCurrent");
    let connected = false;
    let pending = false;
    let busy = false;
    let parent = null;
    let attemptedId;
    let folder = "";
    let mode = "app-folder";
    let browsing = null;

    function update() {
      connect.hidden = connected;
      connect.disabled = busy;
      config.hidden = connected;
      myDrive.disabled = busy;
      choose.disabled = busy;
      list.hidden = disconnect.hidden = save.hidden = !connected;
      list.disabled = disconnect.disabled = busy;
      save.disabled = busy || pending || !editor.isOpen();
      reconcile.hidden = !connected || !pending;
      reconcile.disabled = busy;
      folderControls.hidden = !connected;
      useFolder.disabled = busy || pending;
      createFolder.disabled = busy || pending || !path.value.trim();
      path.disabled = busy || pending;
      folderStatus.textContent = folder ? `Selected folder: ${folder}`
        : mode === "my-drive" ? "Selected folder: OneDrive root." : "Selected folder: app folder root.";
      picker.hidden = browsing === null;
      useCurrent.disabled = busy || pending || browsing === null;
      items.inert = busy;
      folderList.inert = breadcrumbs.inert = busy;
    }

    async function request(action, data) {
      const result = await editor.request(`diagramOneDrive${action}`, data);
      if (typeof result.connected === "boolean") {
        connected = result.connected;
        pending = result.pending;
        if (typeof result.folder === "string") folder = result.folder;
        if (typeof result.mode === "string") mode = result.mode;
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
          if (browsing !== null && browsing !== folder && !await selectFolder(browsing, false, false)) return;
          const opened = await request(version.ordinary ? "OpenFile" : "Open", version.ordinary ? { name: version.name } : { version: version.name });
          if (!opened.ok) return;
          if (await editor.openVersion({ name: version.ordinary ? version.name : opened.title, source: opened.source }, sequence)) {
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

    function folderButton(label, target, current = false) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "diagram-outline-item";
      button.textContent = label;
      button.setAttribute("aria-label", label);
      if (current) button.setAttribute("aria-current", "location");
      else button.addEventListener("click", () => void run(async () => {
        if (await browse(target)) breadcrumbs.querySelector('[aria-current="location"]')?.focus();
      }, button));
      return button;
    }

    function showFolders(value) {
      const parts = browsing ? browsing.split("/") : [];
      const crumbs = [folderButton("OneDrive", "", !parts.length)];
      for (const [index, part] of parts.entries()) {
        crumbs.push(folderButton(part, parts.slice(0, index + 1).join("/"), index === parts.length - 1));
      }
      breadcrumbs.replaceChildren(...crumbs);
      const rows = value.map(({ name }) => {
        const row = document.createElement("li");
        const button = folderButton(name, browsing ? `${browsing}/${name}` : name);
        button.setAttribute("aria-label", `Open folder ${name}`);
        row.append(button);
        return row;
      });
      if (!rows.length) {
        const row = document.createElement("li");
        row.textContent = "No folders here.";
        row.className = "diagram-panel-note";
        rows.push(row);
      }
      folderList.replaceChildren(...rows);
      pickerStatus.textContent = browsing ? `Browsing: ${browsing}` : "Browsing: OneDrive root";
    }

    async function connectProvider(selectedMode = myDrive.checked ? "my-drive" : "app-folder", refreshAfter = true) {
      status.textContent = "Connecting to Microsoft…";
      const result = await request("Connect", { mode: selectedMode });
      if (result.ok && refreshAfter) await refresh();
      return result.ok;
    }

    async function ensureBroad() {
      if (pending && connected && mode !== "my-drive") {
        status.textContent = "Check the interrupted OneDrive save before switching folders.";
        return false;
      }
      if (connected && mode === "my-drive") return true;
      if (connected) {
        const disconnected = await request("Disconnect");
        if (!disconnected.ok) return false;
        items.replaceChildren();
      }
      return connectProvider("my-drive", false);
    }

    async function browse(value = folder) {
      status.textContent = "Loading OneDrive folders…";
      const result = await request("Folders", { path: value });
      if (!result.ok) return false;
      browsing = value;
      path.value = value;
      showFolders(result.folders);
      const listing = await request("List", { path: value });
      if (listing.ok) {
        showVersions(listing.versions);
        status.textContent = listing.versions.length
          ? `${listing.versions.length} OneDrive diagram versions.` : "No OneDrive diagram versions in this folder.";
      }
      update();
      return true;
    }

    async function completeSave(result) {
      if (!result.ok) return;
      parent = { id: attemptedId, version: result.version };
      attemptedId = undefined;
      status.textContent = "OneDrive version saved and verified.";
      await refresh(status.textContent);
    }

    connect.addEventListener("click", () => void run(() => connectProvider(), list));
    choose.addEventListener("click", () => {
      void run(async () => {
        if (await ensureBroad()) await browse();
      }, choose);
    });
    async function selectFolder(value, create = false, show = true) {
      const result = await request("Folder", { path: value, create });
      if (!result.ok) return false;
      parent = null;
      if (show) showVersions(result.versions);
      status.textContent = `Selected ${folder || "root"}. ${result.versions.length} OneDrive diagram versions.`;
      return true;
    }
    useFolder.addEventListener("click", () => void run(() => selectFolder(path.value.trim()), useFolder));
    createFolder.addEventListener("click", () => void run(() => selectFolder(path.value.trim(), true), createFolder));
    useCurrent.addEventListener("click", async () => {
      await run(async () => {
        if (browsing !== null) await selectFolder(browsing);
      }, useCurrent);
    });
    path.addEventListener("input", update);

    async function confirmSave() {
      const message = "Save a new version of the open diagram to OneDrive?";
      const dialog = root.LedgerBoardStudio?.ui?.dialog;
      if (!dialog?.confirm) return root.LedgerBoardConfirm?.({ title: "Save a OneDrive version?", copy: message, confirmLabel: "Save version", cancelLabel: "Not now" }) ?? false;
      return dialog.confirm({ title: "Save a OneDrive version?", message, confirmLabel: "Save version" });
    }

    async function saveDiagram() {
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
      return run(async () => {
        attemptedId = editor.current().id;
        await completeSave(await request("Save", {
          source,
          parent: parent?.id === attemptedId ? parent.version : undefined,
        }));
      }, list);
    }

    save.addEventListener("click", () => void saveDiagram());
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
        browsing = null;
        breadcrumbs.replaceChildren();
        folderList.replaceChildren();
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
