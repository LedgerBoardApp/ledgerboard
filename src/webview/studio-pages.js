/**
 * LedgerBoard Diagram Studio: the floating page tabs in the bottom-left corner of the canvas.
 *
 * A tablist with roving focus and manual activation (Enter, Space or click switches page), inline
 * rename (double-click or F2), a context menu (right-click, Shift+F10 or the context-menu key) with
 * rename, duplicate, move left, move right and delete, chevrons when the tabs overflow, and a `+`
 * button that stays disabled at the format's page limit. Every change goes through the store.
 */
(function defineStudioPages(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const mounted = new WeakMap();

  function mount(ctx) {
    const container = ctx?.root?.querySelector?.("#studioPages") ?? root.document.getElementById("studioPages");
    if (!container || !ctx?.store) return { destroy() {} };
    if (mounted.has(container)) return mounted.get(container);

    const { store } = ctx;
    const dom = studio.dom;
    const ui = studio.ui;
    const m = root.LedgerBoardDiagram;
    const { el, icon } = dom;
    const announce = (message) => (ctx.announce ?? ui?.announce)?.(message);

    let focusId = null;
    let renaming = null;
    let pendingFocus = false;
    let frame = 0;
    let pressing = false;
    let held = false;

    const strip = el("div", { class: "studio-pages-strip" });
    const list = el("div", { class: "studio-pages-tabs", role: "tablist", "aria-label": "Pages", "aria-orientation": "horizontal" });
    strip.append(list);
    const scrollLeft = el("button", {
      type: "button", class: "studio-btn studio-btn--icon studio-btn--ghost studio-pages-scroll studio-pages-scroll--left",
      "aria-label": "Scroll pages left", title: "Scroll pages left", tabindex: "-1", hidden: true,
      onClick: () => scrollBy(-1),
    }, icon("chevron-left", { size: 14 }));
    const scrollRight = el("button", {
      type: "button", class: "studio-btn studio-btn--icon studio-btn--ghost studio-pages-scroll studio-pages-scroll--right",
      "aria-label": "Scroll pages right", title: "Scroll pages right", tabindex: "-1", hidden: true,
      onClick: () => scrollBy(1),
    }, icon("chevron-right", { size: 14 }));
    const add = el("button", {
      type: "button", class: "studio-btn studio-btn--icon studio-btn--ghost studio-pages-add",
      "aria-label": "Add page", title: "Add page", onClick: () => addPage(),
    }, icon("page-add", { size: 16 }));
    const addTemplate = el("button", {
      type: "button", class: "studio-btn studio-btn--icon studio-btn--ghost studio-pages-add-template",
      "aria-label": "Add template page", title: "Add template page", "data-testid": "pages-add-template",
      onClick: () => addTemplatePage(),
    }, icon("page-file", { size: 16 }));
    // Explains a refused rename in place, above the tabs, while the name field stays as typed.
    const limitNote = el("p", { id: "studioPagesNameLimit", class: "studio-limit-note studio-limit-note--pages", hidden: true },
      icon("lib-error", { size: 12, className: "studio-limit-note-icon" }), `Names can be up to ${m.inspectorNameLimit} characters.`);
    container.classList.add("studio-pages-host");
    dom.clear(container);
    container.append(scrollLeft, strip, scrollRight, add, addTemplate, limitNote);

    function state() {
      return store.getState();
    }

    function tabs() {
      const current = state();
      if (!current.document) return [];
      try {
        return m.inspectorPageTabs(current.document, current.pageId);
      } catch {
        return [];
      }
    }

    function readOnly() {
      return Boolean(state().file?.readOnly);
    }

    function tabFor(id) {
      return [...list.querySelectorAll(".studio-pages-tab")].find((node) => node.dataset.pageId === id) ?? null;
    }

    function render() {
      frame = 0;
      if (pressing) {
        held = true;
        return;
      }
      const current = state();
      const open = Boolean(current.open !== false && current.document);
      container.hidden = !open;
      if (!open) {
        dom.clear(list);
        return;
      }
      if (renaming && !current.document.pages?.[renaming]) renaming = null;
      if (renaming) return;
      const hadFocus = container.contains(root.document.activeElement) && list.contains(root.document.activeElement);
      const items = tabs();
      if (!items.some((item) => item.id === focusId)) focusId = current.pageId;
      dom.clear(list);
      for (const item of items) list.append(tabNode(item));
      const limit = m.inspectorPageLimit(current.document);
      const full = items.length >= limit;
      add.disabled = full || readOnly();
      add.title = full ? `A diagram can have at most ${limit} pages` : readOnly() ? "This diagram is read-only" : "Add page";
      addTemplate.disabled = full || readOnly();
      addTemplate.title = full ? `A diagram can have at most ${limit} pages` : readOnly() ? "This diagram is read-only" : "Add template page";
      container.classList.toggle("is-single", items.length === 1);
      if (hadFocus || pendingFocus) {
        pendingFocus = false;
        tabFor(focusId)?.focus({ preventScroll: true });
      }
      revealCurrent();
      updateOverflow();
    }

    function schedule() {
      if (frame) return;
      frame = root.requestAnimationFrame(render);
    }

    function tabNode(item) {
      const selected = item.current;
      const count = item.objects;
      const node = el("button", {
        type: "button", role: "tab", class: "studio-pages-tab", id: `studioPageTab-${item.id}`,
        "aria-selected": String(selected), "aria-controls": "studioCanvasHost",
        tabindex: item.id === focusId ? "0" : "-1",
        title: `${item.name}${count ? ` · ${count} ${count === 1 ? "shape" : "shapes"}` : " · empty"}\nDouble-click or F2 to rename`,
        dataset: { pageId: item.id },
        onClick: () => activate(item.id),
        onDblclick: (event) => {
          event.preventDefault();
          startRename(item.id);
        },
        onKeydown: (event) => onTabKey(event, item.id),
        onContextmenu: (event) => {
          event.preventDefault();
          activate(item.id);
          openMenu(item.id, { point: { x: event.clientX, y: event.clientY } });
        },
        onFocus: () => {
          focusId = item.id;
        },
      }, el("span", { class: "studio-pages-tab-label" }, item.name));
      return node;
    }

    function activate(id) {
      focusId = id;
      if (id === state().pageId) return;
      const outcome = store.switchPage(id);
      if (outcome?.ok) {
        const name = state().document?.pages?.[id]?.name;
        if (name) announce(`${name}.`);
      }
    }

    function onTabKey(event, id) {
      const items = tabs();
      const index = items.findIndex((item) => item.id === id);
      const go = (next) => {
        event.preventDefault();
        const target = items[(next + items.length) % items.length];
        if (!target) return;
        focusId = target.id;
        for (const node of list.querySelectorAll(".studio-pages-tab")) node.tabIndex = node.dataset.pageId === target.id ? 0 : -1;
        const node = tabFor(target.id);
        node?.focus();
        node?.scrollIntoView({ block: "nearest", inline: "nearest" });
      };
      switch (event.key) {
        case "ArrowLeft":
          if (event.altKey || (event.ctrlKey && event.shiftKey)) return move(event, id, -1);
          return go(index - 1);
        case "ArrowRight":
          if (event.altKey || (event.ctrlKey && event.shiftKey)) return move(event, id, 1);
          return go(index + 1);
        case "Home":
          return go(0);
        case "End":
          return go(items.length - 1);
        case "Enter":
        case " ":
          event.preventDefault();
          activate(id);
          return undefined;
        case "F2":
          event.preventDefault();
          startRename(id);
          return undefined;
        case "Delete":
        case "Backspace":
          event.preventDefault();
          removePage(id);
          return undefined;
        case "ContextMenu":
          event.preventDefault();
          openMenu(id, { anchor: event.currentTarget });
          return undefined;
        case "F10":
          if (event.shiftKey) {
            event.preventDefault();
            openMenu(id, { anchor: event.currentTarget });
          }
          return undefined;
        default:
          return undefined;
      }
    }

    function move(event, id, step) {
      event.preventDefault();
      reorder(id, step);
    }

    function addPage() {
      const outcome = store.addPage();
      if (outcome?.ok) {
        focusId = state().pageId;
        pendingFocus = true;
        schedule();
      }
    }

    async function addTemplatePage() {
      if (readOnly()) return;
      const id = await studio.templates?.open?.({ store, mode: "page", announce });
      if (!id) return;
      const outcome = store.addPage(id);
      if (!outcome?.ok) return;
      focusId = state().pageId;
      pendingFocus = true;
      schedule();
      if (id !== 'blank') store.view?.fit?.();
      const name = state().document.pages[focusId].name;
      announce(id === 'blank' ? `Added ${name}.` : `Added ${name} page.`);
    }

    function reorder(id, step) {
      const items = tabs();
      const index = items.findIndex((item) => item.id === id);
      const target = index + step;
      if (index < 0 || target < 0 || target >= items.length) return;
      const outcome = store.reorderPage(id, step);
      if (outcome?.ok) {
        focusId = id;
        pendingFocus = true;
        schedule();
      }
    }

    function duplicate(id) {
      const outcome = store.duplicatePage(id);
      if (outcome?.ok) {
        focusId = state().pageId;
        pendingFocus = true;
        schedule();
      }
    }

    async function removePage(id) {
      const current = state();
      const page = current.document?.pages?.[id];
      if (!page) return;
      if (current.document.pageOrder.length < 2) {
        store.removePage(id);
        return;
      }
      if (readOnly()) {
        store.removePage(id);
        return;
      }
      const count = page.order?.length ?? 0;
      if (count > 0 && ui?.dialog?.confirm) {
        const ok = await ui.dialog.confirm({
          title: `Delete “${page.name}”?`,
          message: `This page has ${count} ${count === 1 ? "shape" : "shapes"}. You can undo this.`,
          confirmLabel: "Delete page",
          danger: true,
        });
        if (!ok) {
          tabFor(id)?.focus();
          return;
        }
      }
      const order = state().document?.pageOrder ?? [];
      const index = order.indexOf(id);
      const outcome = store.removePage(id);
      if (outcome?.ok) {
        const after = state().document?.pageOrder ?? [];
        focusId = state().pageId ?? after[Math.min(index, after.length - 1)];
        pendingFocus = true;
        schedule();
      }
    }

    function startRename(id) {
      if (readOnly()) {
        announce("This diagram is read-only.");
        return;
      }
      const tab = tabFor(id);
      const page = state().document?.pages?.[id];
      if (!tab || !page) return;
      renaming = id;
      const limit = m.inspectorNameLimit;
      const input = el("input", {
        type: "text", class: "studio-pages-input", value: page.name, maxlength: String(limit), spellcheck: "false",
        "aria-label": `Rename page ${page.name}`, "aria-describedby": limitNote.id,
      });
      // A name longer than the limit is refused whole rather than cut short.
      input.addEventListener("beforeinput", (event) => {
        if (!event.inputType?.startsWith("insert")) return;
        const inserted = event.data ?? event.dataTransfer?.getData("text/plain") ?? "";
        const start = input.selectionStart ?? input.value.length;
        if (m.inspectorInsertFits(input.value, start, input.selectionEnd ?? start, inserted, limit)) return;
        event.preventDefault();
        limitNote.hidden = false;
        announce(`Names can be up to ${limit} characters.`);
      });
      // The name being typed is pending input: saving or leaving the diagram applies it first.
      const typed = store.pending?.register?.({ id: `pages:rename:${id}`, label: "Page name", flush: () => finish(true) })
        ?? { set() {}, clear() {} };
      let done = false;
      const finish = (commit) => {
        if (done) return { ok: true, reason: "unchanged" };
        done = true;
        renaming = null;
        limitNote.hidden = true;
        typed.clear();
        const name = input.value.trim();
        const outcome = commit && name && name !== page.name ? store.renamePage(id, name) : { ok: false, reason: "unchanged" };
        focusId = id;
        pendingFocus = true;
        render();
        return outcome;
      };
      input.addEventListener("keydown", (event) => {
        // Ctrl+S (⌘S on macOS) saves, applying the name first; other keys stay in the field.
        if (!((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s")) event.stopPropagation();
        const history = m.inspectorHistoryKey(event);
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          finish(false);
        } else if (history && input.value === page.name) {
          // Nothing typed yet: the rename ends and Ctrl+Z or Ctrl+Y steps the document instead.
          event.preventDefault();
          finish(false);
          store[history]?.();
        }
      });
      input.addEventListener("blur", () => finish(true));
      input.dataset.pageId = id;
      input.size = Math.max(4, Math.min(28, page.name.length + 1));
      input.addEventListener("input", () => {
        limitNote.hidden = true;
        input.size = Math.max(4, Math.min(28, input.value.length + 1));
        typed.set(input.value !== page.name);
        input.classList.toggle("is-draft", input.value !== page.name);
      });
      tab.replaceWith(input);
      input.focus();
      input.select();
    }

    function openMenu(id, position) {
      if (!ui?.menu) return;
      const items = tabs();
      const index = items.findIndex((item) => item.id === id);
      const locked = readOnly();
      const full = items.length >= m.inspectorPageLimit(state().document);
      ui.menu([
        { label: "Rename", icon: "page-rename", shortcut: "F2", disabled: locked, onSelect: () => startRename(id) },
        { label: "Duplicate", icon: "page-duplicate", disabled: locked || full, onSelect: () => duplicate(id) },
        { label: "Add template page", icon: "page-file", disabled: locked || full, onSelect: () => void addTemplatePage() },
        { separator: true },
        { label: "Move left", icon: "page-move-left", disabled: locked || index <= 0, onSelect: () => reorder(id, -1) },
        { label: "Move right", icon: "page-move-right", disabled: locked || index >= items.length - 1, onSelect: () => reorder(id, 1) },
        { separator: true },
        { label: "Delete", icon: "page-delete", danger: true, disabled: locked || items.length < 2, onSelect: () => removePage(id) },
      ], { ...position, label: `Page ${items[index]?.name ?? ""} actions`, returnFocus: tabFor(id) ?? undefined });
    }

    function scrollBy(direction) {
      strip.scrollBy({ left: direction * Math.max(120, strip.clientWidth * 0.6), behavior: "smooth" });
    }

    function revealCurrent() {
      const node = tabFor(state().pageId);
      if (!node) return;
      const left = node.offsetLeft;
      const right = left + node.offsetWidth;
      if (left < strip.scrollLeft) strip.scrollLeft = Math.max(0, left - 8);
      else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth + 8;
    }

    function updateOverflow() {
      const overflow = strip.scrollWidth > strip.clientWidth + 1;
      scrollLeft.hidden = !overflow;
      scrollRight.hidden = !overflow;
      if (!overflow) return;
      scrollLeft.disabled = strip.scrollLeft <= 0;
      scrollRight.disabled = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1;
    }

    strip.addEventListener("scroll", updateOverflow, { passive: true });
    strip.addEventListener("wheel", (event) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || strip.scrollWidth <= strip.clientWidth) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY;
    }, { passive: false });
    const resize = typeof root.ResizeObserver === "function" ? new root.ResizeObserver(updateOverflow) : null;
    resize?.observe(strip);

    const unsubscribe = store.subscribe(schedule, ["open", "document", "pageId", "file"]);
    // A press keeps the tab it started on: finishing a rename redraws the tabs, which would otherwise
    // replace the pressed tab before its click. The redraw waits for the release and runs in the next
    // frame, after the click has been dispatched.
    const onPress = (event) => {
      if (event.isPrimary !== false) pressing = true;
    };
    const onRelease = (event) => {
      // Element blurs reach a capturing window listener too; only the window losing focus ends a press.
      if (!pressing || (event.type === "blur" && event.target !== root)) return;
      pressing = false;
      if (!held) return;
      held = false;
      schedule();
    };
    const releases = ["pointerup", "pointercancel", "blur"];
    container.addEventListener("pointerdown", onPress, true);
    for (const type of releases) root.addEventListener(type, onRelease, true);
    render();

    const api = {
      destroy() {
        unsubscribe?.();
        container.removeEventListener("pointerdown", onPress, true);
        for (const type of releases) root.removeEventListener(type, onRelease, true);
        resize?.disconnect();
        if (frame) root.cancelAnimationFrame(frame);
        dom.clear(container);
        container.classList.remove("studio-pages-host", "is-single");
        mounted.delete(container);
      },
    };
    mounted.set(container, api);
    return api;
  }

  studio.pages = { mount };
})(window);
