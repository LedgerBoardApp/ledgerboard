/**
 * Shape pack manager: local provenance, confirmation and palette preferences.
 * The manager never executes pack data or writes until an explicit confirmation.
 */
(function defineStudioPacks(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const active = new WeakMap();
  const dom = () => studio.dom;
  const guides = [
    { id: "azure", title: "Azure" },
    { id: "aws", title: "AWS" },
    { id: "google", title: "Google Cloud" },
  ];

  function field(label, value) {
    const { el } = dom();
    return el("div", { class: "studio-pack-field" }, el("dt", {}, label), el("dd", {}, value || "Not supplied"));
  }

  function messageList(messages) {
    const { el } = dom();
    return el("ul", { class: "studio-pack-errors" }, messages.slice(0, 5).map((message) => el("li", {}, message)));
  }

  function firstSwitch(dialog) {
    return dialog.querySelector("[data-pack-hide]") ?? dialog.querySelector('[data-testid="studio-pack-close"]');
  }

  function filePicker() {
    const { el } = dom();
    const input = el("input", { type: "file", accept: ".ledgerpack.json", hidden: true, "aria-hidden": "true", tabindex: "-1" });
    document.body.append(input);
    return new Promise((resolve) => {
      input.addEventListener("change", async () => {
        const file = input.files?.[0];
        input.remove();
        if (!file) { resolve({ ok: false, cancelled: true }); return; }
        try {
          if (file.size > 4 * 1024 * 1024) throw new Error(`${file.name} exceeds the 4 MiB pack limit.`);
          const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
          resolve({ ok: true, file: { name: file.name, source } });
        } catch (error) {
          resolve({ ok: false, code: "invalid", message: error.message ?? String(error) });
        }
      }, { once: true });
      input.addEventListener("cancel", () => { input.remove(); resolve({ ok: false, cancelled: true }); }, { once: true });
      input.click();
    });
  }

  function open({ manager, announce = studio.ui?.announce, standalone = false, missing = [] } = {}) {
    if (!manager) return null;
    if (active.has(manager)) {
      const dialog = active.get(manager);
      if (dialog.open) { firstSwitch(dialog)?.focus(); return dialog; }
      active.delete(manager);
    }
    const { el, clear } = dom();
    const returnFocus = document.activeElement;
    const dialog = el("dialog", { class: "studio-dialog studio-pack-dialog", "aria-labelledby": "studioPackTitle", "data-testid": "studio-pack-manager" });
    active.set(manager, dialog);
    const title = el("h2", { id: "studioPackTitle", class: "studio-dialog-title" }, "Shapes and icons");
    const intro = el("p", { class: "studio-dialog-text" }, "Show or hide sets on this device. Only the icons used in drawings are shared with the project. Removing a set never changes a drawing.");
    const status = el("p", { class: "studio-pack-status", role: "status" });
    const list = el("div", { class: "studio-pack-list" });
    const guide = el("p", { class: "studio-pack-guide" }, "Add Azure, AWS and Google Cloud icons from their tabs. Guides: ");
    for (const [index, { id, title }] of guides.entries()) {
      if (index) guide.append(", ");
      guide.append(el("a", { href: `https://github.com/LedgerBoardApp/ledgerboard/blob/main/docs/diagrams/packs/${id}.md`,
        target: "_blank", rel: "noopener noreferrer", "aria-label": `${title} icon import guide` }, title));
    }
    guide.append(".");
    const add = el("button", { type: "button", class: "studio-btn studio-btn--ghost", "data-testid": "studio-pack-add" }, "Add pack…");
    const close = el("button", { type: "button", class: "studio-btn", "data-testid": "studio-pack-close" }, "Close");
    const actions = el("div", { class: "studio-dialog-actions" }, add, close);
    let actionError = "";
    let unsub = () => undefined;

    function say(message) {
      if (message) announce?.(message);
    }

    function showError(message) {
      actionError = message;
      render();
      say(message);
    }

    function row(entry, builtin) {
      const name = entry.title || entry.name || entry.id;
      const heading = el("h3", { class: "studio-pack-name" }, name);
      const meta = el("dl", { class: "studio-pack-meta" },
        field("Version", entry.version),
        field("Licence", entry.license), field("Origin", entry.origin));
      const details = el("div", { class: "studio-pack-details" }, heading,
        el("p", { class: "studio-pack-filename" }, `${entry.shapes || 0} shapes`), el("details", {}, el("summary", {}, "Details"), meta));
      if (!builtin) details.append(el("p", { class: "studio-pack-filename" }, `packs/${entry.name}`));
      const badge = el("span", { class: "studio-pack-badge" }, builtin ? "Built-in" : entry.status);
      if (entry.errors?.length) details.append(messageList(entry.errors));
      const controls = el("div", { class: "studio-pack-controls" });
      if (builtin || entry.status === "Installed") {
        const checkbox = el("input", { type: "checkbox", role: "switch", checked: !manager.hidden(entry.id), "data-pack-hide": entry.id });
        checkbox.addEventListener("change", () => {
          const persistent = manager.hide(entry.id, !checkbox.checked);
          say(`${name} ${checkbox.checked ? "shown in" : "hidden from"} the palette${persistent ? "" : " for this session"}. Drawings still render.`);
        });
        controls.append(el("label", { class: "studio-pack-hide" }, checkbox, "Show"));
      }
      if (!builtin) {
        const remove = el("button", { type: "button", class: "studio-btn studio-btn--small studio-btn--danger",
          "aria-label": `Remove ${name}`, "data-pack-remove": entry.name }, "Remove");
        remove.addEventListener("click", () => { remove.focus(); void removePack(entry, name, remove); });
        controls.append(remove);
      }
      return el("section", { class: "studio-pack-row", "data-pack": entry.id || entry.name }, badge, details, controls);
    }

    function iconRow(pack, device) {
      const name = pack.name;
      const heading = el("h3", { class: "studio-pack-name" }, name);
      const details = el("div", { class: "studio-pack-details" }, heading,
        el("p", { class: "studio-pack-filename" }, `${pack.shapes.length} icons`),
        el("details", {}, el("summary", {}, "Details"), el("dl", { class: "studio-pack-meta" },
          field("Version", pack.version), field("Licence", pack.license), field("Origin", pack.origin))));
      const checkbox = el("input", { type: "checkbox", role: "switch", checked: !manager.hidden(pack.id), "data-pack-hide": pack.id });
      checkbox.addEventListener("change", () => {
        manager.hide(pack.id, !checkbox.checked);
        say(`${name} ${checkbox.checked ? "shown in" : "hidden from"} the palette. Drawings still render.`);
      });
      const controls = el("div", { class: "studio-pack-controls" }, el("label", { class: "studio-pack-hide" }, checkbox, "Show"));
      if (device) {
        const remove = el("button", { type: "button", class: "studio-btn studio-btn--small studio-btn--danger",
          "aria-label": `Remove icons from this device: ${name}`, "data-icon-remove": pack.iconSet.provider }, "Remove");
        remove.addEventListener("click", async () => {
          remove.focus();
          try {
            const api = root.LedgerBoardDiagram;
            const store = api.createIconDeviceStore({ request: manager.request, standalone });
            await store.remove(pack.iconSet.provider);
            api.unregisterDeviceIconPack(pack.id);
            api.markIconDeviceLoaded(pack.iconSet.provider, false);
            manager.signal();
            root.LedgerBoardDiagramLinksInvalidate?.();
            say(`${name} removed from this device. Drawings are unchanged.`);
          } catch (error) { showError(error.message ?? String(error)); }
        });
        controls.append(remove);
      }
      return el("section", { class: "studio-pack-row", "data-pack": pack.id }, el("span", { class: "studio-pack-badge" }, device ? "On this device" : "Shared in project"), details, controls);
    }

    function render({ preserveFocus = true } = {}) {
      const focused = dialog.contains(document.activeElement) ? document.activeElement : null;
      const key = focused?.dataset?.packHide ? ["packHide", focused.dataset.packHide]
        : focused?.dataset?.packRemove ? ["packRemove", focused.dataset.packRemove]
          : focused?.dataset?.iconRemove ? ["iconRemove", focused.dataset.iconRemove] : null;
      const focusedRow = focused?.closest("[data-pack]");
      const index = focusedRow ? [...list.children].indexOf(focusedRow) : 0;
      const state = manager.state();
      const error = actionError || state.error;
      status.textContent = error || (!state.rootAvailable ? "Choose a local folder before adding a pack." : "");
      status.hidden = !status.textContent;
      status.classList.toggle("is-error", Boolean(error));
      const builtins = manager.builtIns().map((pack) => ({
        id: pack.id, title: pack.name, version: pack.version, license: pack.license, origin: pack.origin, shapes: pack.shapes.length,
      }));
      const entries = manager.entries();
      const model = root.LedgerBoardDiagram;
      const devices = new Set(model.listDeviceIconPacks().map(pack => pack.id));
      const iconPacks = model.listPacks().filter(pack => pack.iconSet);
      const custom = entries.filter(entry => !entry.iconSet?.fragment);
      clear(list).append(...iconPacks.filter(pack => devices.has(pack.id)).map(pack => iconRow(pack, true)),
        ...custom.map(entry => row(entry, false)), ...iconPacks.filter(pack => !devices.has(pack.id)).map(pack => iconRow(pack, false)));
      if (!custom.length && !iconPacks.length) list.append(el("p", { class: "studio-pack-empty" }, "No added sets."));
      list.append(...builtins.map(entry => row(entry, true)));
      if (preserveFocus && key) {
        const attribute = { packHide: "pack-hide", packRemove: "pack-remove", iconRemove: "icon-remove" }[key[0]];
        const target = dialog.querySelector(`[data-${attribute}="${CSS.escape(key[1])}"]`);
        if (target) target.focus();
        else {
          const next = [...list.children].slice(index).map(entry => entry.querySelector("[data-pack-hide]")).find(Boolean);
          (next ?? close).focus();
        }
      }
    }

    async function removePack(entry, name, trigger) {
      const confirmed = await studio.ui.dialog.confirm({
        title: "Remove shape pack?", message: `Remove ${name}? Drawings that use it will keep their placeholders.`,
        confirmLabel: "Remove", cancelLabel: "Cancel", danger: true,
      });
      if (!confirmed) return;
      trigger.focus();
      const result = await manager.remove(entry.name);
      if (result?.ok) {
        actionError = "";
        render();
        say(`${name} removed. Drawings that use it keep their placeholders.`);
        if (dialog.contains(document.activeElement) === false) close.focus();
      } else showError(result?.message || "The pack could not be removed.");
    }

    async function addPack() {
      const reply = await manager.pick();
      if (reply?.cancelled) return;
      if (reply?.code === "unsupported") {
        const chosen = await filePicker();
        if (chosen.cancelled) return;
        if (!chosen.ok) { showError(chosen.message); return; }
        await preview(chosen.file);
        return;
      }
      if (!reply?.ok) { showError(reply?.message || "The pack could not be opened."); return; }
      await preview(reply.file);
    }

    async function loadDevices() {
      const focused = document.activeElement;
      const follow = focused === firstSwitch(dialog);
      try {
        const model = root.LedgerBoardDiagramAssets?.loadIconStore?.() ?? root.LedgerBoardDiagram;
        if (!model?.loadDeviceIconPacks) return;
        await model.loadDeviceIconPacks(model.createIconDeviceStore({ request: manager.request, standalone }));
        if (!dialog.open) return;
        const same = follow && (focused === close ? document.activeElement === close
          : document.activeElement?.dataset?.packHide === focused?.dataset?.packHide);
        render({ preserveFocus: !same });
        if (same) firstSwitch(dialog)?.focus();
      } catch (error) {
        if (dialog.open) showError(error?.message ?? "The icon sets on this device could not be read. Add the ZIP again.");
      }
    }

    async function preview(file) {
      const candidate = manager.preview(file.name, file.source);
      const body = el("div", { class: "studio-pack-preview" },
        el("dl", { class: "studio-pack-meta" }, field("File", file.name), field("Destination", `diagrams/packs/${file.name}`)));
      if (candidate.ok) {
        body.append(el("dl", { class: "studio-pack-meta" },
          field("Name", candidate.title), field("ID", candidate.id), field("Version", candidate.version),
          field("Shapes", candidate.shapes), field("Licence", candidate.license), field("Origin", candidate.origin)));
        body.append(el("p", { class: "studio-dialog-text" }, "Review this provenance before installing. A pack is data only; nothing in it is executed."));
      } else {
        body.append(el("p", { class: "studio-pack-status is-error", role: "alert" }, "This pack cannot be added."));
        body.append(messageList(candidate.errors));
      }
      const outcome = await studio.ui.dialog.modal({
        title: "Add shape pack", body, actions: candidate.ok
          ? [{ label: "Cancel", value: "cancel" }, { label: "Install pack", value: "install", primary: true, submit: true }]
          : [{ label: "Close", value: "close", primary: true, submit: true }],
      });
      if (outcome !== "install") return;
      if (standalone && !manager.state().rootAvailable) {
        const chosen = await manager.chooseFolder();
        if (!chosen?.ok) { if (!chosen?.cancelled) showError(chosen?.message || "Choose a local folder before adding a pack."); return; }
      }
      const result = await manager.add(file.name, file.source);
      if (result?.ok) {
        actionError = "";
        render();
        say(`${candidate.title || file.name} installed.`);
      } else showError(result?.message || result?.errors?.join("\n") || "The pack could not be added.");
    }

    add.addEventListener("click", () => void addPack());
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
      unsub();
      if (active.get(manager) === dialog) active.delete(manager);
      dialog.remove();
      if (returnFocus?.isConnected && (document.activeElement === document.body || !document.activeElement)) returnFocus.focus({ preventScroll: true });
    }, { once: true });
    if (missing.length) intro.append(el("span", { class: "studio-pack-missing" }, ` Missing: ${missing.join(", ")}.`));
    dialog.append(title, intro, status, list, guide, actions);
    document.body.append(dialog);
    dialog.showModal();
    unsub = manager.subscribe(() => render());
    render();
    firstSwitch(dialog)?.focus();
    void loadDevices();
    return dialog;
  }

  studio.packsUi = Object.freeze({ open });
})(window);
