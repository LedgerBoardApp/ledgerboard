/**
 * LedgerBoard Diagram Studio: shared DOM helpers and the icon registry.
 *
 * Every Studio script is a classic script that shares the `LedgerBoardStudio`
 * namespace. The webview CSP forbids inline style attributes and external
 * assets, so elements are built with these helpers (text is always data, never
 * markup) and icons are inline SVG built from path data.
 */
(function defineStudioDom(root) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const icons = studio.icons ?? (studio.icons = Object.create(null));

  function applyProps(node, props) {
    for (const [key, value] of Object.entries(props ?? {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.setAttribute("class", value);
      else if (key === "dataset") Object.assign(node.dataset, value);
      else if (key === "style") for (const [name, css] of Object.entries(value)) node.style.setProperty(name, css);
      else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
      else if (key === "text") node.textContent = value;
      else if (value === true) node.setAttribute(key, "");
      else node.setAttribute(key, String(value));
    }
  }

  function append(node, children) {
    for (const child of children.flat(Infinity)) {
      if (child === undefined || child === null || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
  }

  /** `el("button", {class: "x", onClick}, "Label", child)` */
  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    applyProps(node, props);
    append(node, children);
    return node;
  }

  function svgEl(tag, props, ...children) {
    const node = document.createElementNS(SVG_NS, tag);
    applyProps(node, props);
    append(node, children);
    return node;
  }

  function svgFromRecord(record) {
    const node = document.createElementNS(SVG_NS, record.tag);
    for (const [key, value] of Object.entries(record.attrs ?? {})) {
      if (value === undefined || value === null || /^on/i.test(key) || key === "style") continue;
      node.setAttribute(key, String(value));
    }
    if (record.text !== undefined) node.textContent = String(record.text);
    for (const child of record.children ?? []) node.append(svgFromRecord(child));
    return node;
  }

  function clear(node) {
    node.replaceChildren();
    return node;
  }

  /**
   * Icons are stroke glyphs on a 20 × 20 grid. A definition is a path string
   * or `{viewBox?, paths: [string | {d, fill?}]}`. Register under a prefix that
   * names the owner (for example `tool-rect`) so scripts never collide.
   */
  function registerIcons(map) {
    for (const [name, definition] of Object.entries(map)) icons[name] = definition;
  }

  function icon(name, { size = 16, className = "" } = {}) {
    const definition = icons[name];
    const svg = svgEl("svg", {
      class: `studio-icon ${className}`.trim(),
      viewBox: (definition && typeof definition === "object" && definition.viewBox) || "0 0 20 20",
      width: size,
      height: size,
      "aria-hidden": "true",
      focusable: "false",
    });
    const paths = definition === undefined ? [] : typeof definition === "string" ? [definition]
      : (definition.paths ?? []);
    for (const entry of paths) {
      const spec = typeof entry === "string" ? { d: entry } : entry;
      svg.append(svgEl("path", { d: spec.d, ...(spec.fill ? { fill: spec.fill, stroke: "none" } : {}) }));
    }
    return svg;
  }

  studio.dom = Object.freeze({ SVG_NS, el, svgEl, svgFromRecord, clear, icon, registerIcons });

  // Glyphs every surface shares. Owners add their own under their prefixes.
  registerIcons({
    check: "M4.5 10.5l3.5 3.5 7.5-8",
    close: "M5 5l10 10M15 5L5 15",
    plus: "M10 4v12M4 10h12",
    minus: "M4 10h12",
    search: "M8.5 14a5.5 5.5 0 100-11 5.5 5.5 0 000 11zM12.5 12.5L17 17",
    "chevron-right": "M8 5l5 5-5 5",
    "chevron-left": "M12 5l-5 5 5 5",
    "chevron-down": "M5 8l5 5 5-5",
    "chevron-up": "M5 12l5-5 5 5",
    more: { paths: [{ d: "M4 8.8a1.2 1.2 0 110 2.4 1.2 1.2 0 010-2.4zM10 8.8a1.2 1.2 0 110 2.4 1.2 1.2 0 010-2.4zM16 8.8a1.2 1.2 0 110 2.4 1.2 1.2 0 010-2.4z", fill: "currentColor" }] },
  });
})(window);
