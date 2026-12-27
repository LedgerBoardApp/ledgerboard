import { expect, test } from '@playwright/test';

import { dragCardTo, openBoard, quickAdd, boardAction, returnFromSample } from './helpers.mjs';
import { diagramSource } from './studio-chrome-fixture.mjs';
import { drawRectangle, openFromTree } from './studio-persistence-helpers.mjs';

const board = (page) => page.locator('#boardView');
const linked = (page) => page.locator('[data-sample-link="AO-007"]');
const studio = (page) => page.locator('#diagramsView');

async function openSample(page) {
  await page.goto('/?standalone#example');
  await expect(board(page)).toBeVisible();
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
}

async function memoryOnly(page) {
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined }));
}

async function realDraft(page) {
  await memoryOnly(page);
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await quickAdd(page, 'Real draft ticket');
  await expect(page.locator('#saveStateLabel')).toHaveText('Gone when this tab closes');
}

async function beforeUnload(page) {
  return page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
}

async function readyPage(page) {
  await expect.poll(() => page.evaluate(() => Boolean(window.LedgerBoardStudio?.store.getState().page))).toBe(true);
}

test('the Website launch sample uses the exact board and real local editing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSample(page);
  const columns = page.locator('.kanban-column');
  await expect(columns).toHaveCount(5);
  await expect(columns.locator('.column-title-text')).toHaveText(['Inbox', 'Next', 'Doing', 'Review / Blocked', 'Done']);
  await expect(columns.locator('.column-count')).toHaveText(['2', '3', '2', '2', '3']);
  await expect(page.locator('.kanban-card')).toHaveCount(12);
  await expect(columns.nth(0).locator('.card-id')).toHaveText(['AO-012', 'AO-011']);
  await expect(columns.nth(1).locator('.card-id')).toHaveText(['AO-009', 'AO-008', 'AO-010']);
  await expect(columns.nth(2).locator('.card-id')).toHaveText(['AO-007', 'AO-006']);
  await expect(columns.nth(3).locator('.card-id')).toHaveText(['AO-004', 'AO-005']);
  await expect(columns.nth(4).locator('.card-id')).toHaveText(['AO-003', 'AO-002', 'AO-001']);
  await expect(columns.nth(4).locator('.kanban-card.is-complete')).toHaveCount(3);
  await expect(page.locator('.kanban-card[data-card-id="AO-007"]')).toContainText('Map launch flow');
  await expect(page.locator('.kanban-card[data-card-id="AO-007"]')).toContainText('Sam');
  await expect(page.locator('.kanban-card[data-card-id="AO-012"]')).toContainText('Collect beta feedback');
  await expect(page.locator('.kanban-card[data-card-id="AO-012"]')).toContainText('No one yet');
  await expect(page.locator('.kanban-card[data-card-id="AO-008"] .card-entity')).toHaveText('Engineering');
  await expect(page.locator('.kanban-card[data-card-id="AO-004"] .card-assignee')).toContainText('Alex');
  await expect(page.locator('.kanban-card[data-card-id="AO-006"]')).toContainText('Show a confirmation after each successful submission.');
  await expect(linked(page)).toHaveAccessibleName('Launch flow');
  await expect(linked(page)).toHaveAttribute('href', /#flow$/);
  await expect(linked(page).locator('svg[viewBox]')).toBeVisible();
  await expect(linked(page).locator('svg use[href="#board-arrow"]')).toHaveCount(1);
  await expect(page.locator('#sampleReturn')).toHaveText('Return to Home');
  await expect(page.locator('#sampleReturn')).toBeHidden();
  await expect(page.locator('#statusMessage')).toContainText('Changes stay in this tab until you reload.');
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('#sampleMeta')).toHaveText('Sample board');
  await page.locator('#boardActionsToggle').click();
  await expect(page.locator('#sampleFilesButton')).toBeVisible();
  await expect(page.locator('#newBoardButton')).toBeVisible();
  await expect(page.locator('#openAnotherBoardButton')).toBeVisible();
  await page.keyboard.press('Escape');
  const lane = await columns.first().boundingBox();
  expect(lane.y).toBeGreaterThan(110);
  expect(lane.y).toBeLessThan(125);
  await expect(page.locator('#studioCanvasHost')).not.toHaveClass(/studio-canvas-ready/);
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagramEditor)).toBe('undefined');
  const requests = await page.evaluate(() => performance.getEntriesByType('resource').map(({ name }) => name));
  expect(requests.filter((url) => !url.startsWith('data:') && new URL(url).origin !== new URL(page.url()).origin)).toEqual([]);

  await page.locator('[data-card-id="AO-007"] h3').click();
  await page.locator('#cardTitle').fill('Launch flow edited');
  await page.locator('#cardPanelClose').click();
  await expect(page.locator('[data-card-id="AO-007"]')).toContainText('Launch flow edited');
  await expect(page.locator('#saveStateLabel')).toHaveText('Interactive preview');
  await boardAction(page, '#sampleFilesButton');
  await expect(page.getByRole('dialog', { name: 'Sample Markdown files' })).toBeVisible();
  await expect(page.locator('#sampleBoardSource')).toContainText('Launch flow edited');
  await expect(page.locator('#sampleConfigSource')).toContainText('Website launch');
  await page.keyboard.press('Escape');
  await expect(page.locator('#boardActionsToggle')).toBeFocused();
  await quickAdd(page, 'A sample ticket');
  await expect(page.locator('[data-card-id="AO-013"]')).toContainText('A sample ticket');
  await dragCardTo(page, 'AO-007', 'next');
  await expect(page.locator('.card-list[data-column="next"] [data-card-id="AO-007"]')).toBeVisible();
  await expect(linked(page)).toBeVisible();
  await returnFromSample(page);
  await expect(page.locator('#startHome')).toBeVisible();
  await page.locator('#startTogetherLink').click();
  await expect(page.locator('[data-card-id="AO-007"]')).toContainText('Launch flow edited');
});

