import { expect, test } from '@playwright/test';

import { blankFromDialog } from './studio-chrome-fixture.mjs';
import {
  checkoutSource, clickObject, drawRectangle, editor, nudgeDown, objectPoint, openFromTree, openSeeded, openStudio, parse, posted,
  refreshTree, saveStatus, seed, selection, showDiagrams, showFolders, showInspector, showOnCanvas, studioState, treeItem, treePaths, treeSource, typeText,
} from './studio-persistence-helpers.mjs';

/**
 * One person's session from a new drawing to a reload, driven only through the visible controls. Every
 * committed edit must be written about 300 ms after the last change, the save chip must follow each
 * write, and nothing may be written while a drag is still in progress.
 */

function saveChip(page) {
  return page.getByTestId('topbar-save');
}

/** Records commits (history changes), save states and every value the save chip shows, with times. */
function track(page) {
  return page.evaluate(() => {
    const store = window.LedgerBoardStudio.store;
    const chip = document.querySelector('[data-testid="topbar-save"]');
    const journey = { commits: [], saves: [], chip: [chip.dataset.status] };
    window.__journey = journey;
    store.subscribe(() => journey.commits.push(performance.now()), ['history']);
    store.subscribe((state) => journey.saves.push({ status: state.save.status, at: performance.now() }), ['save']);
    journey.observer = new window.MutationObserver((records) => {
      for (const record of records) journey.chip.push(record.target.dataset.status);
    });
    journey.observer.observe(chip, { attributes: true, attributeFilter: ['data-status'] });
  });
}

function mark(page) {
  return page.evaluate(() => {
    const { commits, saves, chip, observer } = window.__journey;
    for (const record of observer.takeRecords()) chip.push(record.target.dataset.status);
    return {
      commits: commits.length,
      saves: saves.length,
      chip: chip.length,
      posts: window.ledgerboardHarness.posted.filter((message) => message.type === 'diagramSave').length,
    };
  });
}

function collapse(values) {
  return values.filter((value, index) => index === 0 || value !== values[index - 1]);
}

/** Everything recorded since `from`, once the last write has finished. */
async function since(page, from) {
  await expect.poll(() => page.evaluate((start) => window.__journey.saves.slice(start).at(-1)?.status, from.saves)).toBe('saved');
  await expect(saveChip(page)).toHaveText('Saved');
  return page.evaluate((start) => {
    const { commits, saves, chip, observer } = window.__journey;
    for (const record of observer.takeRecords()) chip.push(record.target.dataset.status);
    return {
      commits: commits.slice(start.commits),
      allCommits: commits.slice(),
      saves: saves.slice(start.saves),
      // The chip may repaint with an unchanged value, so keep the value it showed at the mark.
      chip: chip.slice(start.chip - 1),
      posts: window.ledgerboardHarness.posted.filter((message) => message.type === 'diagramSave').length - start.posts,
    };
  }, from);
}

/** Asserts the autosave contract for the edits made since `from`. */
async function expectAutosaved(page, from) {
  const recorded = await since(page, from);
  const statuses = recorded.saves.map((entry) => entry.status);
  expect(collapse(statuses).join(' ')).toMatch(/^(dirty saving saved ?)+$/);
  // The chip shows each state the controller reports, in the same order.
  expect(collapse(recorded.chip).slice(1)).toEqual(collapse(statuses));
  const writes = recorded.saves.filter((entry) => entry.status === 'saving');
  expect(recorded.posts).toBe(writes.length);
  expect(recorded.commits.length).toBeGreaterThan(0);
  for (const write of writes) {
    const lastCommit = recorded.allCommits.filter((at) => at < write.at).at(-1);
    const waited = write.at - lastCommit;
    expect(waited).toBeGreaterThanOrEqual(250);
    expect(waited).toBeLessThan(1000);
  }
  return recorded;
}

function boxOf(page, id) {
  return page.evaluate((target) => window.LedgerBoardStudio.store.getState().page.objects[target].box, id);
}

function savedObject(page, path, id) {
  return treeSource(page, path).then((source) => {
    const document = parse(source);
    return document.pages[document.pageOrder[0]].objects[id];
  });
}

