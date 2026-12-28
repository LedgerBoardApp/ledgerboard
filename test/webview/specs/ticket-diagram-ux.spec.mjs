import { expect, test } from '@playwright/test';

import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { openBoard, openCardDialog, openSettings, quickAdd, setHarnessTheme } from './helpers.mjs';
import { diagramSource, homeBlank, hostSource, openDiagrams, parseDiagram, watchErrors } from './studio-chrome-fixture.mjs';
import { emptyDiagram } from './studio-panels-fixture.mjs';
import { drawRectangle } from './studio-persistence-helpers.mjs';

const pictureTitle = 'A linked drawing with a long name that wraps in a phone message';
const phone = { width: 390, height: 844 };

function linked(name = 'Launch', tickets = ['AO-001']) {
  return { path: `${name}.ledgerdraw`, source: diagramSource('launch', name, { tickets }) };
}

async function boardWithPicture(page, { density = 'comfortable', two = false } = {}) {
  await openBoard(page);
  if (two || density !== 'comfortable') {
    await page.evaluate(({ density, two }) => {
      const harness = window.ledgerboardHarness;
      const model = window.LedgerBoardModel;
      const board = model.parseBoard(harness.boardSource());
      if (two) model.findCard(board, 'AO-002').card.detailValues.description = '';
      const config = model.parseConfig(harness.configSource());
      config.appearance.density = density;
      harness.externalWrite({
        boardSource: model.serializeBoard(board),
        configSource: model.serializeConfig(harness.configSource(), config),
      });
    }, { density, two });
  }
  await expect(page.locator('#appShell')).toHaveAttribute('data-density', density);
  if (two) await expect(page.locator('[data-card-id="AO-002"] .card-description')).toHaveCount(0);
  await page.evaluate((file) => window.ledgerboardHarness.seedDiagramTree([file]),
    linked('Launch', two ? ['AO-001', 'AO-002'] : ['AO-001']));
  await expect(page.locator('[data-linked-ticket="AO-001"]')).toBeVisible();
  if (two) await expect(page.locator('[data-linked-ticket="AO-002"]')).toBeVisible();
}

async function pictureGeometry(page, id) {
  const shell = page.locator(`[data-card-id="${id}"]`).locator('..');
  await expect(shell.locator('.card-linked-preview .diagram-picture-art')).toBeVisible();
  return shell.evaluate((node) => {
    const rect = (element) => {
      const box = element.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, height: box.height };
    };
    const space = node.querySelector('.card-linked-space');
    const picture = node.querySelector('.card-linked-preview');
    const art = picture.querySelector('.diagram-picture-art');
    const caption = picture.querySelector('.diagram-picture-caption');
    const description = node.querySelector('.card-description');
    const footer = node.querySelector('.card-footer');
    return {
      space: rect(space), picture: rect(picture), art: rect(art), caption: rect(caption),
      following: rect(description && getComputedStyle(description).display !== 'none' ? description : footer),
    };
  });
}

async function setPeople(page, count, context) {
  if (context === 'folder') {
    await page.evaluate((count) => {
      const harness = window.ledgerboardHarness;
      const model = window.LedgerBoardModel;
      const config = model.parseConfig(harness.configSource());
      config.people = Array.from({ length: count }, (_, index) => ({
        id: `person-${index + 1}`, name: `Person ${index + 1}`, color: '#7257b5',
      }));
      harness.externalWrite({ configSource: model.serializeConfig(harness.configSource(), config) });
    }, count);
  } else if (count) {
    await openSettings(page, 'people');
    await page.evaluate((count) => {
      for (let index = 0; index < count; index++) document.getElementById('addPersonButton').click();
    }, count);
    await expect(page.locator('#peopleList .person-row')).toHaveCount(count);
    await page.locator('#settingsCloseButton').click();
  }
  await expect(page.locator('#boardMembers .board-person')).toHaveCount(count);
}