test('the linked preview keeps the approved lilac and geometry at narrow widths in both themes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSample(page);
  const preview = linked(page).locator('svg[viewBox]');
  const card = page.locator('[data-card-id="AO-007"]');
  await expect(page.locator('#boardCloudButton')).toBeHidden();
  await page.locator('#mobileColumnTabs [data-column="doing"]').click();
  const bounds = await card.boundingBox();
  expect(bounds.x).toBeGreaterThan(15);
  expect(bounds.x).toBeLessThan(30);
  expect(bounds.y).toBe(168);
  expect(bounds.height).toBeGreaterThan(230);
  const layout = await card.evaluate((node) => {
    const rect = (element) => element.getBoundingClientRect();
    const space = rect(node.querySelector('.card-linked-space'));
    const picture = rect(node.parentElement.querySelector('.card-linked-preview'));
    const footer = rect(node.querySelector('.card-footer'));
    const style = getComputedStyle(node);
    return {
      space: space.height, picture: picture.height, gap: footer.top - picture.bottom,
      bottom: footer.bottom - rect(node).top + (Number.parseFloat(style.paddingBottom) || 0) + (Number.parseFloat(style.borderBottomWidth) || 0),
    };
  });
  expect(layout.space).toBe(142);
  expect(layout.picture).toBeCloseTo(layout.space, 1);
  expect(layout.gap).toBeGreaterThanOrEqual(11);
  expect(layout.gap).toBeLessThanOrEqual(15);
  expect(bounds.height).toBeCloseTo(layout.bottom, 1);
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.locator('#startThemeButton').click();
    await expect(linked(page)).toHaveCSS('background-color', theme === 'light' ? 'oklch(0.928 0.039 293)' : 'oklch(0.298 0.052 290)');
    await expect(linked(page)).toHaveCSS('background-image', /radial-gradient/);
    await expect(linked(page)).toHaveCSS('color', theme === 'light' ? 'oklch(0.405 0.19 288)' : 'oklch(0.86 0.075 293)');
    await expect(preview).toHaveCSS('height', '112px');
    await expect(linked(page)).toBeVisible();
  }
});

test('the linked preview stretches across the card at every responsive width', async ({ page }) => {
  await openSample(page);
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await linked(page).scrollIntoViewIfNeeded();
    const bounds = await linked(page).evaluate((action) => {
      const rect = (element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.right, width: box.width };
      };
      return { action: rect(action), art: rect(action.querySelector('svg[viewBox]')), caption: rect(action.querySelector('span')) };
    });
    expect(Math.abs(bounds.action.left - bounds.art.left)).toBeLessThan(2);
    expect(Math.abs(bounds.action.right - bounds.art.right)).toBeLessThan(2);
    expect(Math.abs(bounds.action.right - bounds.caption.right)).toBeLessThan(2);
  }
});

