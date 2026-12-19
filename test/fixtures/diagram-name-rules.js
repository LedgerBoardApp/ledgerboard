// The diagram tree naming rules as one table, shared by every layer that
// validates names: the shared host rules, the webview gallery model, the web
// app host and the VS Code host. A name in `folder` is a valid folder name; a
// name in `diagram` is a diagram file the hosts list and manage. Every other
// combination must be rejected.
const DIAGRAM_NAME_RULES = Object.freeze([
  { name: 'Checkout.ledgerdraw', folder: true, diagram: true },
  { name: 'legacy flow.ledger.json', folder: true, diagram: true },
  { name: 'Upper.LEDGERDRAW', folder: true, diagram: true },
  { name: 'Mixed.Ledger.json', folder: true, diagram: true },
  { name: 'Azure landing zone', folder: true, diagram: false },
  { name: 'v1.2 notes', folder: true, diagram: false },
  { name: 'console.ledgerdraw', folder: true, diagram: true },
  { name: 'Ünïcode 図.ledgerdraw', folder: true, diagram: true },
  { name: `${'a'.repeat(109)}.ledgerdraw`, folder: true, diagram: true },
  { name: `${'a'.repeat(110)}.ledgerdraw`, folder: false, diagram: false },
  { name: 'plain.json', folder: true, diagram: false },
  { name: '.ledgerdraw', folder: false, diagram: false },
  { name: '', folder: false, diagram: false },
  { name: '.', folder: false, diagram: false },
  { name: '..', folder: false, diagram: false },
  { name: '.hidden.ledgerdraw', folder: false, diagram: false },
  { name: 'trailing dot.', folder: false, diagram: false },
  { name: ' leading space.ledgerdraw', folder: false, diagram: false },
  { name: 'trailing space.ledgerdraw ', folder: false, diagram: false },
  { name: 'a/b.ledgerdraw', folder: false, diagram: false },
  { name: 'a\\b.ledgerdraw', folder: false, diagram: false },
  { name: 'C:.ledgerdraw', folder: false, diagram: false },
  { name: 'star*.ledgerdraw', folder: false, diagram: false },
  { name: 'question?.ledgerdraw', folder: false, diagram: false },
  { name: 'quote".ledgerdraw', folder: false, diagram: false },
  { name: 'angle<.ledgerdraw', folder: false, diagram: false },
  { name: 'angle>.ledgerdraw', folder: false, diagram: false },
  { name: 'pipe|.ledgerdraw', folder: false, diagram: false },
  { name: 'tab\t.ledgerdraw', folder: false, diagram: false },
  { name: 'null\u0000.ledgerdraw', folder: false, diagram: false },
  { name: 'delete\u007f.ledgerdraw', folder: false, diagram: false },
  { name: 'CON', folder: false, diagram: false },
  { name: 'con.ledgerdraw', folder: false, diagram: false },
  { name: 'Nul .ledger.json', folder: false, diagram: false },
  { name: 'prn', folder: false, diagram: false },
  { name: 'AUX.txt', folder: false, diagram: false },
  { name: 'com1.ledgerdraw', folder: false, diagram: false },
  { name: 'LPT9', folder: false, diagram: false },
  { name: 'COM\u00b9', folder: false, diagram: false },
  { name: 'com10.ledgerdraw', folder: true, diagram: true },
]);

module.exports = { DIAGRAM_NAME_RULES };
