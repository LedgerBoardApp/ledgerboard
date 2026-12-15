function checkoutDiagram() {
  return {
    version: 1,
    id: 'checkout',
    title: 'Checkout',
    tickets: ['AO-002'],
    pages: {
      p1: {
        name: 'Overview',
        objects: {
          a: { kind: 'rect', text: 'Checkout', box: [0, 0, 140, 60] },
          b: { kind: 'rect', text: 'Mail', box: [260, 0, 140, 60] },
          e: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'send' },
        },
        order: ['e', 'a', 'b'],
      },
    },
    pageOrder: ['p1'],
  };
}

function queueOperations() {
  return [
    { op: 'addNode', id: 'q', shape: 'rect', text: 'Queue', between: ['a', 'b'] },
    { op: 'removeEdge', id: 'e' },
    { op: 'connect', id: 'e1', from: ['a', 'east'], to: 'q' },
    { op: 'connect', id: 'e2', from: 'q', to: ['b', 'west'] },
  ];
}

function chainDiagram(length) {
  const document = checkoutDiagram();
  const page = document.pages.p1;
  page.objects = {};
  page.order = [];
  for (let i = 0; i < length; i++) {
    const node = `n${i}`;
    page.objects[node] = { kind: 'rect', box: [i % 100 * 100, Math.floor(i / 100) * 100, 60, 40] };
    page.order.push(node);
    if (i > 0) {
      const edge = `e${i}`;
      page.objects[edge] = { kind: 'arrow', from: [`n${i - 1}`, 'east'], to: [node, 'west'] };
      page.order.push(edge);
    }
  }
  return document;
}

module.exports = { checkoutDiagram, queueOperations, chainDiagram };