test('a full editing session autosaves every committed edit and survives switching, closing and a reload', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await openStudio(page);
  await seed(page, [{ path: 'Beta.ledgerdraw', source: checkoutSource((document) => ({ ...document, title: 'Beta' })) }]);
  await refreshTree(page);

  // Create a diagram from the sidebar and keep the suggested name for now.
  await page.locator('#studioTreePanel [data-testid="tree-new-diagram"]').click();
  await blankFromDialog(page);
  const titleInput = page.getByTestId('topbar-title-input');
  await expect(titleInput).toBeFocused();
  await titleInput.press('Escape');
  const path = 'Untitled diagram.ledgerdraw';
  await expect.poll(async () => (await studioState(page)).file?.path).toBe(path);
  await expect(saveChip(page)).toHaveText('Saved');
  await showOnCanvas(page);
  await track(page);

  // Draw a rectangle and label it.
  let from = await mark(page);
  const shape = await drawRectangle(page, [0, 0], [160, 80], 'Start');
  await expectAutosaved(page, from);
  const drawn = await boxOf(page, shape);
  expect(await savedObject(page, path, shape)).toMatchObject({ box: drawn, text: 'Start' });

  // Drag it: nothing is written while the button is held, then exactly one write after release.
  from = await mark(page);
  const centre = await objectPoint(page, shape);
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + 100, centre.y + 40, { steps: 12 });
  await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-gesture', /.+/);
  await page.mouse.move(centre.x + 100, centre.y + 41, { steps: 2 });
  await page.waitForTimeout(700);
  const holding = await mark(page);
  expect(holding.posts).toBe(from.posts);
  expect(holding.saves).toBe(from.saves);
  expect(holding.commits).toBe(from.commits);
  await expect(saveChip(page)).toHaveText('Saved');
  await page.mouse.move(centre.x + 100, centre.y + 40);
  await page.mouse.up();
  const dragged = await expectAutosaved(page, from);
  expect(dragged.posts).toBe(1);
  expect(dragged.commits).toHaveLength(1);
  const movedBox = await boxOf(page, shape);
  expect(movedBox).toEqual([drawn[0] + 100, drawn[1] + 40, drawn[2], drawn[3]]);
  expect((await savedObject(page, path, shape)).box).toEqual(movedBox);
  await page.waitForTimeout(400);
  expect((await mark(page)).posts).toBe(from.posts + 1);

  // Edit the label, then undo it from the top bar.
  from = await mark(page);
  await typeText(page, shape, 'Start here');
  await expectAutosaved(page, from);
  expect((await savedObject(page, path, shape)).text).toBe('Start here');

  from = await mark(page);
  await page.getByTestId('topbar-undo').click();
  await expectAutosaved(page, from);
  expect((await studioState(page)).objects[shape].text).toBe('Start');
  expect((await savedObject(page, path, shape)).text).toBe('Start');

  // Change its fill in the inspector.
  await clickObject(page, shape);
  await showInspector(page);
  await page.locator('.studio-insp-tab[data-tab="format"]').click();
  from = await mark(page);
  await page.locator('[data-control="fill:light-blue"]').click();
  await expectAutosaved(page, from);
  expect((await savedObject(page, path, shape)).style).toMatchObject({ fill: '#a5d8ff' });

  // Rename it from the top bar; the file and its stored title follow.
  await page.getByTestId('topbar-title').click();
  await titleInput.fill('Journey');
  await titleInput.press('Enter');
  const renamed = 'Journey.ledgerdraw';
  await expect.poll(async () => (await studioState(page)).file?.path).toBe(renamed);
  await expect(saveChip(page)).toHaveText('Saved');
  expect(await treePaths(page)).not.toContain(path);
  const afterRename = parse(await treeSource(page, renamed));
  expect(afterRename.title).toBe('Journey');
  expect(afterRename.pages[afterRename.pageOrder[0]].objects[shape]).toMatchObject({ box: movedBox, text: 'Start', style: { fill: '#a5d8ff' } });

  // Nudge, then switch at once: the pending edit is written before Beta opens.
  await nudgeDown(page, shape, 10);
  await showFolders(page);
  await treeItem(page, 'Beta').click();
  await expect(page.getByTestId('topbar-title')).toHaveText('Beta');
  const journeyBox = [movedBox[0], movedBox[1] + 10, movedBox[2], movedBox[3]];
  expect((await savedObject(page, renamed, shape)).box).toEqual(journeyBox);
  await expect(saveChip(page)).toHaveText('Saved');

  // Edit Beta and close to Home straight away.
  await showOnCanvas(page);
  await nudgeDown(page, 'b', 10);
  await page.getByTestId('topbar-home').click();
  await expect(page.locator('#studioHome')).toBeVisible();
  expect((await savedObject(page, 'Beta.ledgerdraw', 'b')).box).toEqual([260, 10, 140, 60]);
  expect(await editor(page, 'hasUnsavedWork')).toBe(false);

  // Nothing holds the reload, and the files on disk hold every edit.
  expect(await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(false);
  const disk = await page.evaluate(() => window.ledgerboardHarness.diagramTree()
    .filter((entry) => entry.type === 'file').map(({ path: file, source }) => ({ path: file, source })));
  await page.reload();
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await showDiagrams(page);
  // The fake host keeps files in page memory, so the reloaded page gets the same files back.
  await seed(page, disk);
  await refreshTree(page);
  await openFromTree(page, renamed);
  const reopened = await studioState(page);
  expect(reopened.title).toBe('Journey');
  expect(reopened.objects[shape]).toMatchObject({ box: journeyBox, text: 'Start', style: { fill: '#a5d8ff' } });
  expect(await saveStatus(page)).toBe('saved');
  await openFromTree(page, 'Beta.ledgerdraw');
  expect((await studioState(page)).objects.b.box).toEqual([260, 10, 140, 60]);
  await expect(saveChip(page)).toHaveText('Saved');
  expect(await posted(page, 'diagramSave')).toEqual([]);
  expect(errors).toEqual([]);
});

