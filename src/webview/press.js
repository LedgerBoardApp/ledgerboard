(function defineLedgerBoardPress(root) {
  "use strict";

  const controls = "button, [role='button'], [role='switch']";

  function guard(scope, onRelease, { pointerSelector = controls } = {}) {
    let pointer = null;
    let key = null;
    let frame = 0;
    let finishing = false;

    function control(target, selector) {
      const match = target instanceof root.Element ? target.closest(selector) : null;
      return match && scope.contains(match) ? match : null;
    }

    function held() { return Boolean(pointer || key || finishing); }

    function schedule() {
      if (frame) return;
      frame = root.requestAnimationFrame(() => {
        frame = 0;
        finishing = false;
        onRelease();
      });
    }

    function flush() {
      if (frame || (pointer || key)) return;
      // Keep the original node through native click dispatch after pointer/key release.
      finishing = true;
      schedule();
    }

    function click(event) {
      if (!pointer && !key && !finishing) return;
      if (!control(event.target, pointerSelector) && !control(event.target, controls)) return;
      // The click's handlers may redraw and immediately use the new nodes; outside changes still wait for the frame.
      pointer = null;
      key = null;
      finishing = false;
      schedule();
    }

    function clearPointer() {
      if (!pointer) return;
      pointer = null;
      flush();
    }

    function clearKey() {
      if (!key) return;
      key = null;
      flush();
    }

    function begin() {
      if (frame) root.cancelAnimationFrame(frame);
      frame = 0;
      finishing = false;
    }

    function down(event) {
      if (pointer || event.isPrimary === false || (event.button !== undefined && event.button !== 0)) return;
      const target = control(event.target, pointerSelector);
      if (!target || target.disabled) return;
      begin();
      pointer = { id: event.pointerId, type: event.pointerType, x: event.clientX, y: event.clientY };
    }

    function move(event) {
      if (!pointer || pointer.type !== "touch" || event.pointerId !== pointer.id) return;
      if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 8) clearPointer();
    }

    function up(event) {
      if (pointer && event.pointerId === pointer.id) clearPointer();
    }

    function drag(event) {
      if (pointer && scope.contains(event.target)) clearPointer();
    }

    function keydown(event) {
      if (key || event.repeat || event.altKey || event.ctrlKey || event.metaKey || ![" ", "Spacebar"].includes(event.key)) return;
      const target = control(event.target, controls);
      if (!target || target.disabled) return;
      begin();
      key = target;
    }

    function keyup(event) {
      if (key && [" ", "Spacebar"].includes(event.key)) clearKey();
    }

    function focusout(event) {
      if (key && event.target === key && event.relatedTarget !== key) clearKey();
    }

    function blur(event) {
      if (event.target !== root) return;
      clearPointer();
      clearKey();
    }

    function visibility() {
      if (root.document.hidden) {
        clearPointer();
        clearKey();
      }
    }

    function pagehide() {
      clearPointer();
      clearKey();
    }

    scope.addEventListener("pointerdown", down, true);
    scope.addEventListener("keydown", keydown, true);
    scope.addEventListener("click", click, true);
    scope.addEventListener("focusout", focusout, true);
    root.addEventListener("pointermove", move, { capture: true, passive: true });
    root.addEventListener("pointerup", up, true);
    root.addEventListener("pointercancel", up, true);
    root.addEventListener("dragstart", drag, true);
    root.addEventListener("keyup", keyup, true);
    root.addEventListener("blur", blur, true);
    root.addEventListener("pagehide", pagehide);
    root.document.addEventListener("visibilitychange", visibility);

    return Object.freeze({
      held,
      destroy() {
        scope.removeEventListener("pointerdown", down, true);
        scope.removeEventListener("keydown", keydown, true);
        scope.removeEventListener("click", click, true);
        scope.removeEventListener("focusout", focusout, true);
        root.removeEventListener("pointermove", move, true);
        root.removeEventListener("pointerup", up, true);
        root.removeEventListener("pointercancel", up, true);
        root.removeEventListener("dragstart", drag, true);
        root.removeEventListener("keyup", keyup, true);
        root.removeEventListener("blur", blur, true);
        root.removeEventListener("pagehide", pagehide);
        root.document.removeEventListener("visibilitychange", visibility);
        if (frame) root.cancelAnimationFrame(frame);
        pointer = null;
        key = null;
        frame = 0;
        finishing = false;
      },
    });
  }

  root.LedgerBoardPress = Object.freeze({ guard });
})(window);