test('sample colors follow the approved dark palette without changing stored or custom colors', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openSample(page);
  const product = page.locator('[data-card-id="AO-007"] .card-entity');
  const avatar = page.locator('[data-card-id="AO-007"] .person-avatar');
  const priority = page.locator('[data-card-id="AO-007"] .priority-bars i.on').first();
  const lightSwatch = await page.evaluate(() => {
    const element = document.createElement('span');
    element.style.color = 'var(--sample-amber)';
    document.body.append(element);
    const color = getComputedStyle(element).color;
    element.remove();
    return color;
  });
  await expect(product.locator('.entity-swatch')).toHaveCSS('background-color', lightSwatch);
  await page.locator('#startThemeButton').click();
  const expected = await page.evaluate(() => {
    const element = document.createElement('span');
    element.style.color = 'color-mix(in srgb, var(--sample-amber) var(--sample-entity-mix), var(--board-ink))';
    element.style.backgroundColor = 'var(--sample-face-coral)';
    document.body.append(element);
    const style = getComputedStyle(element);
    const colors = { label: style.color, avatar: style.backgroundColor };
    element.remove();
    return colors;
  });
  await expect(product).toHaveCSS('color', expected.label);
  await expect(priority).toHaveCSS('background-color', 'oklch(0.7 0.14 68)');
  const swatch = await product.locator('.entity-swatch').evaluate((element) => getComputedStyle(element).backgroundColor);
  const darkSwatch = await page.evaluate(() => {
    const element = document.createElement('span');
    element.style.color = 'var(--sample-amber)';
    document.body.append(element);
    const color = getComputedStyle(element).color;
    element.remove();
    return color;
  });
  expect(swatch).toBe(darkSwatch);
  const avatarColor = await avatar.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(avatarColor).toBe(expected.avatar);
  await boardAction(page, '#sampleFilesButton');
  await expect(page.locator('#sampleConfigSource')).toContainText('#d65330');
  await page.keyboard.press('Escape');
  await boardAction(page, '#boardSettingsButton');
  await page.locator('#settingsPeopleTab').click();
  await page.getByLabel('Product colour').evaluate((input) => {
    input.value = '#123456';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.keyboard.press('Escape');
  await expect(product.locator('.entity-swatch')).toHaveCSS('background-color', 'rgb(18, 52, 86)');
  await page.locator('#startHomeLink').click();
  await page.locator('#startNewBoardButton').click();
  await quickAdd(page, 'Real color');
  const realColor = await page.locator('[data-card-id="AO-001"] .card-entity .entity-swatch').evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(realColor).toBe('rgb(214, 83, 48)');
});

test('the Home bridge, empty-board action and Quick guide launch the same isolated sample', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#startTogetherLink').click();
  await expect(board(page)).toBeVisible();
  await expect(page).toHaveURL(/#example$/);
  await returnFromSample(page);
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#draftHint')).toBeHidden();
  await boardAction(page, '#projectGuideButton');
  await expect(page.getByRole('dialog', { name: 'Quick guide' }).getByRole('button', { name: 'Try the sample board' })).toBeHidden();
  await page.keyboard.press('Escape');
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await expect(board(page)).toBeVisible();
  await expect(page.locator('#sampleReturn')).toHaveText('Back to my project');
  await expect(page.locator('#sampleStartOwnButton')).toHaveText('Back to my project');
  await returnFromSample(page);
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await boardAction(page, '#projectGuideButton');
  await expect(page.getByRole('dialog', { name: 'Quick guide' }).getByRole('button', { name: 'Try the sample board' })).toBeHidden();
  await page.keyboard.press('Escape');
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  await expect(page.locator('#draftBoardHeading')).toBeHidden();
  await page.goBack();
  await expect(page.locator('#startHome')).toBeVisible();
  await page.locator('#startContinue').click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
});

test('the sample button returns to the real project and keeps its tickets as they were', async ({ page }) => {
  await realDraft(page);
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await expect(board(page)).toBeVisible();
  await expect(page.locator('#sampleStartOwnButton')).toHaveText('Back to my project');
  await page.locator('#sampleStartOwnButton').click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Real draft ticket');
  await expect(page.locator('#saveStateLabel')).toHaveText('Gone when this tab closes');
});

test('the sample own-project button says My project on phones without covering Diagrams', async ({ page }) => {
  await realDraft(page);
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await page.locator('#diagramsTab, #startDiagramsLink').locator('visible=true').first().click();
  const own = page.locator('#sampleStartOwnButton');
  const diagrams = page.locator('#startDiagramsLink');
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 760 });
    await expect(own).toHaveAttribute('aria-label', 'Back to my project');
    await expect(own).toBeVisible();
    await expect(diagrams).toBeVisible();
    const layout = await page.evaluate(() => ({
      copy: getComputedStyle(document.querySelector('#sampleStartOwnButton'), '::after').content,
      own: document.querySelector('#sampleStartOwnButton').getBoundingClientRect().left,
      ownWidth: document.querySelector('#sampleStartOwnButton').getBoundingClientRect().width,
      diagrams: document.querySelector('#startDiagramsLink').getBoundingClientRect().right,
    }));
    expect(layout.copy).toContain('My project');
    expect(layout.ownWidth, `short project action at ${width}`).toBeLessThan(100);
    expect(layout.diagrams, `Diagrams at ${width}`).toBeLessThanOrEqual(layout.own);
  }
});