async function folderPeople(page, count) {
  await page.route((url) => url.pathname === '/' && url.searchParams.get('scenario') === 'empty', async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const tag = html.match(/(<script type="application\/json" id="harnessBundle"[^>]*>)([\s\S]*?)(<\/script>)/);
    if (!tag) throw new Error('The folder fixture did not provide its bundle.');
    const bundle = JSON.parse(tag[2]);
    const fenced = bundle.configSource.match(/```json\s*([\s\S]*?)\s*```/);
    if (!fenced) throw new Error('The folder fixture did not provide its configuration.');
    const config = JSON.parse(fenced[1]);
    config.people = Array.from({ length: count }, (_, index) => ({
      id: `person-${index + 1}`, name: `Person ${index + 1}`, color: '#7257b5',
    }));
    bundle.configSource = bundle.configSource.replace(fenced[1], JSON.stringify(config, null, 2));
    await route.fulfill({ response, body: html.replace(tag[0], `${tag[1]}${JSON.stringify(bundle).replaceAll('<', '\\u003c')}${tag[3]}`) });
  });
  await openBoard(page, { scenario: 'empty' });
}

async function expectToolbarFits(page, width) {
  const geometry = await page.evaluate(() => {
    const rect = (element) => {
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, width: box.width, height: box.height };
    };
    const group = document.getElementById('boardToolGroup');
    const items = [...group.children].filter((element) => element.getBoundingClientRect().width > 0
      && element.getBoundingClientRect().height > 0 && getComputedStyle(element).visibility !== 'hidden'
      && getComputedStyle(element).position !== 'absolute');
    const add = document.getElementById('addCardButton');
    return {
      items: items.map((element) => ({ id: element.id || element.className, ...rect(element) })),
      add: rect(add), scroll: group.scrollWidth, available: group.clientWidth, textFits: add.scrollWidth <= add.clientWidth + 1,
    };
  });
  expect.soft(geometry.add.left, 'New ticket left').toBeGreaterThanOrEqual(0);
  expect.soft(geometry.add.right, 'New ticket right').toBeLessThanOrEqual(width - 8);
  expect.soft(geometry.add.width, 'New ticket width').toBeGreaterThanOrEqual(80);
  expect.soft(geometry.add.height, 'New ticket height').toBeGreaterThanOrEqual(40);
  expect.soft(geometry.textFits, 'New ticket text').toBe(true);
  expect.soft(geometry.scroll, 'toolbar scroll width').toBeLessThanOrEqual(geometry.available + 1);
  for (const item of geometry.items) {
    expect.soft(item.left, `${item.id} left`).toBeGreaterThanOrEqual(0);
    expect.soft(item.right, `${item.id} right`).toBeLessThanOrEqual(width);
    expect.soft(Math.abs(item.top - geometry.add.top), `${item.id} row`).toBeLessThan(2);
  }
  for (let index = 1; index < geometry.items.length; index++) {
    expect.soft(geometry.items[index - 1].right, `${geometry.items[index - 1].id} before ${geometry.items[index].id}`)
      .toBeLessThanOrEqual(geometry.items[index].left + 1);
  }
}

for (const width of [320, 390, 760, 768, 1280]) {
  for (const density of ['comfortable', 'compact']) {
    test(`a ticket picture reserves its own height at ${width}px in ${density} density`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await boardWithPicture(page, { density, two: true });
      await page.evaluate(() => document.fonts.ready);
      for (const id of ['AO-001', 'AO-002']) {
        const geometry = await pictureGeometry(page, id);
        expect.soft(geometry.space.height, `${id} reserved height`).toBeCloseTo(geometry.art.height + geometry.caption.height, 1);
        expect.soft(geometry.picture.height, `${id} picture height`).toBeCloseTo(geometry.space.height, 1);
        expect.soft(geometry.picture.bottom + 4, `${id} picture clears the next row`).toBeLessThanOrEqual(geometry.following.top);
        if (density === 'comfortable') {
          expect.soft(geometry.following.top - geometry.picture.bottom, `${id} picture breathing room`).toBeGreaterThanOrEqual(11);
        }
      }
    });
  }
}

