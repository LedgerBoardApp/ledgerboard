/**
 * LedgerBoard Diagram Studio: icons for the Format inspector (`fmt-`), the shape library (`lib-`) and
 * the page tabs (`page-`). Glyphs are drawn on the shared 20 × 20 grid with a 1.6 stroke, round caps
 * and joins, in `currentColor`; filled parts use `{d, fill: "currentColor"}`. The tree, top bar and
 * home icons (`tree-`, `bar-`, `home-`) and the canvas icons (`tool-`, `canvas-`) live with their owners.
 */
(function defineStudioChromeIcons(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const fill = (d) => ({ d, fill: "currentColor" });
  const circle = (cx, cy, r) => `M${cx - r} ${cy}A${r} ${r} 0 1 0 ${cx + r} ${cy}A${r} ${r} 0 1 0 ${cx - r} ${cy}Z`;

  // Arrowheads point right (the end of a connector); start variants are mirrored so the head points
  // left. The paths use absolute M, L, H, V, A and Z commands only, which keeps mirroring exact.
  const arrowheads = {
    none: ["M3 10H17"],
    arrow: ["M3 10H16.5", "M12 5.5L16.5 10L12 14.5"],
    triangle: ["M3 10H11", fill("M10.5 5.5L17.5 10L10.5 14.5Z")],
    triangleOpen: ["M3 10H10.5", "M10.5 5.5L17.5 10L10.5 14.5Z"],
    diamond: ["M3 10H9", fill("M9 10L13 6.5L17 10L13 13.5Z")],
    diamondOpen: ["M3 10H9", "M9 10L13 6.5L17 10L13 13.5Z"],
    circle: ["M3 10H12", fill(circle(14.5, 10, 2.8))],
    circleOpen: ["M3 10H11.7", circle(14.5, 10, 2.8)],
    bar: ["M3 10H16.5", "M16.5 5.5V14.5"],
    crowFoot: ["M3 10H17", "M11.5 10L17 5.5", "M11.5 10L17 14.5", "M10.5 6V14"],
  };

  function mirrorPath(d) {
    const tokens = d.match(/[A-Za-z]|-?\d*\.?\d+/g) ?? [];
    const out = [];
    let command = "";
    let index = 0;
    while (index < tokens.length) {
      if (/[A-Za-z]/.test(tokens[index])) {
        command = tokens[index++];
        out.push(command);
        if (command === "Z") continue;
      }
      const take = (count) => tokens.slice(index, (index += count)).map(Number);
      if (command === "M" || command === "L") {
        const [x, y] = take(2);
        out.push(`${20 - x} ${y}`);
      } else if (command === "H") {
        out.push(`${20 - take(1)[0]}`);
      } else if (command === "V") {
        out.push(`${take(1)[0]}`);
      } else if (command === "A") {
        const [rx, ry, rotation, large, sweep, x, y] = take(7);
        out.push(`${rx} ${ry} ${-rotation} ${large} ${sweep ? 0 : 1} ${20 - x} ${y}`);
      } else {
        index++;
      }
    }
    return out.join("");
  }

  const mirror = (paths) => paths.map((entry) => (typeof entry === "string" ? mirrorPath(entry) : { ...entry, d: mirrorPath(entry.d) }));

  const icons = {
    // Alignment, distribution and order
    "fmt-align-left": ["M3.5 3V17", "M6.5 5.5H15V8.5H6.5Z", "M6.5 11.5H12V14.5H6.5Z"],
    "fmt-align-center": ["M10 3V17", "M5 5.5H15V8.5H5Z", "M7 11.5H13V14.5H7Z"],
    "fmt-align-right": ["M16.5 3V17", "M5 5.5H13.5V8.5H5Z", "M8 11.5H13.5V14.5H8Z"],
    "fmt-align-top": ["M3 3.5H17", "M5.5 6.5H8.5V15H5.5Z", "M11.5 6.5H14.5V12H11.5Z"],
    "fmt-align-middle": ["M3 10H17", "M5.5 5H8.5V15H5.5Z", "M11.5 7H14.5V13H11.5Z"],
    "fmt-align-bottom": ["M3 16.5H17", "M5.5 5H8.5V13.5H5.5Z", "M11.5 8H14.5V13.5H11.5Z"],
    "fmt-distribute-x": ["M3.5 4V16", "M16.5 4V16", "M8 6.5H12V13.5H8Z"],
    "fmt-distribute-y": ["M4 3.5H16", "M4 16.5H16", "M6.5 8H13.5V12H6.5Z"],
    "fmt-order-front": ["M5 3.5H15", "M10 17V7.5", "M6.5 11L10 7.5L13.5 11"],
    "fmt-order-forward": ["M10 16V5", "M6.5 8.5L10 5L13.5 8.5", "M6 16.5H14"],
    "fmt-order-backward": ["M10 4V15", "M6.5 11.5L10 15L13.5 11.5", "M6 3.5H14"],
    "fmt-order-back": ["M5 16.5H15", "M10 3V12.5", "M6.5 9L10 12.5L13.5 9"],
    // Grouping, locking, visibility, layers
    "fmt-group": ["M3 6.5V3H6.5", "M13.5 3H17V6.5", "M17 13.5V17H13.5", "M6.5 17H3V13.5", "M6.5 6.5H11V11H6.5Z", "M9 9H13.5V13.5H9Z"],
    "fmt-ungroup": ["M3.5 3.5H9.5V9.5H3.5Z", "M10.5 10.5H16.5V16.5H10.5Z"],
    "fmt-lock": ["M5.5 9H14.5A1 1 0 0 1 15.5 10V16A1 1 0 0 1 14.5 17H5.5A1 1 0 0 1 4.5 16V10A1 1 0 0 1 5.5 9Z", "M7 9V6.5A3 3 0 0 1 13 6.5V9"],
    "fmt-unlock": ["M5.5 9H14.5A1 1 0 0 1 15.5 10V16A1 1 0 0 1 14.5 17H5.5A1 1 0 0 1 4.5 16V10A1 1 0 0 1 5.5 9Z", "M7 9V6.5A3 3 0 0 1 12.8 5.4"],
    "fmt-eye": ["M2.5 10C2.5 10 5.3 5 10 5C14.7 5 17.5 10 17.5 10C17.5 10 14.7 15 10 15C5.3 15 2.5 10 2.5 10Z", circle(10, 10, 2.2)],
    "fmt-eye-off": ["M3 3L17 17", "M8.2 5.2A7.6 7.6 0 0 1 10 5C14.7 5 17.5 10 17.5 10A13 13 0 0 1 15.5 12.6", "M12.9 14.3A6.9 6.9 0 0 1 10 15C5.3 15 2.5 10 2.5 10A13 13 0 0 1 5.7 6.4", "M8.4 8.5A2.2 2.2 0 0 0 11.5 11.6"],
    "fmt-layers": ["M10 3L17 6.8L10 10.6L3 6.8Z", "M3 10.2L10 14L17 10.2", "M3 13.6L10 17.4L17 13.6"],
    "fmt-sliders": ["M3 5H7", "M11 5H17", "M3 10H11", "M15 10H17", "M3 15H5", "M9 15H17", circle(9, 5, 2), circle(13, 10, 2), circle(7, 15, 2)],
    // Strokes
    "fmt-dash-solid": ["M3 10H17"],
    "fmt-dash-dashed": ["M3 10H6.5", "M8.25 10H11.75", "M13.5 10H17"],
    "fmt-dash-dotted": [fill(circle(4, 10, 1.15)), fill(circle(8, 10, 1.15)), fill(circle(12, 10, 1.15)), fill(circle(16, 10, 1.15))],
    "fmt-sketch-0": ["M3 14.5C5.5 7.5 14.5 7.5 17 14.5"],
    "fmt-sketch-1": ["M3 14.5C5.5 7.5 14.5 7.5 17 14.5", "M3.8 13C6.6 7.2 13.8 6.6 16.4 13.4"],
    "fmt-sketch-2": ["M3 14.5C4.5 9 7 7.8 9.5 8.6C12 9.4 13.5 8 17 14", "M3.6 12.4C5.5 8.4 7.4 6.6 10.2 7.6C13 8.6 14.6 9.6 16.2 12.8", "M4.4 15.4C6 11 8.5 10.6 11 11.2"],
    "fmt-corner-sharp": ["M4 16V4H16"],
    "fmt-corner-round": ["M4 16V10A6 6 0 0 1 10 4H16"],
    "fmt-width-1": [fill("M3.5 9.5H16.5A0.5 0.5 0 0 1 16.5 10.5H3.5A0.5 0.5 0 0 1 3.5 9.5Z")],
    "fmt-width-2": [fill("M4 9H16A1 1 0 0 1 16 11H4A1 1 0 0 1 4 9Z")],
    "fmt-width-4": [fill("M4.5 8.25H15.5A1.75 1.75 0 0 1 15.5 11.75H4.5A1.75 1.75 0 0 1 4.5 8.25Z")],
    "fmt-width-6": [fill("M5 7.5H15A2.5 2.5 0 0 1 15 12.5H5A2.5 2.5 0 0 1 5 7.5Z")],
    "fmt-rotate": ["M16 10A6 6 0 1 1 13.6 5.2", "M13.9 2.4L13.6 5.2L16.4 5.6"],
    "fmt-shadow": ["M3.5 3.5H13.5V13.5H3.5Z", fill("M15 6V15H6V16.6H16.6V6Z")],
    "fmt-opacity": [circle(10, 10, 6.5), fill("M10 3.5A6.5 6.5 0 0 1 10 16.5Z")],
    // Connectors
    "fmt-route-straight": ["M4 16L16 4", fill(circle(4, 16, 1.4)), fill(circle(16, 4, 1.4))],
    "fmt-route-elbow": ["M4 16H10V4H16", fill(circle(4, 16, 1.4)), fill(circle(16, 4, 1.4))],
    "fmt-route-curve": ["M4 16C11 16 9 4 16 4", fill(circle(4, 16, 1.4)), fill(circle(16, 4, 1.4))],
    "fmt-swap": ["M4 7H16", "M13 4L16 7L13 10", "M16 13H4", "M7 10L4 13L7 16"],
    "fmt-connect": ["M3 12.5H8V16.5H3Z", "M12 3.5H17V7.5H12Z", "M8 14.5C12 14.5 14.5 12 14.5 7.5"],
    "fmt-label-position": ["M3 13H17", "M8 6H12V10H8Z", "M10 10V13"],
    // Text
    "fmt-bold": ["M6 4H11A3 3 0 0 1 11 10H6Z", "M6 10H12A3 3 0 0 1 12 16H6Z"],
    "fmt-italic": ["M8.5 4H15", "M5 16H11.5", "M12 4L8.5 16"],
    "fmt-text-left": ["M3.5 5H16.5", "M3.5 8.5H11.5", "M3.5 12H16.5", "M3.5 15.5H11.5"],
    "fmt-text-center": ["M3.5 5H16.5", "M6 8.5H14", "M3.5 12H16.5", "M6 15.5H14"],
    "fmt-text-right": ["M3.5 5H16.5", "M8.5 8.5H16.5", "M3.5 12H16.5", "M8.5 15.5H16.5"],
    "fmt-valign-top": ["M3.5 3.5H16.5", "M6.5 7H13.5", "M6.5 10H13.5"],
    "fmt-valign-middle": ["M3.5 3.5H16.5", "M3.5 16.5H16.5", "M6.5 8.5H13.5", "M6.5 11.5H13.5"],
    "fmt-valign-bottom": ["M3.5 16.5H16.5", "M6.5 10H13.5", "M6.5 13H13.5"],
    // Objects and actions
    "fmt-trash": ["M4 6H16", "M8 6V4.5H12V6", "M5.5 6L6.3 16A1 1 0 0 0 7.3 16.9H12.7A1 1 0 0 0 13.7 16L14.5 6", "M8.5 9V14", "M11.5 9V14"],
    "fmt-duplicate": ["M7 7H16V16H7Z", "M13 7V4H4V13H7"],
    "fmt-reset": ["M4 10A6 6 0 1 0 6 5.5", "M4 3.5V7H7.5"],
    "fmt-fit-text": ["M3 4H17", "M3 16H17", "M4 8.5H11", "M4 11.5H9", "M15 6.5V13.5", "M13.5 8L15 6.5L16.5 8", "M13.5 12L15 13.5L16.5 12"],
    "fmt-kind-shape": ["M4 5H16A1 1 0 0 1 17 6V14A1 1 0 0 1 16 15H4A1 1 0 0 1 3 14V6A1 1 0 0 1 4 5Z"],
    "fmt-kind-text": ["M5 5H15", "M10 5V16", "M8 16H12"],
    "fmt-kind-connector": ["M4 16L15 5", "M10 5H15V10"],
    "fmt-kind-line": ["M4 16L16 4"],
    "fmt-kind-ellipse": ["M10 4.5C14.1 4.5 17 7 17 10S14.1 15.5 10 15.5S3 13 3 10S5.9 4.5 10 4.5Z"],
    "fmt-kind-diamond": ["M10 3L17 10L10 17L3 10Z"],
    "fmt-kind-image": ["M4 4H16V16H4Z", "M4 13.5L8 9.5L11 12.5L13 10.5L16 13.5", fill(circle(12.5, 7.5, 1.2))],
    "fmt-kind-ink": ["M3.5 14C5.5 9.5 7.5 8 9.5 11C11.5 14 13 13 16.5 6"],
    "fmt-kind-group": ["M3 6.5V3H6.5", "M13.5 3H17V6.5", "M17 13.5V17H13.5", "M6.5 17H3V13.5", "M7 7H13V13H7Z"],
    "fmt-more": [fill(circle(4, 10, 1.25)), fill(circle(10, 10, 1.25)), fill(circle(16, 10, 1.25))],
    // Shape library
    "lib-shapes": ["M3.5 3.5H9V9H3.5Z", circle(14, 6.25, 2.75), "M6.25 11L9.2 16.5H3.3Z", "M14 11L17 14L14 17L11 14Z"],
    "lib-pack": ["M10 2.8L16.5 6.4V13.6L10 17.2L3.5 13.6V6.4Z", "M3.5 6.4L10 10L16.5 6.4", "M10 10V17.2"],
    "lib-recent": [circle(10, 10, 7), "M10 6V10L12.6 11.8"],
    "lib-empty": ["M8.5 14A5.5 5.5 0 1 0 8.5 3A5.5 5.5 0 1 0 8.5 14Z", "M12.5 12.5L17 17", "M6.5 6.5L10.5 10.5", "M10.5 6.5L6.5 10.5"],
    "lib-error": ["M10 3.5L17.5 16.5H2.5Z", "M10 8.5V12", fill(circle(10, 14.2, 0.9))],
    "lib-insert": [circle(10, 10, 7), "M10 6.5V13.5", "M6.5 10H13.5"],
    // Page tabs
    "page-add": ["M10 4V16", "M4 10H16"],
    "page-file": ["M5.5 3H11.5L15 6.5V17H5.5Z", "M11.5 3V6.5H15"],
    "page-rename": ["M12.5 4.5L15.5 7.5L8 15H5V12Z", "M11 6L14 9"],
    "page-duplicate": ["M7 7H16V16H7Z", "M13 7V4H4V13H7"],
    "page-move-left": ["M15.5 10H4.5", "M8.5 6L4.5 10L8.5 14"],
    "page-move-right": ["M4.5 10H15.5", "M11.5 6L15.5 10L11.5 14"],
    "page-delete": ["M4 6H16", "M8 6V4.5H12V6", "M5.5 6L6.3 16A1 1 0 0 0 7.3 16.9H12.7A1 1 0 0 0 13.7 16L14.5 6"],
  };

  for (const [id, paths] of Object.entries(arrowheads)) {
    icons[`fmt-arrow-end-${id}`] = paths;
    icons[`fmt-arrow-start-${id}`] = mirror(paths);
  }

  studio.dom?.registerIcons(Object.fromEntries(Object.entries(icons).map(([name, paths]) => [name, { paths }])));
})(window);
