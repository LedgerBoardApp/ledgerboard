import { expect, test } from '@playwright/test';

import { dragCardTo, openBoard } from './helpers.mjs';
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

test('the Website launch sample uses the exact board and real local editing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSample(page);
  const columns = page.locator('.kanban-column');
  await expect(columns).toHaveCount(5);
  await expect(columns.locator('.column-title-text')).toHaveText(['Inbox', 'Next', 'Doing', 'Review / Blocked', 'Done']);
  await expect(columns.locator('.column-count')).toHaveText(['2', '3', '2', '2', '3']);
  await expect(page.locator('.kanban-card')).toHaveCount(12);
  await expect(columns.nth(0).locator('.card-id')).toHaveText(['AO-012', 'AO-011']);
  await expect(columns.nth(1).locator('.card-id')).toHaveText(['AO-010', 'AO-009', 'AO-008']);
  await expect(columns.nth(2).locator('.card-id')).toHaveText(['AO-007', 'AO-006']);
  await expect(columns.nth(3).locator('.card-id')).toHaveText(['AO-005', 'AO-004']);
  await expect(columns.nth(4).locator('.card-id')).toHaveText(['AO-003', 'AO-002', 'AO-001']);
  await expect(columns.nth(4).locator('.kanban-card.is-complete')).toHaveCount(3);
  await expect(page.locator('.kanban-card[data-card-id="AO-007"]')).toContainText('Map launch flow');
  await expect(page.locator('.kanban-card[data-card-id="AO-007"]')).toContainText('Sam');
  await expect(page.locator('.kanban-card[data-card-id="AO-012"]')).toContainText('Collect beta feedback');
  await expect(page.locator('.kanban-card[data-card-id="AO-012"]')).toContainText('Unassigned');
  await expect(page.locator('.kanban-card[data-card-id="AO-006"]')).toContainText('Show a confirmation after each successful submission.');
  await expect(linked(page)).toHaveAccessibleName('Open linked diagram: Launch flow');
  await expect(linked(page)).toHaveAttribute('href', /#flow$/);
  await expect(linked(page).locator('svg[viewBox]')).toBeVisible();
  await expect(linked(page).locator('svg use[href="#board-arrow"]')).toHaveCount(1);
  await expect(page.locator('#sampleReturn')).toHaveText('Return to Home');
  await expect(page.locator('#statusMessage')).toContainText('Changes stay in this tab until you reload.');
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('#sampleMeta')).toHaveText('Sample board');
  await expect(page.locator('#sampleFilesButton')).toBeVisible();
  const lane = await columns.first().boundingBox();
  expect(lane.y).toBeGreaterThan(245);
  expect(lane.y).toBeLessThan(260);
  await expect(page.locator('#studioCanvasHost')).not.toHaveClass(/studio-canvas-ready/);
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagram)).toBe('undefined');
  const requests = await page.evaluate(() => performance.getEntriesByType('resource').map(({ name }) => name));
  expect(requests.filter((url) => !url.startsWith('data:') && new URL(url).origin !== new URL(page.url()).origin)).toEqual([]);

  await page.locator('[data-card-id="AO-007"] h3').click();
  await page.locator('#cardTitle').fill('Launch flow edited');
  await page.locator('#submitCardButton').click();
  await expect(page.locator('[data-card-id="AO-007"]')).toContainText('Launch flow edited');
  await expect(page.locator('#saveStateLabel')).toHaveText('Interactive preview');
  await page.locator('#sampleFilesButton').click();
  await expect(page.getByRole('dialog', { name: 'Sample Markdown files' })).toBeVisible();
  await expect(page.locator('#sampleBoardSource')).toContainText('Launch flow edited');
  await expect(page.locator('#sampleConfigSource')).toContainText('Website launch');
  await page.keyboard.press('Escape');
  await expect(page.locator('#sampleFilesButton')).toBeFocused();
  await page.locator('#addCardButton').click();
  await page.locator('#cardTitle').fill('A sample ticket');
  await page.locator('#submitCardButton').click();
  await expect(page.locator('[data-card-id="AO-013"]')).toContainText('A sample ticket');
  await dragCardTo(page, 'AO-007', 'next');
  await expect(page.locator('.card-list[data-column="next"] [data-card-id="AO-007"]')).toBeVisible();
  await expect(linked(page)).toBeVisible();
  await page.locator('#sampleReturn').click();
  await expect(page.locator('#startHome')).toBeVisible();
  await page.locator('#startTogetherLink').click();
  await expect(page.locator('[data-card-id="AO-007"]')).toContainText('Launch flow edited');
});

