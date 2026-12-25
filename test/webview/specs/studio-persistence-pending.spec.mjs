import { expect, test } from '@playwright/test';

import {
  announcements, banner, checkoutSource, clickObject, editor, openFromTree, openSeeded, openStudio, parse, posted,
  recordAnnouncements, refreshTree, saveStatus, seed, showInspector, showOnCanvas, store, studioState, treeItem, treeSource, writeExternally,
} from './studio-persistence-helpers.mjs';

/**
 * Values typed into a field that has not committed them yet (an inspector field keeps focus while
 * typing) are unsaved work: they are committed before every save, switch or close, and a change on
 * disk while one is pending goes through the conflict flow instead of being written over.
 */

const PATH = 'Checkout.ledgerdraw';

/** The refusal for text `over` characters past the limit. */
function overLimit(over) {
  return `Text can be up to 4,096 characters; this is ${over} over. The edit was not applied.`;
}

/** Records every notice the store sends, so a repeated one is counted even when it looks the same. */
function recordNotices(page) {
  return page.evaluate(() => {
    const studio = window.LedgerBoardStudio.store;
    window.__studioNotices = { toast: [], announce: [] };
    studio.on('toast', (notice) => window.__studioNotices.toast.push(`${notice.tone}: ${notice.message}`));
    studio.on('announce', (message) => window.__studioNotices.announce.push(message));
  });
}

function notices(page) {
  return page.evaluate(() => window.__studioNotices);
}

function relabelled(text) {
  return checkoutSource((document) => {
    document.pages.p1.objects.a.text = text;
    return document;
  });
}

function saveChip(page) {
  return page.getByTestId('topbar-save');
}

function inspectorText(page) {
  return page.locator('#studioInspector').getByRole('textbox', { name: 'Text', exact: true });
}

function unloadBlocked(page) {
  return page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
}

function textOn(source, id = 'a') {
  return parse(source).pages.p1.objects[id].text;
}

/** Holds `text` for object `id` in a registered input that has not committed it yet. */
function holdUncommitted(page, id, text) {
  return page.evaluate(({ target, value }) => {
    const studio = window.LedgerBoardStudio.store;
    studio.pending.register({ id: 'spec-field', label: 'Text', flush: () => studio.setText(target, value) }).set(true);
  }, { target: id, value: text });
}

async function chooseInBanner(page, id, label) {
  await banner(page, id).getByRole('button', { name: label, exact: true }).click();
}

