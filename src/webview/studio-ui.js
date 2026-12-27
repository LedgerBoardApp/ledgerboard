/**
 * LedgerBoard Diagram Studio: shared interaction primitives.
 *
 * `menu` (context/dropdown menus with submenus), `popover` (anchored floating
 * panels), `dialog.confirm` / `dialog.prompt` (native modal dialogs) and
 * `announce` (screen-reader live region). Every Studio surface uses these so
 * menus, focus handling and styling stay consistent. Content is always built
 * with DOM nodes and text, never markup, to satisfy the webview CSP.
 */
(function defineStudioUi(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const { el, icon } = studio.dom;
  let menuCounter = 0;
  let activeMenu = null;
  let activePopover = null;
  let announcementTimer = null;

  function announce(message) {
    const node = document.getElementById("studioAnnouncer");
    if (!node || !message) return;
    if (announcementTimer !== null) root.clearTimeout(announcementTimer);
    node.textContent = "";
    // A changed string is announced even when the text repeats.
    announcementTimer = root.setTimeout(() => {
      announcementTimer = null;
      node.textContent = message;
    }, 20);
  }

  function place(node, { point, anchor, align = "start", gap = 6 }) {
    const margin = 8;
    node.style.setProperty("left", "0px");
    node.style.setProperty("top", "0px");
    const bounds = node.getBoundingClientRect();
    const viewport = { width: root.innerWidth, height: root.innerHeight };
    let left;
    let top;
    if (point) {
      left = point.x;
      top = point.y;
    } else {
      const box = anchor.getBoundingClientRect();
      left = align === "end" ? box.right - bounds.width : box.left;
      top = box.bottom + gap;
      if (top + bounds.height > viewport.height - margin && box.top - gap - bounds.height >= margin) {
        top = box.top - gap - bounds.height;
      }
    }
    left = Math.max(margin, Math.min(left, viewport.width - bounds.width - margin));
    top = Math.max(margin, Math.min(top, viewport.height - bounds.height - margin));
    node.style.setProperty("left", `${Math.round(left)}px`);
    node.style.setProperty("top", `${Math.round(top)}px`);
  }

  /**
   * items: `{id?, label, icon?, shortcut?, hint?, disabled?, checked?, danger?, onSelect?, items?}`
   *        | `{separator: true}` | `{heading: "Text"}`
   * options: `{point?: {x, y}, anchor?: HTMLElement, align?: "start"|"end", label, returnFocus?: HTMLElement, onClose?}`
   * Returns `{close()}`. Arrow keys, Home/End, type-ahead, Enter/Space, Esc, ←/→ for submenus.
   */
  function menu(items, options = {}) {
    closeMenu();
    const returnFocus = options.returnFocus ?? document.activeElement;
    const layers = [];
    let closed = false;

    function build(list, label, parentItem) {
      const id = `studioMenu${++menuCounter}`;
      const node = el("div", { class: "studio-menu", role: "menu", id, "aria-label": label ?? "Menu", tabindex: "-1" });
      const rows = [];
      for (const entry of list) {
        if (entry.separator) {
          node.append(el("div", { class: "studio-menu-separator", role: "separator" }));
          continue;
        }
        if (entry.heading) {
          node.append(el("div", { class: "studio-menu-heading", role: "presentation" }, entry.heading));
          continue;
        }
        const role = entry.checked === undefined ? "menuitem" : "menuitemcheckbox";
        const row = el("button", {
          type: "button",
          class: `studio-menu-item${entry.danger ? " is-danger" : ""}`,
          role,
          tabindex: "-1",
          title: entry.hint || undefined,
          disabled: entry.disabled ? true : undefined,
          "aria-checked": entry.checked === undefined ? undefined : String(Boolean(entry.checked)),
          "aria-haspopup": entry.items ? "menu" : undefined,
          "aria-expanded": entry.items ? "false" : undefined,
        },
        el("span", { class: "studio-menu-icon" }, entry.icon ? icon(entry.icon) : entry.checked ? icon("check") : null),
        el("span", { class: "studio-menu-label" }, entry.label),
        entry.shortcut ? el("kbd", { class: "studio-menu-shortcut" }, entry.shortcut) : null,
        entry.items ? el("span", { class: "studio-menu-chevron" }, icon("chevron-right")) : null);
        row.dataset.label = String(entry.label).toLowerCase();
        row.addEventListener("click", () => {
          if (entry.disabled) return;
          if (entry.items) { openSubmenu(row, entry, layer); return; }
          close();
          entry.onSelect?.();
        });
        node.append(row);
        rows.push({ row, entry });
      }
      const layer = { node, rows, parentItem, child: null };
      node.addEventListener("keydown", (event) => keyDown(event, layer));
      return layer;
    }

    function enabledRows(layer) {
      return layer.rows.filter(({ entry }) => !entry.disabled).map(({ row }) => row);
    }

    function focusRow(layer, row) {
      for (const { row: other } of layer.rows) other.tabIndex = -1;
      row.tabIndex = 0;
      row.focus();
    }

    function closeChild(layer) {
      if (!layer.child) return;
      closeChild(layer.child);
      layer.child.node.remove();
      layers.splice(layers.indexOf(layer.child), 1);
      layer.child.parentItem?.setAttribute("aria-expanded", "false");
      layer.child = null;
    }

    function openSubmenu(row, entry, layer) {
      closeChild(layer);
      const child = build(entry.items, entry.label, row);
      layer.child = child;
      row.setAttribute("aria-expanded", "true");
      layers.push(child);
      (layer.node.parentElement || document.body).append(child.node);
      const box = row.getBoundingClientRect();
      place(child.node, { point: { x: box.right - 4, y: box.top - 6 } });
      const first = enabledRows(child)[0];
      if (first) focusRow(child, first);
    }

    function keyDown(event, layer) {
      const rows = enabledRows(layer);
      const index = rows.indexOf(document.activeElement);
      const move = (next) => { event.preventDefault(); if (rows.length) focusRow(layer, rows[(next + rows.length) % rows.length]); };
      if (event.key === "ArrowDown") move(index + 1);
      else if (event.key === "ArrowUp") move(index < 0 ? rows.length - 1 : index - 1);
      else if (event.key === "Home") move(0);
      else if (event.key === "End") move(rows.length - 1);
      else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const parentLayer = layers[layers.indexOf(layer) - 1];
        if (layer.parentItem && parentLayer) { const parent = layer.parentItem; closeChild(parentLayer); parent.focus(); } else close();
      } else if (event.key === "Tab") {
        event.preventDefault();
        close();
      } else if (event.key === "ArrowRight") {
        const row = document.activeElement;
        const found = layer.rows.find((candidate) => candidate.row === row);
        if (found?.entry.items && !found.entry.disabled) { event.preventDefault(); openSubmenu(row, found.entry, layer); }
      } else if (event.key === "ArrowLeft" && layer.parentItem) {
        event.preventDefault();
        const parentLayer = layers[layers.indexOf(layer) - 1];
        const parent = layer.parentItem;
        closeChild(parentLayer);
        parent.focus();
      } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && event.key !== " ") {
        const typed = event.key.toLowerCase();
        const start = index + 1;
        const ordered = [...rows.slice(start), ...rows.slice(0, start)];
        const match = ordered.find((row) => row.dataset.label.startsWith(typed));
        if (match) { event.preventDefault(); focusRow(layer, match); }
      }
    }

    function onOutside(event) {
      if (!layers.some((layer) => layer.node.contains(event.target))) close();
    }

    function close({ restore = true } = {}) {
      if (closed) return;
      closed = true;
      for (const layer of layers) layer.node.remove();
      layers.length = 0;
      document.removeEventListener("pointerdown", onOutside, true);
      root.removeEventListener("blur", close);
      root.removeEventListener("resize", close);
      if (activeMenu === handle) activeMenu = null;
      options.anchor?.setAttribute("aria-expanded", "false");
      if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      options.onClose?.();
    }

    const top = build(items, options.label);
    layers.push(top);
    (options.anchor?.closest?.("#diagramsView") || document.body).append(top.node);
    place(top.node, { point: options.point, anchor: options.anchor, align: options.align });
    options.anchor?.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", onOutside, true);
    root.addEventListener("blur", close);
    root.addEventListener("resize", close);
    const first = enabledRows(top)[0];
    if (first) focusRow(top, first);
    else top.node.focus();
    const handle = { close };
    activeMenu = handle;
    return handle;
  }

  function closeMenu() {
    activeMenu?.close();
  }

  /**
   * An anchored, non-modal floating panel. `content` is a node; Esc and an outside press close it.
   * options: `{anchor, point?, align?, label, className?, returnFocus?, onClose?}`; returns `{node, close()}`.
   */
  function popover(content, options = {}) {
    activePopover?.close();
    const returnFocus = options.returnFocus ?? document.activeElement;
    const node = el("div", {
      class: `studio-popover ${options.className ?? ""}`.trim(),
      role: "dialog",
      "aria-label": options.label ?? "Panel",
      tabindex: "-1",
    }, content);
    let closed = false;
    function onOutside(event) {
      if (!node.contains(event.target) && !options.anchor?.contains(event.target)) close();
    }
    function onKey(event) {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
    }
    function close({ restore = true } = {}) {
      if (closed) return;
      closed = true;
      node.remove();
      document.removeEventListener("pointerdown", onOutside, true);
      root.removeEventListener("resize", close);
      if (activePopover === handle) activePopover = null;
      options.anchor?.setAttribute("aria-expanded", "false");
      if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      options.onClose?.();
    }
    document.body.append(node);
    place(node, { point: options.point, anchor: options.anchor, align: options.align });
    options.anchor?.setAttribute("aria-expanded", "true");
    node.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onOutside, true);
    root.addEventListener("resize", close);
    const handle = { node, close, reposition: () => place(node, { point: options.point, anchor: options.anchor, align: options.align }) };
    activePopover = handle;
    const focusTarget = node.querySelector("[autofocus], input, button, [tabindex='0']");
    (focusTarget ?? node).focus({ preventScroll: true });
    return handle;
  }

  function modal({ title, description, body, actions = [], className = "", initialFocus, dismiss = false }) {
    return new Promise((resolve) => {
      const returnFocus = document.activeElement;
      const titleId = `studioDialogTitle${++menuCounter}`;
      const dialog = el("dialog", { class: `studio-dialog ${className}`.trim(), "aria-labelledby": titleId });
      const form = el("form", { method: "dialog", class: "studio-dialog-form" },
        el("h2", { id: titleId, class: "studio-dialog-title" }, title),
        description ? el("p", { class: "studio-dialog-text" }, description) : null,
        body ?? null,
        actions.length ? el("div", { class: "studio-dialog-actions" }, actions.map((action) => el("button", {
          type: action.submit ? "submit" : "button",
          class: `studio-btn ${action.primary ? "studio-btn--primary" : ""} ${action.danger ? "studio-btn--danger" : ""}`.trim(),
          value: action.value,
          autofocus: action.autofocus ? true : undefined,
        }, action.label))) : null);
      let result = null;
      dialog.append(form);
      if (dismiss) {
        const close = el("button", { type: "button", class: "studio-btn studio-btn--ghost studio-btn--icon studio-dialog-close", "aria-label": "Close" },
          icon("close", { size: 18 }));
        close.addEventListener("click", () => dialog.close());
        dialog.append(close);
      }
      form.addEventListener("click", (event) => {
        const button = event.target.closest("button[value]");
        if (!button) return;
        const outcome = actions.find((action) => action.value === button.value);
        if (outcome?.validate && !outcome.validate()) { event.preventDefault(); return; }
        result = outcome?.result?.() ?? outcome?.value ?? null;
        dialog.close();
      });
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        form.querySelector("button[type=submit]")?.click();
      });
      dialog.addEventListener("close", () => {
        dialog.remove();
        // Browsers hand focus back themselves; only step in when it was lost, so a late close
        // event never pulls focus away from where the person has already moved on.
        const active = document.activeElement;
        if (returnFocus?.isConnected && (!active || active === document.body)) returnFocus.focus({ preventScroll: true });
        resolve(result);
      });
      document.body.append(dialog);
      dialog.showModal();
      (initialFocus ?? dialog.querySelector("[autofocus]") ?? dialog.querySelector("input,button"))?.focus();
    });
  }

  /** `confirm({title, message, confirmLabel, cancelLabel, danger}) -> Promise<boolean>` */
  async function confirm({ title, message, confirmLabel = "OK", cancelLabel = "Cancel", danger = false }) {
    const outcome = await modal({
      title,
      description: message,
      actions: [
        { label: cancelLabel, value: "cancel", autofocus: danger },
        { label: confirmLabel, value: "ok", primary: !danger, danger, submit: true, autofocus: !danger },
      ],
    });
    return outcome === "ok";
  }

  /**
   * `prompt({title, label, value, confirmLabel, validate(value) -> string|null, description})`
   * resolves with the entered text, or `null` when cancelled.
   */
  async function prompt({ title, label, value = "", confirmLabel = "OK", validate, description, maxLength = 120 }) {
    const input = el("input", { class: "studio-input", type: "text", value, maxlength: maxLength, autofocus: true, "aria-label": label ?? title });
    const error = el("p", { class: "studio-field-error", role: "alert" });
    const body = el("div", { class: "studio-dialog-body" }, label ? el("label", { class: "studio-label" }, label, input) : input, error);
    input.addEventListener("input", () => { error.textContent = validate?.(input.value) ?? ""; });
    const outcome = await modal({
      title,
      description,
      body,
      actions: [
        { label: "Cancel", value: "cancel" },
        {
          label: confirmLabel, value: "ok", primary: true, submit: true,
          validate: () => {
            const message = validate?.(input.value);
            error.textContent = message ?? "";
            if (message) input.focus();
            return !message;
          },
          result: () => input.value,
        },
      ],
    });
    return outcome === "cancel" ? null : outcome;
  }

  /**
   * Banners live in #studioBanners, keyed by `id` so a surface can replace or remove its own.
   * `show(id, {tone: "info"|"warning"|"danger"|"success", message, actions: [{label, onSelect, primary?}], role?})`
   */
  const banners = new Map();
  function showBanner(id, { tone = "info", message, actions = [], role = tone === "danger" || tone === "warning" ? "alert" : "status" }) {
    const host = document.getElementById("studioBanners");
    if (!host) return;
    hideBanner(id);
    const node = el("div", { class: `studio-banner studio-banner--${tone}`, role, "data-banner": id },
      el("span", { class: "studio-banner-text" }, message),
      el("span", { class: "studio-banner-actions" }, actions.map((action) => el("button", {
        type: "button",
        class: `studio-btn studio-btn--small ${action.primary ? "studio-btn--primary" : ""}`.trim(),
        title: action.title || undefined,
        onClick: () => action.onSelect?.(),
      }, action.label))));
    banners.set(id, node);
    host.append(node);
  }

  function hideBanner(id) {
    banners.get(id)?.remove();
    banners.delete(id);
  }

  studio.ui = Object.freeze({
    announce,
    menu,
    closeMenu,
    popover,
    dialog: Object.freeze({ modal, confirm, prompt }),
    banner: Object.freeze({ show: showBanner, hide: hideBanner, has: (id) => banners.has(id) }),
  });
})(window);