for (const route of ['direct', 'start', 'same tab', 'second tab', 'ticket', 'drawing']) {
  test(`the sample restores a remembered browser project from ${route}`, async ({ page }) => {
    await page.goto('/?standalone');
    await page.locator('#startNewBoardButton').click();
    await quickAdd(page, 'Plant the beans');
    await expect.poll(() => page.evaluate(async () => {
      const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
      const project = await store.active();
      return project ? await store.read(project.id, 'BOARD.md') : '';
    })).toContain('Plant the beans');
    let target = page;
    if (route === 'second tab') {
      target = await page.context().newPage();
      await target.goto('/?standalone#example');
    } else if (route === 'same tab') {
      await page.evaluate(() => { window.location.hash = 'example'; });
    } else {
      await page.goto('about:blank');
      await page.goto(route === 'drawing' ? '/?standalone#flow' : route === 'start' ? '/?standalone' : '/?standalone#example');
      if (route === 'start') await page.locator('#startTogetherLink').click();
    }
    if (route === 'ticket') await target.locator('[data-card-id="AO-007"] h3').click();
    await expect(target.locator('#sampleStartOwnButton')).toHaveText('Back to my project');
    await target.locator('#sampleStartOwnButton').click();
    await expect(target.locator('#boardView')).toBeVisible();
    await expect(target.locator('[data-card-id="AO-001"]')).toContainText('Plant the beans');
    await expect(target.locator('#sampleMeta')).toBeHidden();
    if (target !== page) await target.close();
  });
}

test('the Quick guide close event cannot steal a later deliberate sample link focus', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#landingGuideButton').click();
  await page.evaluate(async () => {
    const dialog = document.getElementById('startGuideDialog');
    const closed = new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
    document.getElementById('startGuideSampleButton').click();
    document.querySelector('[data-sample-link="AO-007"]').focus();
    await closed;
  });
  await expect(linked(page)).toBeFocused();
  await expect(page.locator('#startGuideDialog')).toBeHidden();
  await page.keyboard.press('Enter');
  await expect(studio(page)).toBeVisible();
  await expect(page.locator('#startGuideDialog')).toBeHidden();
});

test('linked flow opens genuine Studio, keeps edits and returns keyboard focus to the original ticket', async ({ page }) => {
  await openSample(page);
  await linked(page).focus();
  await page.keyboard.press('Enter');
  await expect(studio(page)).toBeVisible();
  await expect(page).toHaveURL(/#flow$/);
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#studioScene')).toContainText('Start');
  await expect(page.locator('#studioScene')).toContainText('Ready?');
  await expect(page.locator('#studioScene')).toContainText('Launch');
  await expect(page.locator('#studioScene')).toContainText('Refine');
  await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Launch flow');
  await expect(page.locator('#studioSaveChip')).toContainText('Preview');
  await expect(page.locator('[data-testid="topbar-tickets"] [data-ticket="AO-007"]')).toBeEnabled();
  await drawRectangle(page, [0, 0], [100, 60], 'Sample-only edit');
  await expect(page.locator('#studioScene')).toContainText(/Sample-only\s*edit/);
  await page.getByRole('button', { name: 'AO-007, back to ticket' }).click();
  await expect(board(page)).toBeVisible();
  await expect(linked(page)).toBeFocused();
  await page.goBack();
  await expect(studio(page)).toBeVisible();
  await expect(page.locator('#studioScene')).toContainText(/Sample-only\s*edit/);
  await page.goForward();
  await expect(board(page)).toBeVisible();
  await expect(linked(page)).toBeFocused();
  await linked(page).click();
  await expect(page.locator('#studioScene')).toContainText(/Sample-only\s*edit/);
});

test('middle-dragging the linked flow does not paste native selection into the sample', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSample(page);
  await linked(page).click();
  await expect(studio(page)).toBeVisible();
  await expect(page.locator('#studioScene')).toContainText('Ready?');
  const canvas = page.locator('#studioCanvas');
  const bounds = await canvas.boundingBox();
  const x = bounds.x + bounds.width * 0.45;
  const y = bounds.y + bounds.height * 0.55;
  const state = () => page.evaluate(() => {
    const state = window.LedgerBoardStudio.store.getState();
    return { order: state.page.order, selection: state.selection };
  });
  const before = await state();
  expect(before.order).toHaveLength(8);
  const view = await page.evaluate(() => window.LedgerBoardStudio.store.getState().view);
  await page.mouse.move(x, y);
  expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('#studioCanvas')), { x, y })).toBe(true);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(x - 50, y - 20, { steps: 4 });
  await page.mouse.up({ button: 'middle' });
  await expect.poll(() => page.evaluate((before) => {
    const current = window.LedgerBoardStudio.store.getState().view;
    return Math.hypot(current.x - before.x, current.y - before.y);
  }, view)).toBeGreaterThan(20);
  const paste = await canvas.evaluate((canvas) => {
    const data = new DataTransfer();
    data.setData('text/plain', 'Previous selection');
    const event = new window.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    canvas.dispatchEvent(event);
    return { text: data.getData('text/plain'), prevented: event.defaultPrevented };
  });
  expect(paste).toEqual({ text: 'Previous selection', prevented: true });
  expect(await state()).toEqual(before);
  await expect(page.locator('#studioScene')).not.toContainText('Previous selection');
});