test('the linked preview keeps the approved lilac and geometry at narrow widths in both themes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSample(page);
  const preview = linked(page).locator('svg[viewBox]');
  const card = page.locator('[data-card-id="AO-007"]');
  const bounds = await card.boundingBox();
  expect(bounds.x).toBeGreaterThan(15);
  expect(bounds.x).toBeLessThan(30);
  expect(bounds.y).toBeGreaterThan(308);
  expect(bounds.y).toBeLessThan(322);
  expect(bounds.height).toBeGreaterThan(275);
  expect(bounds.height).toBeLessThan(286);
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.locator('#startThemeButton').click();
    await expect(linked(page)).toHaveCSS('background-color', 'rgb(230, 224, 255)');
    await expect(linked(page)).toHaveCSS('background-image', /radial-gradient/);
    await expect(linked(page)).toHaveCSS('color', 'rgb(73, 49, 158)');
    await expect(preview).toHaveCSS('height', '112px');
    await expect(linked(page)).toBeVisible();
  }
});

test('the Home bridge, empty-board action and Quick guide launch the same isolated sample', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#startTogetherLink').click();
  await expect(board(page)).toBeVisible();
  await expect(page).toHaveURL(/#example$/);
  await page.locator('#sampleReturn').click();
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardGuideButton')).toHaveText('Explore sample board');
  await page.locator('#boardGuideButton').click();
  await expect(board(page)).toBeVisible();
  await expect(page.locator('#sampleReturn')).toHaveText('Return to my draft');
  await page.locator('#sampleReturn').click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await page.locator('#startGuideButton').click();
  await page.getByRole('dialog', { name: 'Quick guide' }).getByRole('button', { name: 'Explore sample board' }).click();
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  await expect(page.locator('#draftBoardHeading')).toBeHidden();
  await page.goBack();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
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
  await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Launch');
  await expect(page.locator('#studioSaveChip')).toContainText('Preview');
  await expect(page.locator('[data-testid="topbar-tickets"] [data-ticket="AO-007"]')).toBeEnabled();
  await drawRectangle(page, [0, 0], [100, 60], 'Sample-only edit');
  await expect(page.locator('#studioScene')).toContainText(/Sample-only\s*edit/);
  await page.getByRole('button', { name: 'Back to ticket AO-007' }).click();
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
  await expect(page.locator('#overviewCompletionCount')).toHaveText('3 of 12 tickets completed');
  await expect(page.locator('#overviewCritical .overview-card')).toHaveCount(2);
  await expect(page.locator('#overviewCritical')).toContainText('Confirm launch checklist');
  await expect(page.locator('#overviewCritical')).toContainText('Connect the sign-up form');
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagram)).toBe('undefined');
  expect(await page.evaluate(() => window.__sampleReads)).toBe(0);
  await page.locator('#boardTab').click();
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
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await page.locator('#addCardButton').click();
  await page.locator('#cardTitle').fill('Real AO-001');
  await page.locator('#submitCardButton').click();
  await page.locator('#analyticsTab').click();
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
  await page.locator('#sampleReturn').click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Real AO-001');
  await expect(page.locator('#searchInput')).toHaveValue('Real AO-001');
  await expect(page.locator('#filterSummary')).toContainText('Inbox');
  await expect(page.locator('#filterSummary')).toContainText('Search: Real AO-001');
  await page.locator('#startDiagramsLink').click();
  await expect(page.locator('#studioScene')).toContainText(/Real\s*unsaved\s*diagram/);
  await expect(page.locator('#studioSaveChip')).toContainText('Draft');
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
  await page.locator('#sampleReturn').click();
  await expect(page.locator('#studioScene')).toContainText(/Real\s*file\s*edit/);
  await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramTreeSource('Real.ledgerdraw'))).toContain('Real file edit');
});

test('available real linked metadata exposes a sibling accessible action without nesting it in the card', async ({ page }) => {
  await openBoard(page);
  await page.evaluate((source) => window.ledgerboardHarness.seedDiagramTree([
    { path: 'Checkout.ledgerdraw', source },
  ]), diagramSource('checkout', 'Checkout', { tickets: ['AO-001'] }));
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await expect(page.locator('#studioHomeTitle')).toBeVisible();
  await page.locator('.view-tab[data-view="board"]').click();
  const action = page.locator('[data-linked-ticket="AO-001"]');
  await expect(action).toHaveAccessibleName('Linked diagrams for AO-001');
  await expect(page.locator('.kanban-card [data-linked-ticket]')).toHaveCount(0);
  await action.focus();
  await page.keyboard.press('Enter');
  await expect(studio(page)).toBeVisible();
  await expect(page.locator('[data-testid="tree-ticket-filter"]')).toContainText('AO-001');
});