for (const width of [320, 360, 390, 430]) {
  for (const [context, counts] of [['folder', [1, 6, 30]], ['new project', [1, 6, 30]], ['sample', [4]]]) {
    for (const count of counts) {
      test(`the ${context} toolbar keeps New ticket whole with ${count} people at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        if (context === 'folder') await folderPeople(page, count);
        else if (context === 'new project') {
          await page.goto('/?standalone');
          await page.locator('#startNewBoardButton').click();
          await expect(page.locator('#boardView')).toBeVisible();
          await expect(page.locator('.kanban-column')).toHaveCount(5);
          await expect(page.locator('#appShell')).toHaveAttribute('data-project', 'true');
        } else {
          await page.goto('/?standalone#example');
          await expect(page.locator('#boardTitle')).toHaveText('Website launch');
        }
        if (context === 'new project') await setPeople(page, count, context);
        await expect(page.locator('#boardMembers .board-person')).toHaveCount(count);
        await page.evaluate(() => document.fonts.ready);
        await expectToolbarFits(page, width);
      });
    }
  }
}

test('the phone toolbar keeps Link diagrams and its space when the diagram folder changes', async ({ page }) => {
  await page.setViewportSize(phone);
  await openBoard(page, { scenario: 'empty' });
  await setPeople(page, 6, 'folder');
  const link = page.locator('#boardLinkDiagramsButton');
  await expect(link).toBeVisible();
  const faces = page.locator('#boardMembers .board-person:visible');
  const linkedFaces = await faces.count();
  await page.evaluate(() => {
    window.ledgerboardHarness.setDiagramTreeAvailable(false);
    window.ledgerboardHarness.signalDiagramTreeChange();
  });
  await expect(link).toBeVisible();
  await expect.poll(() => faces.count()).toBe(linkedFaces);
  await link.click();
  await expect(page.locator('#boardDiagramTrayHint')).toHaveText('No diagrams yet.');
  await expect(page.locator('#boardDiagramTrayNew')).toBeVisible();
  await page.locator('#boardDiagramTrayClose').click();
  await expectToolbarFits(page, phone.width);
  await page.evaluate(() => {
    window.ledgerboardHarness.setDiagramTreeAvailable(true);
    window.ledgerboardHarness.signalDiagramTreeChange();
  });
  await expect(link).toBeVisible();
  await expect.poll(() => faces.count()).toBe(linkedFaces);
  await expectToolbarFits(page, phone.width);
});

for (const width of [360, 390]) {
  test(`the phone shape search icon is centred in its field at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await boardWithPicture(page);
    await page.locator('[data-linked-ticket="AO-001"]').click();
    const [field, icon] = await Promise.all([
      page.locator('#studioLibrarySearch').boundingBox(),
      page.locator('.studio-lib-search-icon').boundingBox(),
    ]);
    expect(Math.abs(icon.y + icon.height / 2 - field.y - field.height / 2)).toBeLessThanOrEqual(1);
  });
}

for (const viewport of [{ width: 390, height: 664 }, { width: 360, height: 640 }, phone]) {
  test(`empty-page suggestions fit whole between the dock and pages at ${viewport.width} by ${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openDiagrams(page, { viewport, sidebar: false });
    await homeBlank(page);
    const hint = page.locator('#studioEmptyHint');
    const title = hint.locator('.studio-empty-hint-title');
    const starters = hint.locator('.studio-empty-start:visible');
    await expect(hint).toBeVisible();
    await expect.poll(() => starters.count()).toBe(viewport.height < 740 ? 2 : 4);
    const [dock, pages, copy, buttons] = await Promise.all([
      page.locator('#studioDock').boundingBox(), page.locator('#studioPages').boundingBox(),
      title.boundingBox(), starters.evaluateAll((nodes) => nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
      })),
    ]);
    expect(copy.y).toBeGreaterThanOrEqual(dock.y + dock.height + 8);
    for (const button of buttons) {
      expect(button.top).toBeGreaterThanOrEqual(copy.y + copy.height);
      expect(button.bottom).toBeLessThanOrEqual(pages.y - 8);
      expect(button.left).toBeGreaterThanOrEqual(0);
      expect(button.right).toBeLessThanOrEqual(viewport.width);
    }
  });
}

test('creating a linked drawing announces it without covering the phone shapes', async ({ page }) => {
  await page.setViewportSize(phone);
  await openBoard(page);
  const id = await quickAdd(page, 'First');
  await openCardDialog(page, id);
  await page.locator('#cardDiagramDraw').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#studioAnnouncer')).toHaveText(`Created First and linked it to ${id}.`);
  await expect(page.locator('#studioAnnouncer')).toHaveAttribute('aria-live', 'polite');
  await expect(page.locator('#toastRegion .toast').filter({ hasText: `Created First and linked it to ${id}.` })).toHaveCount(0);
});

for (const mode of ['VS Code', 'site']) {
  test(`a drawn ticket returns to Diagrams from the Board in ${mode}`, async ({ page }) => {
    const errors = watchErrors(page);
    if (mode === 'VS Code') await openBoard(page);
    else {
      await page.goto('/?standalone');
      await page.locator('#startNewBoardButton').click();
      await quickAdd(page, 'Original ticket');
    }
    await openCardDialog(page, 'AO-001');
    const drawer = page.locator('#cardDialog');
    await drawer.locator('#cardDiagramDraw').click();
    await expect(page.locator('#studioCanvas')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.LedgerBoardStudio.store.getState().document.tickets)).toEqual(['AO-001']);
    await drawRectangle(page, [0, 0], [100, 60], 'A shape');
    await page.locator('#studioTopbar').getByRole('button', { name: 'AO-001, back to ticket', exact: true }).click();
    await expect(page.locator('#boardView')).toBeVisible();
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: 'Close' }).click();
    await (mode === 'VS Code' ? page.locator('#diagramsTab') : page.locator('#startDiagramsLink')).click();
    await expect(page.locator('#studioCanvas')).toBeVisible();
    await expect(page.locator('#studioTopbar').getByRole('button', { name: 'Diagrams, back to all', exact: true })).toBeVisible();
    if (mode === 'site') {
      await page.locator('#startDiagramsLink').click();
      await expect(page.locator('#studioHome')).toBeVisible();
      await expect(page.locator('#studioCanvas')).toBeHidden();
    } else {
      await page.locator('#studioTopbar').getByRole('button', { name: 'Diagrams, back to all', exact: true }).click();
      await expect(page.locator('#studioHome')).toBeVisible();
    }
    expect(errors).toEqual([]);
  });

  test(`the Board tab leaves a ticket drawing behind without keeping its return context in ${mode}`, async ({ page }) => {
    if (mode === 'VS Code') await openBoard(page);
    else {
      await page.goto('/?standalone');
      await page.locator('#startNewBoardButton').click();
      await quickAdd(page, 'Original ticket');
    }
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardDiagramDraw').click();
    await expect(page.locator('#studioCanvas')).toBeVisible();
    await drawRectangle(page, [0, 0], [100, 60], 'A shape');
    await (mode === 'VS Code' ? page.locator('#boardTab') : page.locator('#startBoardLink')).click();
    await expect(page.locator('#boardView')).toBeVisible();
    await expect(page.locator('#cardDialog')).toBeHidden();
    await expect(page.locator('[data-card-id="AO-001"]')).toBeFocused();
    await (mode === 'VS Code' ? page.locator('#diagramsTab') : page.locator('#startDiagramsLink')).click();
    await expect(page.locator('#studioCanvas')).toBeVisible();
    await expect(page.locator('#studioTopbar').getByRole('button', { name: 'Diagrams, back to all', exact: true })).toBeVisible();
  });
}

test('the active Diagrams tab saves an open drawing and shows every diagram', async ({ page }) => {
  const errors = watchErrors(page);
  await openBoard(page);
  await page.evaluate((seed) => window.ledgerboardHarness.seedDiagramTree(seed), [
    linked('Launch'),
    { path: 'Other.ledgerdraw', source: diagramSource('other', 'Other') },
  ]);
  await page.locator('[data-card-id="AO-001"]').press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Linked diagrams', exact: true }).click();
  await expect(page.locator('#studioHome').getByRole('button', { name: /^Other(?: |$)/ })).toHaveCount(0);
  await page.locator('#studioHome').getByRole('button', { name: /^Launch(?: |$)/ }).click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await page.evaluate(() => window.ledgerboardHarness.holdDiagramSaves());
  await drawRectangle(page, [0, 0], [100, 60], 'A pending edit');
  await page.locator('#diagramsTab').click();
  await page.evaluate(() => window.ledgerboardHarness.releaseDiagramSaves());
  await expect(page.locator('#studioHome')).toBeVisible();
  await expect(page.locator('#studioCanvas')).toBeHidden();
  await expect(page.locator('#studioHome').getByRole('button', { name: /^Launch(?: |$)/ })).toBeVisible();
  await expect(page.locator('#studioHome').getByRole('button', { name: /^Other(?: |$)/ })).toBeVisible();
  await expect.poll(async () => Object.values(parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).pages.p1.objects)
    .some((object) => object.text === 'A pending edit')).toBe(true);
  expect(errors).toEqual([]);
});

for (const viewport of [phone, { width: 360, height: 640 }]) {
  test(`phone shape tabs show a first row and swipe further at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openBoard(page);
    await page.evaluate((file) => window.ledgerboardHarness.seedDiagramTree([file]), linked());
    await page.locator('[data-linked-ticket="AO-001"]').click();
    const sidebar = page.locator('#studioSidebar');
    const body = page.locator('#studioLibraryPanel .studio-lib-body');
    const tabs = page.locator('#studioLibraryPanel .studio-lib-tabs');
    const search = page.locator('#studioLibrarySearch');
    const packs = page.getByTestId('studio-packs-open');
    await expect(sidebar).toBeVisible();
    await expect.poll(async () => (await sidebar.boundingBox()).height).toBeCloseTo(172, 0);
    const stage = await page.locator('#studioCanvasHost').boundingBox();
    expect(stage.height).toBeGreaterThanOrEqual(viewport.height === 844 ? 450 : 245);
    await expect(packs).toBeVisible();
    const searchBox = await search.boundingBox();
    const packsBox = await packs.boundingBox();
    const tabsBox = await tabs.boundingBox();
    expect.soft(packsBox.y).toBeCloseTo(searchBox.y, 0);
    expect.soft(packsBox.y + packsBox.height).toBeLessThanOrEqual(tabsBox.y);
    const row = () => body.locator('.studio-lib-item:visible').evaluateAll((items) => {
      const body = items[0]?.closest('.studio-lib-body').getBoundingClientRect();
      if (!body) return [];
      return items.slice(0, 8).map((item) => {
        const box = item.getBoundingClientRect();
        const name = item.querySelector('.studio-lib-name');
        const label = name.getBoundingClientRect();
        return {
          name: name.textContent.trim(), left: box.left, right: box.right, top: box.top, bottom: box.bottom,
          labelBottom: label.bottom, bodyLeft: body.left, bodyRight: body.right, bodyTop: body.top, bodyBottom: body.bottom,
        };
      });
    });
    for (const [provider, name] of [['shapes', 'Shapes'], ['azure', 'Azure'], ['aws', 'AWS'], ['google', 'Google Cloud']]) {
      await tabs.getByRole('tab', { name, exact: true }).click();
      await expect.poll(async () => (await row()).filter((item) => item.name && item.left >= item.bodyLeft - 1
        && item.right <= item.bodyRight + 1 && item.top >= item.bodyTop - 1 && item.labelBottom <= item.bodyBottom + 1).length)
        .toBeGreaterThanOrEqual(4);
      const rows = await row();
      expect(rows[0].name).toBeTruthy();
      expect(rows[0].top).toBeGreaterThanOrEqual(tabsBox.y + tabsBox.height - 1);
      const scroll = await body.evaluate((element) => ({ width: element.scrollWidth, client: element.clientWidth,
        height: element.scrollHeight, clientHeight: element.clientHeight }));
      await expect.poll(() => body.evaluate((element) => element.scrollLeft)).toBe(0);
      expect(scroll.width).toBeGreaterThan(scroll.client);
      expect(scroll.height).toBeLessThanOrEqual(scroll.clientHeight + 1);
      await expect(body.locator('.studio-lib-heading:visible, .studio-lib-quick-heading:visible')).toHaveCount(0);
      await expect(body.locator('[data-section="recent"]')).toBeHidden();
      if (provider === 'shapes') {
        await body.hover();
        await page.mouse.wheel(300, 0);
        await expect.poll(() => body.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
      }
    }
  });
}

test('the ticket focus ring is inside the card rather than clipped by its column', async ({ page }) => {
  await openBoard(page);
  const card = page.locator('[data-card-id="AO-001"]');
  await page.keyboard.press('Tab');
  await card.focus();
  await expect(card).toBeFocused();
  await expect(card).toHaveCSS('outline-style', 'solid');
  await expect(card).toHaveCSS('outline-width', '3px');
  await expect(card).toHaveCSS('outline-offset', '-3px');
});

test('Undo stays separate from wrapped link messages on a phone', async ({ page }) => {
  await page.setViewportSize(phone);
  await openBoard(page);
  await page.evaluate((file) => window.ledgerboardHarness.seedDiagramTree([file]), linked(pictureTitle));
  await page.locator('[data-card-id="AO-001"] h3').click();
  await expect(page.locator('#cardDialog')).toBeVisible();
  await page.locator('#cardDiagramLinks').getByRole('button', { name: 'Remove the link', exact: true }).click();
  const toast = page.locator('#toastRegion .toast').filter({ hasText: 'Removed the link between' });
  const copy = toast.locator(':scope > span');
  const undo = toast.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeVisible();
  const [text, button] = await Promise.all([copy.boundingBox(), undo.boundingBox()]);
  expect(text.height).toBeGreaterThan(20);
  expect(button.x - (text.x + text.width)).toBeGreaterThanOrEqual(10);
  await undo.click();
  await expect.poll(async () => parseDiagram(await hostSource(page, `${pictureTitle}.ledgerdraw`)).tickets).toEqual(['AO-001']);
});

test('quick additions announce each ticket without stacking visible messages on a phone', async ({ page }) => {
  await page.setViewportSize(phone);
  await openBoard(page);
  await page.evaluate(() => {
    window.__addedToasts = [];
    const region = document.getElementById('toastRegion');
    new window.MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.matches?.('.toast') && /AO-\d+ added\./.test(node.textContent)) window.__addedToasts.push(node.textContent);
        }
      }
    }).observe(region, { childList: true });
  });
  const announced = [];
  for (const title of ['One quick ticket', 'Another quick ticket', 'A third quick ticket']) {
    const id = await quickAdd(page, title);
    announced.push(`${id} added.`);
    await expect(page.locator('#toastRegion .toast').filter({ hasText: /AO-\d+ added\./ })).toHaveCount(0);
    expect(await page.evaluate(() => window.__addedToasts)).toEqual([]);
    await expect(page.locator('#boardAnnouncer')).toHaveText(announced.at(-1));
    await expect(page.locator(`[data-card-id="${id}"] h3`)).toHaveText(title);
  }
  await expect(page.locator('#boardAnnouncer')).toHaveAttribute('aria-live', 'polite');
});