test('direct sample routes never resume a real folder and analytics opens without loading Studio', async ({ page }) => {
  await page.addInitScript(() => {
    window.__sampleReads = 0;
    window.FileSystemDirectoryHandle.prototype.queryPermission = async () => 'granted';
    const get = window.FileSystemDirectoryHandle.prototype.getFileHandle;
    window.FileSystemDirectoryHandle.prototype.getFileHandle = async function (...args) {
      window.__sampleReads++;
      return get.apply(this, args);
    };
  });
  await page.goto('/?standalone#example/analytics');
  await expect(page.locator('#analyticsView')).toBeVisible();
  await expect(page.locator('#overviewCompletionCount')).toHaveText('3 of 12 tickets finished');
  await expect(page.locator('#overviewCritical .overview-card')).toHaveCount(2);
  await expect(page.locator('#overviewCritical')).toContainText('Confirm launch checklist');
  await expect(page.locator('#overviewCritical')).toContainText('Connect the sign-up form');
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagram)).toBe('undefined');
  expect(await page.evaluate(() => window.__sampleReads)).toBe(0);
  await page.locator('#startBoardLink').click();
  await expect(board(page)).toBeVisible();
  await expect(page).toHaveURL(/#example$/);
  await page.goBack();
  await expect(page.locator('#analyticsView')).toBeVisible();
  await page.goto('/?standalone#flow');
  await expect(studio(page)).toBeVisible();
  await expect(page.locator('#studioScene')).toContainText('Launch');
  expect(await page.evaluate(() => window.__sampleReads)).toBe(0);
});

test('sample and real drafts, filters and unsaved diagrams stay separate, including identical ticket IDs', async ({ page }) => {
  await memoryOnly(page);
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#appShell')).toHaveAttribute('data-project', 'true');
  await quickAdd(page, 'Real AO-001');
  await page.locator('#boardAnalyticsButton').click();
  await page.locator('#overviewColumns [data-overview-column="inbox"]').click();
  await page.locator('#searchInput').fill('Real AO-001');
  await page.locator('#startHomeLink').click();
  await page.locator('#startNewDiagramButton').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await drawRectangle(page, [0, 0], [120, 60], 'Real unsaved diagram');
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Project kickoff');
  await expect(page.locator('#searchInput')).toHaveValue('');
  await linked(page).click();
  await expect(page.locator('#studioScene')).not.toContainText(/Real\s*unsaved\s*diagram/);
  await expect(page.locator('[data-testid="topbar-tickets"] [data-ticket="AO-007"]')).toBeEnabled();
  await returnFromSample(page);
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Real AO-001');
  await expect(page.locator('#searchInput')).toHaveValue('Real AO-001');
  await expect(page.locator('#filterSummary')).toContainText('Inbox');
  await expect(page.locator('#filterSummary')).toContainText('Search: Real AO-001');
  await page.locator('#startBoardLink').click();
  await expect(board(page)).toBeVisible();
  await expect(page.locator('#appShell')).toHaveAttribute('data-view', 'board');
  await page.locator('#startDiagramsLink').click();
  await expect(page.locator('#studioScene')).toContainText(/Real\s*unsaved\s*diagram/);
  await expect(page.locator('#studioSaveChip')).toContainText('Saved');
  await expect(page.locator('#saveStatePhrase')).toHaveText('Gone when this tab closes');
  await expect(page.locator('[data-testid="topbar-tickets"] [data-ticket="AO-007"]')).toHaveCount(0);
});