test.describe('Studio pending input', () => {
  test.beforeEach(async ({ page }) => {
    await openStudio(page);
  });

  test('typing in the Text field is unsaved work until Ctrl+S commits and saves it as one step', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await clickObject(page, 'a');
    await showInspector(page);
    await inspectorText(page).fill('Unfinished edit');
    await expect(inspectorText(page)).toBeFocused();
    await expect(saveChip(page)).toHaveText('Unsaved changes');
    expect(await saveStatus(page)).toBe('dirty');
    expect(await editor(page, 'hasUnsavedWork')).toBe(true);
    expect(await editor(page, 'updateSafety')).toMatchObject({ status: 'editing' });
    await page.waitForTimeout(400);
    expect(await posted(page, 'diagramSave')).toHaveLength(0);

    await page.keyboard.press('Control+s');
    await expect.poll(async () => textOn(await treeSource(page, PATH))).toBe('Unfinished edit');
    await expect(saveChip(page)).toHaveText('Saved');
    expect(await editor(page, 'hasUnsavedWork')).toBe(false);
    expect(await unloadBlocked(page)).toBe(false);
    expect(await posted(page, 'diagramSave')).toHaveLength(1);
    expect(await store(page, 'undo')).toMatchObject({ ok: true });
    expect((await studioState(page)).objects.a.text).toBe('Checkout');
    expect(await store(page, 'redo')).toMatchObject({ ok: true });

    // Leaving the page with the field still pending asks first, and commits and saves it meanwhile.
    await inspectorText(page).fill('Typed before leaving');
    await expect(saveChip(page)).toHaveText('Unsaved changes');
    expect(await unloadBlocked(page)).toBe(true);
    await expect.poll(async () => textOn(await treeSource(page, PATH))).toBe('Typed before leaving');
    await expect(saveChip(page)).toHaveText('Saved');
  });

  test('a change on disk while the Text field is pending keeps both versions instead of overwriting either', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await clickObject(page, 'a');
    await showInspector(page);
    await inspectorText(page).fill('Unfinished edit');
    await expect(saveChip(page)).toHaveText('Unsaved changes');

    const external = relabelled('External');
    await writeExternally(page, PATH, external);
    await expect(banner(page, 'recovery')).toContainText(`${PATH} changed outside LedgerBoard. Your draft was kept.`);
    await expect(saveChip(page)).toHaveText('Needs attention');
    expect((await studioState(page)).objects.a.text).toBe('Unfinished edit');

    // Leaving the field (the reported overwrite) writes nothing while the file needs attention.
    await page.mouse.click(1100, 700);
    await page.waitForTimeout(400);
    expect(await treeSource(page, PATH)).toBe(external);
    expect(await posted(page, 'diagramSave')).toHaveLength(0);

    await chooseInBanner(page, 'recovery', 'Compare');
    const compare = page.getByRole('dialog', { name: `Compare ${PATH} with the file on disk` });
    await expect(compare.getByTestId('diagram-compare')).toContainText('"Unfinished edit" → "External"');
    await compare.getByRole('button', { name: 'Close' }).click();

    await chooseInBanner(page, 'recovery', 'Save a copy');
    await expect.poll(() => saveStatus(page)).toBe('saved');
    const [copy] = await posted(page, 'diagramSaveAs');
    expect(textOn(copy.source)).toBe('Unfinished edit');
  });

  test('any registered input: Ctrl+S or leaving the page commits and saves it, and a change on disk while it is pending opens the conflict flow', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await showOnCanvas(page);
    await holdUncommitted(page, 'a', 'Held value');
    await expect(saveChip(page)).toHaveText('Unsaved changes');
    await page.waitForTimeout(400);
    expect(await posted(page, 'diagramSave')).toHaveLength(0);
    await page.keyboard.press('Control+s');
    await expect.poll(async () => textOn(await treeSource(page, PATH))).toBe('Held value');
    await expect(saveChip(page)).toHaveText('Saved');
    expect(await unloadBlocked(page)).toBe(false);

    // Leaving the page asks first and still commits and saves the value while the prompt is open.
    await holdUncommitted(page, 'a', 'Held at unload');
    expect(await unloadBlocked(page)).toBe(true);
    await expect.poll(async () => textOn(await treeSource(page, PATH))).toBe('Held at unload');
    await expect(saveChip(page)).toHaveText('Saved');
    expect(await posted(page, 'diagramSave')).toHaveLength(2);

    await holdUncommitted(page, 'a', 'Second held value');
    const external = relabelled('External');
    await writeExternally(page, PATH, external);
    await expect(banner(page, 'recovery')).toContainText(`${PATH} changed outside LedgerBoard. Your draft was kept.`);
    expect((await studioState(page)).objects.a.text).toBe('Second held value');
    expect(await editor(page, 'hasUnsavedWork')).toBe(true);
    await page.waitForTimeout(400);
    expect(await treeSource(page, PATH)).toBe(external);
    await chooseInBanner(page, 'recovery', 'Save a copy');
    await expect.poll(() => saveStatus(page)).toBe('saved');
    const [copy] = await posted(page, 'diagramSaveAs');
    expect(textOn(copy.source)).toBe('Second held value');
  });

  test('commits a pending value before switching or closing, and keeps one it cannot commit as unsaved work', async ({ page }) => {
    await seed(page, [
      { path: 'Alpha.ledgerdraw', source: checkoutSource((document) => ({ ...document, title: 'Alpha' })) },
      { path: 'Beta.ledgerdraw', source: checkoutSource((document) => ({ ...document, title: 'Beta' })) },
    ]);
    await refreshTree(page);
    await openFromTree(page, 'Alpha.ledgerdraw');
    await holdUncommitted(page, 'a', 'Committed on switch');
    await treeItem(page, 'Beta').click();
    await expect.poll(async () => (await studioState(page)).title).toBe('Beta');
    expect(textOn(await treeSource(page, 'Alpha.ledgerdraw'))).toBe('Committed on switch');
    expect(await editor(page, 'hasUnsavedWork')).toBe(false);

    await showOnCanvas(page);
    await recordAnnouncements(page);
    await holdUncommitted(page, 'a', 'x'.repeat(4097));
    expect(await editor(page, 'flush')).toEqual({ ok: false, reason: 'pending' });
    await expect(page.locator('.toast[data-tone="warning"]').last()).toHaveText(overLimit(1));
    await expect.poll(() => announcements(page)).toContain(overLimit(1));
    expect(await editor(page, 'hasUnsavedWork')).toBe(true);
    await expect(saveChip(page)).toHaveText('Unsaved changes');
    expect(textOn(await treeSource(page, 'Beta.ledgerdraw'))).toBe('Checkout');

    const ask = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
    await page.getByTestId('topbar-home').click();
    await expect(ask).toContainText('Beta has a change that could not be applied (Text).');
    await ask.getByRole('button', { name: 'Keep editing' }).click();
    expect((await studioState(page)).open).toBe(true);
    await page.getByTestId('topbar-home').click();
    await ask.getByRole('button', { name: 'Discard changes' }).click();
    await expect.poll(async () => (await studioState(page)).open).toBe(false);
    expect(await editor(page, 'hasUnsavedWork')).toBe(false);
    expect(textOn(await treeSource(page, 'Beta.ledgerdraw'))).toBe('Checkout');
  });
});