test('the gallery hides a lone All and resets a removed kind to all diagrams', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: [{ path: 'Flow.ledgerdraw', source: diagramSource('flow', 'Flow') }] });
  const filters = page.locator('#studioHome .studio-home__filters');
  await expect(filters).toBeHidden();
  const azure = { ...emptyDiagram(), id: 'azure', title: 'Azure', pages: {
    p1: { name: 'Page 1', objects: { resource: { kind: 'shape', shape: 'cloud-boundaries.azure-resource-group', box: [0, 0, 100, 100] } }, order: ['resource'] },
  }, pageOrder: ['p1'] };
  await page.evaluate((source) => window.ledgerboardHarness.seedDiagramTree([{ path: 'Azure.ledgerdraw', source }]), writeDiagram(azure));
  await expect(filters).toBeVisible();
  await expect(filters.getByRole('button', { name: 'All', exact: true })).toBeVisible();
  await filters.getByRole('button', { name: 'Azure', exact: true }).click();
  await expect(page.locator('#studioHome [data-testid="home-card"][data-path="Azure.ledgerdraw"]').getByTestId('home-card-open')).toBeVisible();
  await expect(page.locator('#studioHome').getByRole('button', { name: /^Flow(?: |$)/ })).toHaveCount(0);
  await page.evaluate(() => window.ledgerboardHarness.removeDiagramTreeExternally('Azure.ledgerdraw'));
  await expect(filters).toBeHidden();
  await expect(page.locator('#studioHome').getByRole('button', { name: /^Flow(?: |$)/ })).toBeVisible();
  expect(errors).toEqual([]);
});