test('an in-flight real diagram save finishes before the sample opens without exposing the real canvas', async ({ page }) => {
  await openBoard(page);
  await page.evaluate((source) => window.ledgerboardHarness.seedDiagramTree([
    { path: 'Real.ledgerdraw', source },
  ]), diagramSource('real', 'Real', { tickets: ['AO-007'] }));
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await openFromTree(page, 'Real.ledgerdraw');
  await page.evaluate(() => window.ledgerboardHarness.holdDiagramSaves());
  await drawRectangle(page, [0, 0], [100, 60], 'Real file edit');
  await page.evaluate(() => { void window.LedgerBoardStudio.editor.flush(); });
  await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.heldDiagramSaveCount())).toBe(1);
  await page.evaluate(() => { window.location.hash = 'flow'; });
  await expect(page.locator('#studioSampleLoading')).toBeVisible();
  await expect(page.locator('#studioCanvas')).toBeHidden();
  await expect(page.locator('#studioTopbar')).toBeHidden();
  await page.evaluate(() => window.ledgerboardHarness.releaseDiagramSaves());
  await expect(page.locator('#studioSampleLoading')).toBeHidden();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#studioScene')).toContainText('Launch');
  await expect(page.locator('#studioScene')).not.toContainText(/Real\s*file\s*edit/);
  await expect(page.locator('#sampleReturn')).toHaveText('Return to my diagram');
  await returnFromSample(page);
  await expect(page.locator('#studioScene')).toContainText(/Real\s*file\s*edit/);
  await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramTreeSource('Real.ledgerdraw'))).toContain('Real file edit');
});

test('available real linked metadata exposes a sibling accessible action without nesting it in the card', async ({ page }) => {
  await openBoard(page);
  await page.evaluate((source) => window.ledgerboardHarness.seedDiagramTree([
    { path: 'Checkout.ledgerdraw', source },
  ]), diagramSource('checkout', 'Checkout', { tickets: ['AO-001'] }));
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await expect(page.locator('#studioHome')).toBeVisible();
  await expect(page.locator('#studioHome .studio-home__card-name')).toHaveText('Checkout');
  await page.locator('.view-tab[data-view="board"]').click();
  const action = page.locator('[data-linked-ticket="AO-001"]');
  await expect(action).toHaveAccessibleName('Checkout');
  await expect(page.locator('.kanban-card [data-linked-ticket]')).toHaveCount(0);
  await action.focus();
  await page.keyboard.press('Enter');
  await expect(studio(page)).toBeVisible();
  await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Checkout');
});

test('suspended draft work guards reload at every sample route and restores truthful status and Home', async ({ page }) => {
  await realDraft(page);
  await expect(page.locator('#lastLoadedLabel')).toContainText('Saved');
  const status = await page.locator('#statusMessage').textContent();
  const saveLabel = await page.locator('#saveStateLabel').textContent();
  const saveDetail = await page.locator('#saveStateDetail').textContent();
  const lastLoaded = await page.locator('#lastLoadedLabel').textContent();
  expect(await beforeUnload(page)).toBe(true);
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page.locator('#startContinue')).toHaveAccessibleName('Continue Untitled project');
  await page.locator('#startTogetherLink').click();
  await expect(board(page)).toBeVisible();
  await expect(page).toHaveURL(/#example$/);
  expect(await beforeUnload(page)).toBe(true);
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('unexported');
  await linked(page).click();
  await expect(studio(page)).toBeVisible();
  await expect(page).toHaveURL(/#flow$/);
  expect(await beforeUnload(page)).toBe(true);
  await returnFromSample(page);
  await expect(board(page)).toBeVisible();
  await expect(page.locator('#saveStateLabel')).toHaveText(saveLabel);
  await expect(page.locator('#saveStateDetail')).toHaveText(saveDetail);
  await expect(page.locator('#lastLoadedLabel')).toHaveText(lastLoaded);
  await expect(page.locator('#statusMessage')).toHaveText(status);
  expect(await beforeUnload(page)).toBe(true);
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page.locator('#startContinue')).toHaveAccessibleName('Continue Untitled project');
  await expect(page.locator('#sampleFooter')).toBeHidden();
  await page.locator('#startContinue').click();
  await expect(board(page)).toBeVisible();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Real draft ticket');
});

