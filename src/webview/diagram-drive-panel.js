(function defineDiagramDrivePanel(root) {
  "use strict";

  function create(editor) {
    const get = (name) => document.getElementById(`diagramDrive${name}`);
    const panel = get("Versions");
    const status = get("Status");
    const connect = get("Connect");
    const disconnect = get("Disconnect");
    const chooseFolder = get("Folder");
    const openPicked = get("OpenPicked");
    const folderStatus = get("FolderStatus");
    const createVersion = get("Create");
    const refresh = get("Refresh");
    const reconcile = get("Reconcile");
    const retry = get("Retry");
    const open = get("Open");
    const compare = get("Compare");
    const choices = get("Selection");
    const primary = get("Primary");
    const secondary = get("Secondary");
    const comparison = get("Comparison");
    let connected = false;
    let pending = false;
    let revokePending = false;
    let busy = false;
    let versions = [];
    let folder = null;

    function render() {
      connect.hidden = connected || revokePending;
      disconnect.hidden = !connected && !revokePending;
      disconnect.textContent = revokePending ? "Retry broker revocation" : "Disconnect Google Drive";
      createVersion.hidden = refresh.hidden = !connected;
      chooseFolder.hidden = openPicked.hidden = folderStatus.hidden = !connected;
      folderStatus.textContent = folder ? `Selected folder: ${folder.name}` : "New versions will be saved in My Drive at the root.";
      reconcile.hidden = retry.hidden = !(connected && pending);
      choices.hidden = !connected || !versions.length;
      createVersion.disabled = busy || pending;
      for (const control of [connect, disconnect, refresh, reconcile, retry, primary, secondary, chooseFolder, openPicked]) control.disabled = busy;
      open.disabled = busy || !primary.value;
      compare.disabled = busy || !secondary.value;
    }

    function fill(select, options, placeholder, preferred = select.value) {
      select.replaceChildren(new Option(placeholder, ""), ...options.map(({ id, name }) => new Option(name, id)));
      if (options.some(({ id }) => id === preferred)) select.value = preferred;
    }

    function selectSiblings() {
      const selected = versions.find(({ id }) => id === primary.value);
      fill(secondary, versions.filter(({ id, documentId }) => selected && id !== selected.id
        && documentId === selected.documentId), "Choose a sibling…");
      render();
    }

    function setVersions(next, preferred) {
      versions = next;
      fill(primary, versions, "Choose a version…", preferred);
      selectSiblings();
    }

    function clearComparison() {
      comparison.textContent = "";
      comparison.hidden = true;
    }

    async function run(action, payload, onSuccess) {
      if (busy) return;
      const focused = document.activeElement;
      busy = true;
      render();
      status.textContent = "Working with Google Drive…";
      const result = await editor.request(`diagramDrive${action}`, payload);
      busy = false;
      if (typeof result.connected === "boolean") {
        connected = result.connected;
        pending = result.pending;
        revokePending = result.revokePending;
        if ("folder" in result) folder = result.folder;
        if (!connected) {
          folder = null;
          setVersions([]);
          clearComparison();
        }
      }
      render();
      status.textContent = result.ok ? await onSuccess(result) : result.message;
      if (focused && panel.contains(focused) && (document.activeElement === document.body || document.activeElement === focused)
        && (focused.hidden || focused.disabled || document.activeElement === document.body)) {
        const fallback = revokePending ? disconnect : pending && connected ? reconcile : connected ? refresh : connect;
        (!focused.hidden && !focused.disabled ? focused : fallback).focus();
      }
      return result;
    }

    function keepVersion({ version }) {
      setVersions([version, ...versions.filter(({ id }) => id !== version.id)], version.id);
      return `Verified ${version.name} in Google Drive. Your local diagram is unchanged.`;
    }

    connect.addEventListener("click", () => void run("Connect", {}, () => "Connected for diagram versions only."));
    disconnect.addEventListener("click", () => void run("Disconnect", {}, () => "Disconnected and revoked broker access. Drive files were kept."));
    chooseFolder.addEventListener("click", () => {
      void run("PickFolder", {}, () => {
        setVersions([]);
        void run("List", {}, (result) => result.truncated ? "Selected folder; showing the first 100 versions."
          : `Selected ${folder.name}. ${versions.length} Drive diagram versions.`);
        return `Selected ${folder.name}.`;
      });
    });
    openPicked.addEventListener("click", () => {
      const { sequence } = editor.current();
      void run("OpenPicked", {}, async ({ file }) => await editor.openVersion(file, sequence)
        ? `Opened ${file.name} as a local copy.`
        : "Did not open the version. Your current diagram is unchanged.");
    });
    refresh.addEventListener("click", () => void run("List", {}, (result) => {
      setVersions(result.versions);
      clearComparison();
      return result.truncated ? "Showing the first 100 Drive diagram versions." : `${versions.length} Drive diagram versions.`;
    }));
    createVersion.addEventListener("click", () => {
      const source = editor.versionSnapshot();
      if (source === null) {
        status.textContent = "Open a diagram and finish the current edit before creating a version.";
        return;
      }
      void run("Create", { source }, keepVersion);
    });
    reconcile.addEventListener("click", () => void run("Reconcile", {}, keepVersion));
    retry.addEventListener("click", () => void run("Retry", {}, keepVersion));
    primary.addEventListener("change", () => {
      clearComparison();
      selectSiblings();
    });
    secondary.addEventListener("change", () => {
      clearComparison();
      render();
    });
    open.addEventListener("click", () => {
      const { sequence } = editor.current();
      void run("Open", { id: primary.value }, async ({ file }) => await editor.openVersion(file, sequence)
        ? `Opened ${file.name} as a local copy.`
        : "Did not open the version. Your current diagram is unchanged.");
    });
    compare.addEventListener("click", () => {
      clearComparison();
      void run("Compare", { id: primary.value, otherId: secondary.value }, ({ diff }) => {
        const lines = [];
        for (const [section, entries] of Object.entries(diff)) {
          if (!entries.length) continue;
          lines.push(`${section}: ${entries.length}`);
          for (const entry of entries.slice(0, 10)) {
            const label = [entry.page, entry.id, entry.field].filter(Boolean).join(" / ");
            const value = (part) => JSON.stringify(part).slice(0, 140);
            lines.push(`${label}: ${entry.action || `${value(entry.before)} → ${value(entry.after)}`}`);
          }
        }
        comparison.textContent = lines.join("\n") || "The verified versions have the same content.";
        comparison.hidden = false;
        comparison.focus();
        return "Compared two verified Drive versions. Your local diagram is unchanged.";
      });
    });

    void editor.request("diagramDriveStatus").then(({ available }) => { panel.hidden = !available; });
  }

  root.LedgerBoardDiagramDrivePanel = Object.freeze({ create });
})(window);