test('group, duplicate, paste and undo keep whole groups selected and write once per command', async ({ page }) => {
  await openStudio(page);
  await openSeeded(page, 'Checkout.ledgerdraw', checkoutSource());
  await track(page);
  const groupOf = (state, id) => state.objects[id]?.kind === 'group' ? state.objects[id] : null;
  const expectWholeGroup = async () => {
    const state = await studioState(page);
    expect(state.selection).toHaveLength(1);
    const group = groupOf(state, state.selection[0]);
    expect(group).not.toBeNull();
    const members = new Set(Object.values(state.objects).filter((object) => object.kind === 'group').flatMap((object) => object.members));
    expect(members.has(state.selection[0])).toBe(false);
    return { id: state.selection[0], group };
  };
  const command = async (keys) => {
    const from = await mark(page);
    await page.keyboard.press(keys);
    const recorded = await expectAutosaved(page, from);
    expect(recorded.commits).toHaveLength(1);
    expect(recorded.posts).toBe(1);
  };

  await clickObject(page, 'a');
  await page.keyboard.press('Control+a');
  await expect.poll(async () => [...await selection(page)].sort()).toEqual(['a', 'b', 'e']);
  const everything = await selection(page);

  await command('Control+g');
  const grouped = await expectWholeGroup();
  expect([...grouped.group.members].sort()).toEqual(['a', 'b', 'e']);

  await command('Control+d');
  const duplicated = await expectWholeGroup();
  expect(duplicated.id).not.toBe(grouped.id);

  await page.keyboard.press('Control+c');
  await command('Control+v');
  const pasted = await expectWholeGroup();
  expect([grouped.id, duplicated.id]).not.toContain(pasted.id);

  await command('Control+z');
  expect(await selection(page)).toEqual([duplicated.id]);
  await command('Control+z');
  expect(await selection(page)).toEqual([grouped.id]);
  await command('Control+z');
  expect(await selection(page)).toEqual(everything);
  expect(parse(await treeSource(page, 'Checkout.ledgerdraw'))).toEqual(parse(checkoutSource()));
});