test('PWA save and export refuse to operate on a sample while the real draft needs attention', async ({ page }) => {
  await realDraft(page);
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await linked(page).click();
  await expect(studio(page)).toBeVisible();
  const downloads = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  await page.evaluate(() => {
    window.__sampleOperations = [];
    const api = window.acquireVsCodeApi();
    const post = api.postMessage.bind(api);
    api.postMessage = (message) => {
      window.__sampleOperations.push(message.type);
      post(message);
    };
    window.__samplePwa = [];
    window.LedgerBoardSession.saveBeforeUpdate().then((result) => window.__samplePwa.push(result));
    window.LedgerBoardSession.exportBeforeUpdate().then((result) => window.__samplePwa.push(result));
  });
  await expect.poll(() => page.evaluate(() => window.__samplePwa), { timeout: 1500 }).toHaveLength(2);
  const results = await page.evaluate(() => window.__samplePwa);
  expect(results).toEqual([
    { ok: false, status: 'unexported', message: expect.stringContaining('Return') },
    { ok: false, status: 'unexported', message: expect.stringContaining('Return') },
  ]);
  expect(await page.evaluate(() => window.__sampleOperations.filter((type) => ['save', 'exportBundle'].includes(type)))).toEqual([]);
  expect(downloads).toEqual([]);
  await expect(studio(page)).toBeVisible();
});

test('a pure sample never guards reload, but suspended real diagram and ticket fields do', async ({ page }) => {
  await memoryOnly(page);
  await openSample(page);
  expect(await beforeUnload(page)).toBe(false);
  await linked(page).click();
  expect(await beforeUnload(page)).toBe(false);
  await returnFromSample(page);
  await page.locator('#startNewDiagramButton').click();
  await expect(studio(page)).toBeVisible();
  await readyPage(page);
  await drawRectangle(page, [0, 0], [100, 60], 'Real unsaved work');
  expect(await beforeUnload(page)).toBe(true);
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  expect(await beforeUnload(page)).toBe(true);
  await linked(page).click();
  expect(await beforeUnload(page)).toBe(true);
  await returnFromSample(page);
  await expect(page.locator('#studioScene')).toContainText(/Real\s*unsaved\s*work/);
  await page.locator('#startHomeLink').click();
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#freshBoardDialog')).toBeHidden();
  await quickAdd(page, 'Real draft ticket');
  await expect(page.locator('#saveStateLabel')).toHaveText('Gone when this tab closes');
  await page.locator('[data-card-id="AO-001"] h3').click();
  await page.locator('#cardTitle').fill('Unsubmitted real title');
  await page.evaluate(() => { window.location.hash = 'example'; });
  await expect(board(page)).toBeVisible();
  await expect(page.locator('#cardDialog')).toBeHidden();
  expect(await beforeUnload(page)).toBe(true);
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('unexported');
  await returnFromSample(page);
  await expect(page.locator('#cardDialog')).toBeVisible();
  await expect(page.locator('#cardTitle')).toHaveValue('Unsubmitted real title');
  await page.locator('#cardTitle').fill('');
  await page.evaluate(() => { window.location.hash = 'example'; });
  await expect(board(page)).toBeVisible();
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('editing');
  await returnFromSample(page);
  await expect(page.locator('#cardDialog')).toBeVisible();
  await expect(page.locator('#cardTitle')).toHaveValue('');
});

test('a fresh standalone diagram draft is restored from its first linked sample opening', async ({ page }) => {
  await memoryOnly(page);
  await page.goto('/?standalone');
  await page.locator('#startNewDiagramButton').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await readyPage(page);
  await drawRectangle(page, [0, 0], [120, 70], 'Real draft');
  expect(await beforeUnload(page)).toBe(true);
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await linked(page).click();
  await expect(page.locator('#studioScene')).toContainText('Ready?');
  expect(await beforeUnload(page)).toBe(true);
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('diagram');
  await returnFromSample(page);
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await readyPage(page);
  const recovered = await page.evaluate(() => {
    const state = window.LedgerBoardStudio.store.getState();
    return {
      objects: Object.values(state.page.objects).map((object) => object.text ?? ''),
      scene: document.getElementById('studioScene').textContent,
    };
  });
  expect(recovered.objects).toContain('Real draft');
  expect(recovered.scene).toMatch(/Real\s*draft/);
  await expect(page.locator('#studioScene')).toContainText(/Real\s*draft/);
});

