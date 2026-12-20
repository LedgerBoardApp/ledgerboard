/**
 * LedgerBoard Diagram Studio: canvas icons. Tool glyphs (`tool-`) drive the floating dock and the
 * shortcut sheet; canvas glyphs (`canvas-`) are used by the canvas context menu, the quick-create
 * popover and the empty-canvas hint. Glyphs sit on the shared 20 × 20 grid with a 1.6 stroke, round
 * caps and joins, in `currentColor`; filled parts use `{d, fill: "currentColor"}`.
 */
(function defineStudioCanvasIcons(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const fill = (d) => ({ d, fill: "currentColor" });
  const circle = (cx, cy, r) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z`;

  const glyphs = {
    "tool-select": { paths: ["M5 3.5l10.2 6.1-4.6 1.1 2.7 4.7-1.9 1.1-2.7-4.7-3.3 3.4z"] },
    "tool-hand": "M7 10.5V5a1.25 1.25 0 012.5 0v4.5M9.5 9V3.75a1.25 1.25 0 012.5 0V9M12 9.25v-4a1.25 1.25 0 012.5 0V11c0 3.6-2.3 6-5.4 6-2.2 0-3.6-1-4.7-2.8L2.8 11.6a1.2 1.2 0 011.9-1.4L7 12.4",
    "tool-rect": "M3.5 5.5h13v9h-13z",
    "tool-rounded": "M6.5 5h7a3 3 0 013 3v4a3 3 0 01-3 3h-7a3 3 0 01-3-3V8a3 3 0 013-3z",
    "tool-ellipse": "M10 4.5c3.9 0 7 2.5 7 5.5s-3.1 5.5-7 5.5S3 13 3 10s3.1-5.5 7-5.5z",
    "tool-diamond": "M10 3l7 7-7 7-7-7z",
    "tool-arrow": "M4 16L15.5 4.5M9 4.5h6.5V11",
    "tool-line": "M4 16L16 4",
    "tool-text": "M4.5 5V3.75h11V5M10 3.75v12.5M7.5 16.25h5",
    "tool-pen": "M13.2 3.8a1.9 1.9 0 012.7 2.7L7.2 15.2 3.5 16.5l1.3-3.7zM11.8 5.2l3 3",
    "tool-eraser": "M8.4 16.5h8.1M3.9 12.1l7.6-7.6a1.8 1.8 0 012.5 0l2.3 2.3a1.8 1.8 0 010 2.5l-6.9 6.9a1.8 1.8 0 01-1.3.5H6.6a1.8 1.8 0 01-1.3-.5l-1.4-1.4a1.8 1.8 0 010-2.7zM7.8 8.2l4.9 4.9",
    "tool-lock": "M6 9V6.5a4 4 0 018 0V9M5 9h10v8H5zM10 12.25v2",
    "tool-unlock": "M6 9V6.5a4 4 0 017.7-1.5M5 9h10v8H5zM10 12.25v2",
    "tool-shapes": { paths: ["M3.5 3.5h6v6h-6z", circle(13.75, 6.5, 3), "M10.5 16.5l3.25-5.5 3.25 5.5z", "M3.5 16.5l3-4.5 3 4.5z"] },
    "tool-more": { paths: [fill("M5 10.6a1.1 1.1 0 110-2.2 1.1 1.1 0 010 2.2zM10 10.6a1.1 1.1 0 110-2.2 1.1 1.1 0 010 2.2zM15 10.6a1.1 1.1 0 110-2.2 1.1 1.1 0 010 2.2z")] },
    "canvas-keyboard": "M2.75 5.5h14.5v9H2.75zM5.5 8.25h.01M8.17 8.25h.01M10.83 8.25h.01M13.5 8.25h.01M5.5 11.75h9",
    "canvas-cut": { paths: [circle(5.5, 14.5, 2.25), circle(14.5, 14.5, 2.25), "M7.2 12.9L15 3.5M12.8 12.9L5 3.5"] },
    "canvas-copy": "M7 7h9.5v9.5H7zM13 7V3.5H3.5V13H7",
    "canvas-paste": "M7 4.25H5.5a1.5 1.5 0 00-1.5 1.5v10.5a1.5 1.5 0 001.5 1.5h9a1.5 1.5 0 001.5-1.5V5.75a1.5 1.5 0 00-1.5-1.5H13M7.5 3h5v2.75h-5z",
    "canvas-duplicate": "M7 7h9.5v9.5H7zM13 7V3.5H3.5V13H7M11.75 9.5v4.5M9.5 11.75H14",
    "canvas-delete": "M3.5 5.5h13M8 5.5V3.75h4V5.5M5.25 5.5l.8 11h7.9l.8-11M8.5 8.75v4.75M11.5 8.75v4.75",
    "canvas-front": "M7.5 7.5h9v9h-9zM12.5 4.5v-1h-9v9h1",
    "canvas-back": "M3.5 3.5h9v9h-9zM15.5 7.5h1v9h-9v-1",
    "canvas-group": "M3 3h3M3 3v3M17 3h-3M17 3v3M3 17h3M3 17v-3M17 17h-3M17 17v-3M6.5 6.5h4.5v4.5H6.5zM9.5 9.5h4v4h-4",
    "canvas-ungroup": "M5 5h5v5H5zM10.5 10.5h4.5v4.5h-4.5z",
    "canvas-lock": "M6 9V6.5a4 4 0 018 0V9M5 9h10v8H5zM10 12.25v2",
    "canvas-unlock": "M6 9V6.5a4 4 0 017.7-1.5M5 9h10v8H5zM10 12.25v2",
    "canvas-align": "M3.5 3v14M6.5 5.5h9v3.5h-9zM6.5 11h5.5v3.5H6.5z",
    "canvas-layout": "M8 3.5h4v4H8zM3 12.5h4v4H3zM13 12.5h4v4h-4zM10 7.5v2.5M5 12.5V10h10v2.5",
    "canvas-tidy": "M3.5 4h13M3.5 16h13M5 8h4v4H5zM11 8h4v4h-4z",
    "canvas-clean": "M3 15h5V5h9M13 2.5L17 5l-4 2.5M3 10h3M10 15h7",
    "canvas-label": "M3.5 14.5L16.5 5.5M8 8.5h5.5v4H8z",
    "canvas-text": "M4.5 5V3.75h11V5M10 3.75v12.5M7.5 16.25h5",
    "canvas-fit-text": "M3.5 6.5v-3h13v3M3.5 13.5v3h13v-3M6.5 8.75h7M7.5 11.25h5",
    "canvas-style-copy": "M5 3.5h10v4.5H5zM15 5.75h1.5V10H10v2.5M8.5 12.5h3v4h-3z",
    "canvas-style-paste": "M5 3.5h10v4.5H5zM15 5.75h1.5V10H10v2.5M8.5 12.5h3v4h-3zM2.75 16.5h3.5",
    "canvas-add": "M10 3.5v13M3.5 10h13",
    "canvas-select-all": "M3.5 3.5h2M8 3.5h4M14.5 3.5h2v2M16.5 8v4M16.5 14.5v2h-2M12 16.5H8M5.5 16.5h-2v-2M3.5 12V8M3.5 5.5v-2M7 7h6v6H7z",
    "canvas-fit": "M3.5 7.5v-4h4M12.5 3.5h4v4M16.5 12.5v4h-4M7.5 16.5h-4v-4M7 7h6v6H7z",
    "canvas-zoom-in": "M8.75 14.5a5.75 5.75 0 100-11.5 5.75 5.75 0 000 11.5zM12.9 12.9L17 17M8.75 6.25v5M6.25 8.75h5",
    "canvas-zoom-out": "M8.75 14.5a5.75 5.75 0 100-11.5 5.75 5.75 0 000 11.5zM12.9 12.9L17 17M6.25 8.75h5",
    "canvas-connect": { paths: ["M3.5 7h5v6h-5zM11.5 10h5M14 7.5l2.5 2.5-2.5 2.5", "M8.5 10h3"] },
    "canvas-search": "M8.5 14a5.5 5.5 0 100-11 5.5 5.5 0 000 11zM12.5 12.5L17 17",
    "canvas-library": "M3.5 3.5h5.5v5.5H3.5zM11 3.5h5.5v5.5H11zM3.5 11h5.5v5.5H3.5zM11 11h5.5v5.5H11z",
    "canvas-drag": "M10 2.75v14.5M2.75 10h14.5M7.75 5L10 2.75 12.25 5M7.75 15L10 17.25 12.25 15M5 7.75L2.75 10 5 12.25M15 7.75L17.25 10 15 12.25",
    "canvas-route-straight": "M4 16L16 4",
    "canvas-route-elbow": "M4 16V10h12V4",
    "canvas-route-curve": "M4 16C4 8 16 12 16 4",
  };

  studio.dom.registerIcons(glyphs);
})(window);