for (const width of [360, 390]) {
  test(`the phone diagram name does not touch its linked ticket at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await boardWithPicture(page);
    await page.locator('[data-linked-ticket="AO-001"]').click();
    const title = page.getByTestId('topbar-title');
    await title.click();
    const input = page.getByRole('textbox', { name: 'Diagram name', exact: true });
    await input.fill('A very long linked drawing name that must stay beside its ticket');
    const [field, ticket] = await Promise.all([input.boundingBox(), page.locator('#studioTopbar .studio-topbar__ticket').first().boundingBox()]);
    expect(field.x + field.width + 6).toBeLessThanOrEqual(ticket.x);
  });
}

for (const theme of ['light', 'dark']) {
  test(`captures a linked phone column and the board and Studio at 390 and 1280 in ${theme}`, async ({ page }, testInfo) => {
    await setHarnessTheme(page, theme);
    await page.setViewportSize(phone);
    await boardWithPicture(page);
    await expect(page.locator('#toastRegion .toast')).toHaveCount(0);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.locator('[data-linked-ticket="AO-001"]')).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`board-${width}-${theme}.png`), animations: 'disabled' });
      if (width === 390) {
        await page.locator('.kanban-column[data-column="inbox"]').screenshot({
          path: testInfo.outputPath(`linked-column-${theme}.png`), animations: 'disabled',
        });
      }
      await page.locator('[data-linked-ticket="AO-001"]').click();
      await expect(page.locator('#studioCanvas')).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`studio-${width}-${theme}.png`), animations: 'disabled' });
      if (width === 390) {
        await page.locator('#studioSidebar').screenshot({
          path: testInfo.outputPath(`phone-shapes-${theme}.png`), animations: 'disabled',
        });
      }
      await page.locator('#studioTopbar').getByRole('button', { name: 'AO-001, back to ticket', exact: true }).click();
      await expect(page.locator('#boardView')).toBeVisible();
    }
    await page.setViewportSize({ width: 390, height: 664 });
    await page.locator('#diagramsTab').click();
    await expect(page.locator('#studioCanvas')).toBeVisible();
    await page.locator('#diagramsTab').click();
    await expect(page.locator('#studioHome')).toBeVisible();
    await homeBlank(page);
    await expect(page.locator('#studioEmptyHint .studio-empty-start:visible')).toHaveCount(2);
    await page.mouse.move(0, 0);
    await expect(page.locator('#studioTool-line .studio-dock-tip')).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath(`empty-390-${theme}.png`), animations: 'disabled' });
    await page.setViewportSize(phone);
    await folderPeople(page, 6);
    await expect(page.locator('#boardMembers .board-person')).toHaveCount(6);
    await expectToolbarFits(page, phone.width);
    await expect(page.locator('#toastRegion .toast')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`toolbar-390-${theme}.png`), animations: 'disabled' });
  });
}