test('sample and real report filters stay in memory without reading or writing host state', async ({ page }) => {
  await realDraft(page);
  await page.locator('#boardAnalyticsButton').click();
  await page.locator('#analyticsDetailedToggle').click();
  await page.locator('#analyticsSearch').fill('Test prior state');
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await page.locator('#boardAnalyticsButton').click();
  await page.locator('#analyticsDetailedToggle').click();
  await expect(page.locator('#analyticsSearch')).toHaveValue('');
  await page.locator('#analyticsSearch').fill('Sample query');
  await returnFromSample(page);
  await page.locator('#boardAnalyticsButton').click();
  await expect(page.locator('#analyticsSearch')).toBeVisible();
  await expect(page.locator('#analyticsSearch')).toHaveValue('Test prior state');
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await page.locator('#boardAnalyticsButton').click();
  await page.locator('#analyticsDetailedToggle').click();
  await expect(page.locator('#analyticsSearch')).toHaveValue('Sample query');
  await page.locator('#analyticsMoreButton').click();
  await expect(page.getByRole('menuitem', { name: 'Remember these filters' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Use the remembered filters' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.addInitScript(() => {
    Object.defineProperty(window, 'acquireVsCodeApi', {
      configurable: true,
      set(getApi) {
        const api = getApi();
        const saved = { analytics: { search: 'Host direct preset' } };
        window.__analyticsHostSaved = saved;
        window.__analyticsHostReads = 0;
        window.__analyticsHostWrites = 0;
        api.getState = () => { window.__analyticsHostReads += 1; return saved; };
        api.setState = (next) => { window.__analyticsHostWrites += 1; Object.assign(saved, next); };
        Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, value: () => api });
      },
    });
  });
  await page.goto('/?standalone=1#example/analytics');
  await expect(page.locator('#analyticsOverview')).toBeVisible();
  await page.locator('#analyticsDetailedToggle').click();
  await expect(page.locator('#analyticsSearch')).toHaveValue('');
  const hostReads = await page.evaluate(() => window.__analyticsHostReads);
  const hostWrites = await page.evaluate(() => window.__analyticsHostWrites);
  await page.locator('#analyticsSearch').fill('Direct sample only');
  expect(await page.evaluate(() => window.__analyticsHostReads)).toBe(hostReads);
  expect(await page.evaluate(() => window.__analyticsHostWrites)).toBe(hostWrites);
  expect(await page.evaluate(() => window.__analyticsHostSaved.analytics.search)).toBe('Host direct preset');
});

test('unlinked sample tickets have truthful drawer and context actions without focus or folder access', async ({ page }) => {
  await openSample(page);
  const card = page.locator('[data-card-id="AO-006"]');
  await card.locator('h3').click();
  await expect(page.locator('#cardDialog')).toBeVisible();
  await expect(page.locator('#cardLinkedDiagrams')).toHaveCount(0);
  await expect(page.locator('#cardDiagramChoose')).toBeEnabled();
  await expect(page.locator('#cardDiagramDraw')).toBeEnabled();
  await page.locator('#cardTitle').focus();
  await page.locator('#cardDiagramChoose').click();
  await expect(page.locator('#cardDiagramPicker')).toBeVisible();
  await expect(page.locator('#cardDiagramSearch')).toBeFocused();
  await expect(studio(page)).toBeHidden();
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagramEditor)).toBe('undefined');
  await page.keyboard.press('Escape');
  await expect(page.locator('#cardDialog')).toBeHidden();
  await card.focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.locator('#cardActionMenu')).toBeVisible();
  await expect(page.locator('#diagramCardActionButton')).toBeDisabled();
  await expect(page.locator('#editCardActionButton')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await expect(page.locator('#deleteCardActionButton')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(card).toBeFocused();
  await expect(studio(page)).toBeHidden();
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagramEditor)).toBe('undefined');
});

test('real recovery notices and pending review remain suspended, not exposed in the sample', async ({ page }) => {
  await openBoard(page);
  await quickAdd(page, 'Recovery ticket');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await page.evaluate(() => { window.location.hash = 'example'; });
  await expect(board(page)).toBeVisible();
  await expect(page.locator('#saveReviewDialog')).toBeHidden();
  await expect(page.locator('#mergeConflictPanel')).toHaveCount(0);
  await expect(page.locator('#externalChangeNotice')).toBeHidden();
  await expect(page.locator('#statusMessage')).toContainText('Interactive preview');
  await returnFromSample(page);
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await expect(page.locator('#saveStateLabel')).toHaveText('Review required');
  await expect(page.locator('#statusMessage')).not.toContainText('Interactive preview');
});
