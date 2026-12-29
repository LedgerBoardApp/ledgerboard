(function (root) {
  "use strict";

  const fields = {
    title: "cardTitle",
    description: "cardDescription",
    column: "cardColumn",
    assignee: "cardAssignee",
    priority: "cardPriority",
    area: "cardArea",
  };
  const textFields = ["title", "description"];

  function create({ elements, model, getBoard, getState, apply, render, safety, reveal, restore: restoreFocus, error, duplicate, move, remove, getOptions, typing, end, canEditDeleted }) {
    const panel = elements.cardDialog;
    const timers = new Map();
    let id = null;
    let draft = {};
    let applied = {};
    let deleted = false;
    let opener = null;
    let menuOpener = null;
    let selectPopup = false;
    let keyboard = false;
    const nativeSelectState = Boolean(root.CSS?.supports?.("selector(select:open)"));

    function field(name) { return elements[fields[name]]; }
    function found() { return id && getBoard() ? model.findCard(getBoard(), id) : null; }
    function isOpen() { return panel.open; }
    function pending(name) { return Boolean(isOpen() && (name ? field(name).value !== draft[name] : textFields.some((key) => pending(key)))); }
    function baseline(name) { return textFields.includes(name) && draft[name] !== undefined ? model.normalizeText(draft[name], name) : applied[name]; }
    function values() { return Object.fromEntries(Object.entries(fields).map(([key]) => [key, field(key).value])); }
    function setDraft(name, value) { draft[name] = value; applied[name] = textFields.includes(name) ? model.normalizeText(value, name) : value; }
    function sameTyping(name, value) {
      if (!textFields.includes(name) || document.activeElement !== field(name)) return false;
      const lineEnds = (text) => String(text ?? "").replace(/[^\S\n]+(?=\n|$)/g, "");
      return lineEnds(field(name).value) === lineEnds(value);
    }

    function setField(name, value) {
      const input = field(name);
      if (input.value === value || sameTyping(name, value)) return;
      const active = document.activeElement === input;
      const start = textFields.includes(name) && active ? input.selectionStart : null;
      const end = textFields.includes(name) && active ? input.selectionEnd : null;
      const direction = textFields.includes(name) && active ? input.selectionDirection : null;
      input.value = value;
      if (start !== null) input.setSelectionRange(Math.min(start, value.length), Math.min(end, value.length), direction);
      if (textFields.includes(name)) growText(name);
    }

    function modelValues() {
      const match = found();
      if (!match) return null;
      const card = match.card;
      return {
        title: card.title,
        description: card.detailValues.description || "",
        column: match.column.id,
        assignee: card.detailValues.assignee || "",
        priority: card.priority,
        area: card.area,
      };
    }

    function growText(name) {
      const input = field(name);
      if (!isOpen()) return;
      input.style.height = "0px";
      input.style.height = `${name === "title" ? Math.min(input.scrollHeight, 260) : input.scrollHeight}px`;
    }

    function growTitle() { growText("title"); growText("description"); }

    function focusPanel() {
      (keyboard ? field("title") : panel).focus({ preventScroll: true });
    }

    function setError(message = "", name = "title") {
      field(name).setAttribute("aria-invalid", message ? "true" : "false");
      const target = name === "title" ? elements.cardTitleError : elements.cardDescriptionError;
      target.textContent = message;
      target.hidden = !message;
    }

    function descriptionError(raw) {
      return raw.length > model.MAX_DESCRIPTION_LENGTH
        ? `Details can contain at most ${model.MAX_DESCRIPTION_LENGTH.toLocaleString("en-US")} characters. Shorten it to save.`
        : "";
    }

    function titleError(raw) {
      return raw.length > model.MAX_TITLE_LENGTH
        ? `Ticket titles can contain at most ${model.MAX_TITLE_LENGTH} characters. Shorten it to save.`
        : "";
    }

    function inputError(name, raw) {
      return name === "title" ? titleError(raw) : descriptionError(raw);
    }

    function interceptLimit(name, event) {
      const text = event.type === "paste" ? event.clipboardData?.getData("text/plain") : event.data;
      if (typeof text !== "string" || !text || event.isComposing) return;
      const input = field(name);
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? start;
      const next = input.value.slice(0, start) + text + input.value.slice(end);
      if (!inputError(name, next)) return;
      event.preventDefault();
      input.value = next;
      input.setSelectionRange(start + text.length, start + text.length);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: event.inputType || "insertFromPaste", data: text }));
    }

    function clearTimer(name) {
      if (timers.has(name)) root.clearTimeout(timers.get(name));
      timers.delete(name);
    }

    function clearTimers() {
      for (const name of timers.keys()) clearTimer(name);
    }

    function namePanel(title) {
      elements.cardDialogTitle.textContent = id ? `${id}, ${title || "Ticket"}` : "New ticket";
      elements.cardDialogEyebrow.textContent = id || "New ticket";
    }

    function markDeleted(missing) {
      deleted = missing;
      if (missing) {
        elements.cardExternalNotice.hidden = false;
        elements.cardExternalNotice.textContent = "This ticket was deleted outside LedgerBoard. Your text is still here to copy.";
      } else if (elements.cardExternalNotice.textContent.includes("deleted outside LedgerBoard")) {
        elements.cardExternalNotice.hidden = true;
        elements.cardExternalNotice.textContent = "";
      }
      for (const name of textFields) field(name).readOnly = missing && !canEditDeleted?.();
      for (const name of ["column", "assignee", "priority", "area"]) field(name).disabled = missing;
      elements.cardPanelMore.disabled = missing;
    }

    function sync() {
      if (!isOpen()) return;
      const next = modelValues();
      if (!next) {
        if (id) markDeleted(true);
        return;
      }
      if (deleted) markDeleted(false);
      for (const [name, value] of Object.entries(next)) {
        if (pending(name)) continue;
        if (applied[name] !== value) {
          const keep = sameTyping(name, value);
          setField(name, value);
          setDraft(name, keep ? field(name).value : value);
        }
      }
      namePanel(applied.title);
      growTitle();
    }

    function commit(name, { focus = false, tidyField = false } = {}) {
      if (!isOpen() || !Object.hasOwn(fields, name)) return true;
      clearTimer(name);
      if (deleted && (!canEditDeleted?.() || !pending(name))) return true;
      const input = field(name);
      const raw = input.value;
      if (raw === draft[name]) {
        if (textFields.includes(name)) end?.(id, name);
        if (name === "title" && !raw.trim()) {
          setError("Ticket title is required.");
          if (focus) input.focus({ preventScroll: true });
          return false;
        }
        if (textFields.includes(name)) setError("", name);
        if (tidyField && textFields.includes(name)) {
          const value = model.normalizeText(raw, name);
          if (value !== raw && !inputError(name, raw)) {
            const keep = sameTyping(name, value);
            setField(name, value);
            setDraft(name, keep ? raw : value);
          }
        }
        return true;
      }
      if (name === "title" && !raw.trim()) {
        setError("Ticket title is required.");
        if (focus) input.focus({ preventScroll: true });
        return false;
      }
      if (textFields.includes(name)) setError("", name);
      if (textFields.includes(name) && inputError(name, raw)) {
        setError(inputError(name, raw), name);
        if (focus) input.focus({ preventScroll: true });
        return false;
      }
      const value = textFields.includes(name) ? model.normalizeText(raw, name) : raw;
      if (name === "area" && !getOptions().entities.some((item) => item.id === value)) {
        error(new Error("Choose a label from the saved label list."));
        return false;
      }
      if (name === "assignee" && value && !getOptions().people.some((item) => item.id === value)) {
        error(new Error("Choose an assignee from the saved people list."));
        return false;
      }
      try {
        if (value !== applied[name]) {
          const changed = apply(id, name, value);
          if (changed === false) return false;
        }
        const keep = tidyField && sameTyping(name, value);
        if (tidyField && textFields.includes(name) && value !== raw) setField(name, value);
        setDraft(name, tidyField && textFields.includes(name) && !keep ? value : raw);
        applied[name] = value;
        if (textFields.includes(name)) end?.(id, name);
        if (name === "title") namePanel(value);
        if (name === "column") reveal(id, value);
        if (name === "area") render();
        safety();
        return true;
      } catch (failure) {
        error(failure);
        return false;
      }
    }

    function flush({ focus = false } = {}) {
      if (!isOpen()) return true;
      let valid = true;
      let invalid = null;
      for (const name of textFields) {
        if (!commit(name, { tidyField: true })) {
          valid = false;
          invalid ||= name;
        }
      }
      if (!valid && focus && invalid) focusField(invalid);
      return valid;
    }

    function focusField(name) {
      if (!isOpen() || !Object.hasOwn(fields, name)) return;
      const input = field(name);
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: "nearest" });
    }

    function invalidField() {
      return textFields.find((name) => field(name).getAttribute("aria-invalid") === "true") || null;
    }

    function open(cardId, defaultColumn, { focus = true } = {}) {
      if (!getBoard()) return false;
      if (cardId && !model.findCard(getBoard(), cardId)) return false;
      if (isOpen() && id === cardId) {
        if (!flush({ focus: true })) return false;
        if (focus) focusPanel();
        return true;
      }
      if (isOpen() && !flush({ focus: true })) return false;
      const active = document.activeElement;
      const oldId = id;
      if (oldId !== cardId) end?.(oldId);
      if (isOpen()) closeMenu();
      if (!isOpen() || !panel.contains(active)) {
        opener = active instanceof HTMLElement && active !== document.body && active.getClientRects().length ? active : null;
      }
      id = cardId || null;
      clearTimers();
      draft = {};
      applied = {};
      getState().editingCardId = id;
      getState().cardFocusId = null;
      getState().cardRestored = false;
      elements.cardExternalNotice.hidden = true;
      markDeleted(false);
      const match = found();
      const current = modelValues() || {
        title: "", description: "", column: defaultColumn || getBoard().columns[0]?.id || "",
        assignee: "", priority: "P2", area: getOptions().entities[0]?.id || "meta",
      };
      for (const [name, value] of Object.entries(current)) {
        setField(name, value);
        setDraft(name, value);
      }
      setError();
      setError("", "description");
      elements.cardId.value = match?.card.id || "";
      elements.deleteCardButton.hidden = !match;
      namePanel(current.title);
      panel.show();
      panel.scrollTop = 0;
      if (focus) focusPanel();
      growTitle();
      if (oldId !== id) getState().cardOpener = opener;
      render();
      reveal(id);
      return true;
    }

    function close({ restore = true, force = false } = {}) {
      if (!isOpen()) return true;
      if (!force && !flush({ focus: restore })) return false;
      clearTimers();
      end?.(id);
      closeMenu();
      panel.close();
      if (elements.boardCanvas.scrollLeft > 0) elements.appShell.dataset.ticketScroll = "true";
      else delete elements.appShell.dataset.ticketScroll;
      elements.appShell.removeAttribute("data-ticket-panel");
      elements.appShell.removeAttribute("data-ticket-id");
      getState().cardRestored = !restore;
      render();
      if (restore) restoreFocus(id, opener);
      return true;
    }

    function rename(next) {
      if (!isOpen() || !next || id === next) return;
      if (getState().cardFocusId === id) getState().cardFocusId = next;
      id = next;
      getState().editingCardId = next;
      elements.cardId.value = next;
      namePanel(field("title").value);
      render();
      reveal(next);
    }

    function menuItems() { return [...elements.cardPanelMenu.querySelectorAll("button:not([hidden]):not(:disabled)")]; }

    function openMenu() {
      if (!isOpen() || deleted) return;
      menuOpener = document.activeElement instanceof HTMLElement ? document.activeElement : elements.cardPanelMore;
      elements.cardPanelMenu.hidden = false;
      elements.cardPanelMore.setAttribute("aria-expanded", "true");
      menuItems()[0]?.focus({ preventScroll: true });
    }

    function closeMenu({ restoreFocus = false } = {}) {
      if (elements.cardPanelMenu.hidden) return;
      elements.cardPanelMenu.hidden = true;
      elements.cardPanelMore.setAttribute("aria-expanded", "false");
      if (restoreFocus) (menuOpener?.isConnected ? menuOpener : elements.cardPanelMore).focus({ preventScroll: true });
      menuOpener = null;
    }

    function onKeydown(event) {
      if (event.key === "Escape" && !elements.cardPanelMenu.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeMenu({ restoreFocus: true });
        return true;
      }
      if (event.key === "Escape" && event.target instanceof HTMLSelectElement) {
        if (nativeSelectState ? event.target.matches(":open") : selectPopup) {
          selectPopup = false;
          event.stopPropagation();
          return true;
        }
      }
      if (event.key === "Escape" && isOpen() && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        close();
        return true;
      }
      if (elements.cardPanelMenu.hidden) return false;
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        const items = menuItems();
        const index = items.indexOf(document.activeElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        event.preventDefault();
        event.stopPropagation();
        items[next]?.focus();
        return true;
      }
      return false;
    }

    function fromSuspended(saved) {
      for (const [name, value] of Object.entries(saved.values || {})) if (Object.hasOwn(fields, name)) {
        setField(name, value);
        if (name in (saved.draft || {})) draft[name] = saved.draft[name];
      }
      for (const name of textFields) if (pending(name)) typing?.(id, name, baseline(name));
      setError(pending("title") && !field("title").value.trim() ? "Ticket title is required."
        : pending("title") ? titleError(field("title").value) : "");
      setError(pending("description") ? descriptionError(field("description").value) : "", "description");
      safety();
    }

    function suspended() {
      return { id, values: values(), draft: { ...draft }, boardIdentity: getState().boardIdentity };
    }

    function configure() {
      document.addEventListener("keydown", (event) => {
        if (["Tab", "Enter", " ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) keyboard = true;
        if (["Tab", "Enter", " "].includes(event.key) || event.target instanceof Node && panel.contains(event.target)) panel.dataset.keyboardFocus = "true";
      }, true);
      document.addEventListener("pointerdown", (event) => {
        keyboard = false;
        panel.dataset.keyboardFocus = event.target instanceof Element && panel.contains(event.target)
          && event.target.matches("textarea, select") ? "true" : "false";
      }, true);
      panel.addEventListener("keydown", onKeydown);
      panel.addEventListener("cancel", (event) => {
        event.preventDefault();
        if (elements.cardPanelMenu.hidden) close();
        else closeMenu({ restoreFocus: true });
      });
      elements.cardPanelClose.addEventListener("click", () => close());
      elements.cardForm.addEventListener("submit", (event) => { event.preventDefault(); flush({ focus: true }); });
      elements.cardPanelMore.addEventListener("click", () => {
        if (elements.cardPanelMenu.hidden) openMenu();
        else closeMenu({ restoreFocus: true });
      });
      elements.cardPanelMenu.addEventListener("click", (event) => {
        const action = event.target.closest("button");
        if (!action || action.disabled) return;
        if (!flush({ focus: true })) return;
        closeMenu({ restoreFocus: true });
        if (action === elements.duplicateCardButton) duplicate(id);
        if (action === elements.moveCardTopButton) move(id, "top");
        if (action === elements.moveCardBottomButton) move(id, "bottom");
        if (action === elements.deleteCardButton) remove(id, elements.cardPanelMore);
      });
      for (const name of textFields) {
        field(name).addEventListener("beforeinput", (event) => interceptLimit(name, event));
        field(name).addEventListener("paste", (event) => interceptLimit(name, event));
        field(name).addEventListener("input", () => {
          if (deleted && !canEditDeleted?.()) return;
          if (name === "title") {
            if (/[\r\n\u2028\u2029]/.test(field(name).value)) setField(name, field(name).value.replace(/\r\n|[\r\n\u2028\u2029]/g, " "));
            if (field(name).value.trim()) setError(titleError(field(name).value));
          }
          if (name === "description") setError(descriptionError(field(name).value), name);
          growText(name);
          clearTimer(name);
          if (pending(name)) {
            typing?.(id, name, baseline(name));
            timers.set(name, root.setTimeout(() => commit(name), 1000));
          } else {
            end?.(id, name);
            sync();
          }
          safety();
        });
        field(name).addEventListener("blur", (event) => {
          if (deleted && !canEditDeleted?.()) return;
          if (event.relatedTarget instanceof Element && event.relatedTarget.closest("#kanbanBoard")) return;
          commit(name, { tidyField: true });
        });
      }
      for (const name of ["column", "assignee", "priority", "area"]) {
        field(name).addEventListener("blur", () => { selectPopup = false; });
        field(name).addEventListener("pointerdown", () => {
          if (!nativeSelectState) selectPopup = !selectPopup;
        });
        field(name).addEventListener("keydown", (event) => {
          if (!nativeSelectState && ([" ", "Enter", "F4"].includes(event.key)
            || event.altKey && ["ArrowDown", "ArrowUp"].includes(event.key))) selectPopup = true;
        });
        field(name).addEventListener("keyup", (event) => {
          if (event.key === "Escape") selectPopup = false;
        });
        field(name).addEventListener("change", () => {
          selectPopup = false;
          if (!flush({ focus: true })) {
            const current = modelValues();
            if (current) setField(name, current[name]);
            return;
          }
          commit(name);
        });
      }
      panel.addEventListener("focusout", (event) => {
        if (event.relatedTarget && !panel.contains(event.relatedTarget)) closeMenu();
      });
      document.addEventListener("pointerdown", (event) => {
        if (!elements.cardPanelMenu.hidden && !elements.cardPanelMenu.contains(event.target) && !elements.cardPanelMore.contains(event.target)) closeMenu();
        if (!(event.target instanceof HTMLSelectElement)) selectPopup = false;
      });
      root.addEventListener("resize", growTitle);
    }

    configure();
    return { open, close, rename, flush, pending, baseline, sync, values, suspended, fromSuspended, isOpen, closeMenu, onKeydown, growTitle, focusField, invalidField };
  }

  root.LedgerBoardTicketPanel = Object.freeze({ create });
})(window);