test.describe('Studio text limit', () => {
  test.beforeEach(async ({ page }) => {
    await openStudio(page);
  });

  test('refuses over-long text, names and pasted text with a warning and never writes a shortened copy', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await recordAnnouncements(page);
    const tooLong = 'x'.repeat(4097);
    const longest = 'y'.repeat(4096);

    await clickObject(page, 'a');
    await showInspector(page);
    await inspectorText(page).fill(tooLong);
    await inspectorText(page).blur();
    await expect(page.locator('.toast[data-tone="warning"]').last()).toHaveText(overLimit(1));
    await expect.poll(() => announcements(page)).toContain(overLimit(1));

    const before = await studioState(page);
    for (const [command, ...args] of [
      ['setText', 'a', tooLong],
      ['paste', `${tooLong} pasted`],
      ['setTitle', tooLong],
      ['renamePage', 'p1', `  ${tooLong}  `],
    ]) {
      expect(await store(page, command, ...args), command).toEqual({ ok: false, reason: 'too-long' });
    }
    for (const [action, ...args] of [['add', tooLong], ['rename', 'base', tooLong]]) {
      const outcome = await page.evaluate(({ name, values }) => window.LedgerBoardStudio.store.layer[name](...values), { name: action, values: args });
      expect(outcome, `layer.${action}`).toEqual({ ok: false, reason: 'too-long' });
    }
    const after = await studioState(page);
    expect(after.objects).toEqual(before.objects);
    expect(after.title).toBe(before.title);
    await page.waitForTimeout(400);
    expect(await posted(page, 'diagramSave')).toHaveLength(0);

    // Names at the limit, with spaces around them, are kept whole.
    expect(await store(page, 'renamePage', 'p1', `  ${longest}  `)).toMatchObject({ ok: true });
    await expect.poll(async () => parse(await treeSource(page, PATH)).pages.p1.name).toBe(longest);
    expect(await store(page, 'setText', 'a', longest)).toMatchObject({ ok: true });
    await expect.poll(async () => textOn(await treeSource(page, PATH))).toBe(longest);
  });

  test('Ctrl+S with an over-long Text draft warns once and says how far over it is', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await clickObject(page, 'a');
    await showInspector(page);
    await recordNotices(page);
    await inspectorText(page).fill('x'.repeat(4113));
    await expect(inspectorText(page)).toBeFocused();

    await page.keyboard.press('Control+s');
    const warning = overLimit(17);
    await expect(page.locator('.toast[data-tone="warning"]')).toHaveText([warning]);
    await expect.poll(async () => (await notices(page)).announce).toContain(warning);
    expect((await notices(page)).toast).toEqual([`warning: ${warning}`]);
    expect((await notices(page)).announce.filter((message) => message === warning)).toHaveLength(1);
    await expect(saveChip(page)).toHaveText('Unsaved changes');
    expect(await posted(page, 'diagramSave')).toHaveLength(0);
    expect((await studioState(page)).objects.a.text).toBe('Checkout');
    await expect(inspectorText(page)).toHaveValue('x'.repeat(4113));

    // The draft stays until it is shortened, and then Ctrl+S applies and saves it.
    await inspectorText(page).fill('Short again');
    await page.keyboard.press('Control+s');
    await expect.poll(async () => textOn(await treeSource(page, PATH))).toBe('Short again');
    await expect(saveChip(page)).toHaveText('Saved');
  });

  test('a shape grows to fit longer text in the same undo step, and Fit to text sizes it back down', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    const sentence = 'Customer authorisation and payment method validation required before dispatch';
    await clickObject(page, 'a');
    await showInspector(page);
    await inspectorText(page).fill(sentence);
    await inspectorText(page).blur();
    await expect.poll(async () => (await studioState(page)).objects.a.text).toBe(sentence);
    const grown = (await studioState(page)).objects.a.box;
    expect(grown[3]).toBeGreaterThan(60);
    expect(grown[1] + grown[3] / 2).toBe(30);
    await expect.poll(async () => parse(await treeSource(page, PATH)).pages.p1.objects.a.box).toEqual(grown);

    expect(await store(page, 'undo')).toMatchObject({ ok: true });
    expect((await studioState(page)).objects.a).toMatchObject({ text: 'Checkout', box: [0, 0, 140, 60] });
    expect(await store(page, 'redo')).toMatchObject({ ok: true });
    expect((await studioState(page)).objects.a.box).toEqual(grown);

    expect(await store(page, 'setText', 'a', 'Pay')).toMatchObject({ ok: true });
    expect((await studioState(page)).objects.a.box).toEqual(grown);
    expect(await store(page, 'fitText', ['a'])).toMatchObject({ ok: true });
    expect((await studioState(page)).objects.a.box).toEqual([0, 0, 140, 60]);
    await expect.poll(async () => parse(await treeSource(page, PATH)).pages.p1.objects.a.box).toEqual([0, 0, 140, 60]);
  });

  test('inserting a shape near a point puts it at that point when free, else in free space beside it', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    const insertNear = async (near) => {
      const before = await studioState(page);
      expect(await store(page, 'insertShape', 'rect', { near })).toMatchObject({ ok: true });
      const after = await studioState(page);
      const [added] = Object.keys(after.objects).filter((id) => !before.objects[id]);
      return { box: after.objects[added].box, objects: after.objects };
    };
    const centre = (box) => [box[0] + box[2] / 2, box[1] + box[3] / 2];

    const far = await insertNear([1000, 1000]);
    expect(Math.hypot(...centre(far.box).map((value) => value - 1000)), `${far.box}`).toBeLessThan(40);

    const { box, objects } = await insertNear([70, 30]);
    const overlaps = (other) => box[0] < other[0] + other[2] && other[0] < box[0] + box[2] && box[1] < other[1] + other[3] && other[1] < box[1] + box[3];
    expect(overlaps(objects.a.box), `${box}`).toBe(false);
    expect(overlaps(objects.b.box), `${box}`).toBe(false);
  });
});
