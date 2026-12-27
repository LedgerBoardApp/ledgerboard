import { expect, test } from '@playwright/test';

import { closeSettings, columnCardIds, openBoard, openCardDialog, openSettings, saveNow, waitForSaved } from './helpers.mjs';

const configSource = (page) => page.evaluate(() => window.ledgerboardHarness.configSource());
const boardSource = (page) => page.evaluate(() => window.ledgerboardHarness.boardSource());

test.describe('settings view', () => {
  test('shows the board name, labels, and people without a workspace-name field', async ({ page }) => {
    await openBoard(page);
    await openSettings(page);

    await expect(page.locator('#settingsView')).toBeVisible();
    await expect(page.locator('#configWorkspaceName')).toHaveCount(0);
    await expect(page.locator('#workspaceName')).toHaveCount(0);
    await expect(page.locator('#configBoardTitle')).toHaveValue('Harness board');
    await expect(page.locator('#configTimezone')).toHaveValue('Etc/UTC');
    await openSettings(page, 'people');
    await expect(page.locator('#entityList > *')).toHaveCount(3);
    await expect(page.locator('#peopleList > *')).toHaveCount(4);
  });

  test('persists a board rename without changing the workspace name in KANBAN-CONFIG.md', async ({ page }) => {
    await openBoard(page);
    await openSettings(page);

    await page.locator('#configBoardTitle').fill('Renamed board');
    await page.locator('#configBoardTitle').blur();

    await expect(page.locator('#unsavedIndicator')).toBeVisible();
    await saveNow(page);

    expect(await configSource(page)).toContain('"boardTitle": "Renamed board"');
    expect(await configSource(page)).toContain('"name": "Harness workspace"');
  });

  test('adds a label and offers it to new cards', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');
    await page.locator('#addEntityButton').click();

    await expect(page.locator('#entityList > *')).toHaveCount(4);
    await saveNow(page);
    const config = await configSource(page);
    expect(config).toContain('"id": "label-4"');
    expect(config).toContain('"name": "New label"');
  });

  test('updates a label name and ID without breaking its card references', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');
    const label = page.locator('#entityList .entity-row').filter({
      has: page.getByRole('button', { name: 'Remove Northstar launch' }),
    });

    await label.getByLabel('Label name').fill('Northstar updated');
    await label.getByLabel('Label ID').fill('northstar-updated');
    await label.getByLabel('Label ID').blur();
    await saveNow(page);

    const config = await configSource(page);
    expect(config).toContain('"id": "northstar-updated"');
    expect(config).toContain('"name": "Northstar updated"');
    expect(config).not.toContain('"id": "northstar"');
    await expect(page.locator('#areaFilter option[value="northstar-updated"]')).toHaveCount(1);
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Northstar updated');
  });

  test('keeps generated label names and IDs unique', async ({ page }) => {
    await openBoard(page, { scenario: 'label-id-collision' });
    await openSettings(page, 'people');
    await page.locator('#addEntityButton').click();
    await page.locator('#addEntityButton').click();

    const labelRows = page.locator('#entityList > *');
    await expect(labelRows).toHaveCount(6);
    await expect(labelRows.nth(4).locator('.entity-id-input')).toHaveValue('label-5');
    await expect(labelRows.nth(4).getByLabel('Label name')).toHaveValue('New label');
    await expect(labelRows.nth(5).locator('.entity-id-input')).toHaveValue('label-6');
    await expect(labelRows.nth(5).getByLabel('Label name')).toHaveValue('New label 2');
  });

  test('rejects a duplicate label name before persistence', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');

    const labelName = page.locator('#entityList input[aria-label="Label name"]').first();
    await labelName.fill('  NORTHSTAR LAUNCH  ');
    await labelName.blur();

    await expect(page.locator('.toast[data-tone="error"]')).toHaveText(
      'A label named "Northstar launch" already exists. Enter a different label name.',
    );
    await expect(labelName).toHaveValue('LedgerBoard');
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
    expect(await configSource(page)).toContain('"name": "LedgerBoard"');
  });

  test('normalizes and persists a distinct label name', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');

    const labelName = page.locator('#entityList input[aria-label="Label name"]').first();
    await labelName.fill('  Product planning  ');
    await labelName.blur();

    await expect(labelName).toHaveValue('Product planning');
    await expect(page.locator('#unsavedIndicator')).toBeVisible();
    await saveNow(page);
    expect(await configSource(page)).toContain('"name": "Product planning"');
  });

  test('uses label terminology when rejecting a duplicate label ID', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');

    const labelId = page.locator('#entityList .entity-id-input').first();
    await labelId.fill('northstar');
    await labelId.blur();

    await expect(page.locator('.toast[data-tone="error"]')).toHaveText(
      'The label ID "northstar" is already used. Enter a unique label ID.',
    );
    await expect(labelId).toHaveValue('ledgerboard');
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
  });

  test('removes an unreferenced label from card options and saved configuration', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardArea').selectOption('internal');
    await expect(page.locator('[data-card-id="AO-001"] .card-entity')).toContainText('Internal');
    await page.locator('#cardArea').selectOption('ledgerboard');
    await page.locator('#cardDialog .close-dialog-button').click();
    await expect(page.locator('#cardDialog')).toBeHidden();
    await page.locator('#boardAnalyticsButton').click();
    await page.locator('#analyticsDetailedToggle').click();
    await page.locator('#analyticsArea').selectOption('internal');
    await openSettings(page, 'people');

    await page.getByRole('button', { name: 'Remove Internal' }).click();
    await expect(page.locator('#labelRemovalDialog')).toBeVisible();
    await expect(page.locator('#labelRemovalMessage')).toHaveText(
      'The Internal label will be removed. No tickets will be changed.',
    );
    await page.locator('#confirmLabelRemovalButton').click();

    await expect(page.locator('#entityList > *')).toHaveCount(2);
    await expect(page.locator('#cardArea option[value="internal"]')).toHaveCount(0);
    await expect(page.locator('#cardArea')).toHaveValue('ledgerboard');
    await expect(page.locator('#analyticsArea option[value="internal"]')).toHaveCount(0);
    await expect(page.locator('#analyticsArea')).toHaveValue('');
    await saveNow(page);
    expect(await configSource(page)).not.toContain('"id": "internal"');

    await page.evaluate(() => window.ledgerboardHarness.externalChange('KANBAN-CONFIG.md'));
    await expect(page.locator('#entityList > *')).toHaveCount(2);
    await expect(page.locator('#cardArea option[value="internal"]')).toHaveCount(0);
  });

  test('leaves a label unchanged when its removal confirmation is cancelled', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');

    await page.getByRole('button', { name: 'Remove Internal' }).click();
    await expect(page.locator('#labelRemovalDialog')).toBeVisible();
    await page.locator('#cancelLabelRemovalButton').click();

    await expect(page.locator('#entityList > *')).toHaveCount(3);
    await expect(page.locator('#cardArea option[value="internal"]')).toHaveCount(1);
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Remove Internal' })).toBeFocused();
    expect(await configSource(page)).toContain('"id": "internal"');
  });

  test('blocks removal of a label referenced by current tickets', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');

    await page.getByRole('button', { name: 'Remove Northstar launch' }).click();

    await expect(page.locator('#labelRemovalDialog')).toBeHidden();
    await expect(page.locator('.toast[data-tone="error"]')).toHaveText(
      'Northstar launch has 3 tickets. Give them another label first.',
    );
    await page.getByRole('button', { name: 'Remove Northstar launch' }).click();
    await expect(page.locator('.toast[data-tone="error"]')).toHaveCount(1);
    await expect(page.locator('#entityList > *')).toHaveCount(3);
    await expect(page.locator('.kanban-card')).toHaveCount(6);
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
    expect(await configSource(page)).toContain('"id": "northstar"');
  });

  test('shows singular person and label errors and distinguishes IDs from names', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');
    const person = page.locator('#peopleList .person-row').first();
    const label = page.locator('#entityList .entity-row').first();
    for (const row of [person, label]) {
      const paint = await row.evaluate((element) => {
        const fields = element.querySelectorAll('.directory-fields input');
        const name = getComputedStyle(fields[0]);
        const id = getComputedStyle(fields[1]);
        return { name: name.color, id: id.color, family: id.fontFamily };
      });
      expect(paint.id).not.toBe(paint.name);
      expect(paint.family).toMatch(/mono/i);
    }
    await person.getByRole('button').click();
    await expect(page.locator('.toast[data-tone="error"]')).toContainText('Alex Smith has 1 ticket. Give it to someone else first.');
    await person.getByRole('button').click();
    await expect(page.locator('.toast[data-tone="error"]')).toHaveCount(1);
    await page.evaluate(() => {
      const model = window.LedgerBoardModel;
      const harness = window.ledgerboardHarness;
      const board = model.parseBoard(harness.boardSource());
      model.findCard(board, 'AO-001').card.area = 'internal';
      harness.externalWrite({ boardSource: model.serializeBoard(board) });
    });
    await page.getByRole('button', { name: 'Remove Internal' }).click();
    await expect(page.locator('#labelRemovalDialog')).toBeHidden();
    await expect(page.locator('.toast[data-tone="error"]').last()).toHaveText('Internal has 1 ticket. Give it another label first.');
    await page.getByRole('button', { name: 'Remove Internal' }).click();
    await expect(page.locator('.toast[data-tone="error"]').filter({ hasText: 'Internal has 1 ticket' })).toHaveCount(1);
  });

  test('adds a person and offers them as an assignee', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');
    await page.locator('#addPersonButton').click();

    await expect(page.locator('#peopleList > *')).toHaveCount(5);
    await saveNow(page);

    await closeSettings(page);
    await page.locator('.view-tab[data-view="board"]').click();
    await openCardDialog(page, 'AO-001');
    await expect(page.locator('#cardAssignee option')).toHaveCount(6);
  });

  test('removes the person by ID when an external edit reorders people during confirmation', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');
    await page.locator('#addPersonButton').click();
    const person = page.locator('#peopleList .person-row').last();
    await person.getByLabel('Person name').fill('Unassigned person');
    await person.getByLabel('Person name').blur();
    await saveNow(page);
    await person.getByRole('button', { name: 'Remove Unassigned person' }).click();
    await expect(page.locator('#appConfirmDialog')).toBeVisible();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const model = window.LedgerBoardModel;
      const config = model.parseConfig(harness.configSource());
      config.people.unshift(config.people.pop());
      harness.externalWrite({ configSource: model.serializeConfig(harness.configSource(), config) });
    });
    await expect(page.locator('#peopleList .person-row').first().getByLabel('Person name')).toHaveValue('Unassigned person');
    await page.locator('#appConfirmDialog').getByRole('button', { name: 'Remove person' }).click();
    await expect(page.locator('#appConfirmDialog')).toBeHidden();
    await expect(page.locator('#peopleList .person-row')).toHaveCount(4);
    await expect(page.locator('#peopleList input[aria-label="Person name"]').first()).toHaveValue('Alex Smith');
    await expect(page.locator('#peopleList input[aria-label="Person name"]').last()).toHaveValue('Priya Shah');
    await expect(page.getByRole('button', { name: 'Remove Unassigned person' })).toHaveCount(0);
    await saveNow(page);
    expect(await configSource(page)).not.toContain('"id": "person-5"');
  });

  test('checks ticket assignments again before removing a person after confirmation', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');
    await page.locator('#addPersonButton').click();
    const person = page.locator('#peopleList .person-row').last();
    await person.getByLabel('Person name').fill('New assignee');
    await person.getByLabel('Person name').blur();
    await saveNow(page);
    await person.getByRole('button', { name: 'Remove New assignee' }).click();
    await expect(page.locator('#appConfirmDialog')).toBeVisible();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const model = window.LedgerBoardModel;
      const board = model.parseBoard(harness.boardSource());
      model.findCard(board, 'AO-002').card.detailValues.assignee = 'person-5';
      harness.externalWrite({ boardSource: model.serializeBoard(board) });
    });
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('New assignee');
    await page.locator('#appConfirmDialog').getByRole('button', { name: 'Remove person' }).click();
    await expect(page.locator('#appConfirmDialog')).toBeHidden();
    await expect(page.locator('#peopleList .person-row')).toHaveCount(5);
    await expect(page.locator('.toast[data-tone="error"]')).toHaveText('New assignee has 1 ticket. Give it to someone else first.');
    expect(await configSource(page)).toContain('"id": "person-5"');
  });

  test('leaves the people list alone when the person disappears during confirmation', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');
    await page.locator('#addPersonButton').click();
    const person = page.locator('#peopleList .person-row').last();
    await person.getByLabel('Person name').fill('Removed elsewhere');
    await person.getByLabel('Person name').blur();
    await saveNow(page);
    await person.getByRole('button', { name: 'Remove Removed elsewhere' }).click();
    await expect(page.locator('#appConfirmDialog')).toBeVisible();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const model = window.LedgerBoardModel;
      const config = model.parseConfig(harness.configSource());
      config.people = config.people.filter((item) => item.id !== 'person-5');
      harness.externalWrite({ configSource: model.serializeConfig(harness.configSource(), config) });
    });
    await expect(page.locator('#peopleList .person-row')).toHaveCount(4);
    await page.locator('#appConfirmDialog').getByRole('button', { name: 'Remove person' }).click();
    await expect(page.locator('#appConfirmDialog')).toBeHidden();
    await expect(page.locator('#peopleList input[aria-label="Person name"]').first()).toHaveValue('Alex Smith');
    await expect(page.locator('.toast[data-tone="warning"]')).toContainText('This person is no longer in the people list.');
    expect(await configSource(page)).not.toContain('"id": "person-5"');
  });

  for (const directory of [
    { list: '#entityList', add: '#addEntityButton', name: 'Label name', id: 'Label ID', initialId: 'label-4', kind: 'label' },
    { list: '#peopleList', add: '#addPersonButton', name: 'Person name', id: 'Person ID', initialId: 'person-5', kind: 'person' },
  ]) {
    test(`keeps focus and an unfinished ${directory.kind} ID while an automatic save finishes`, async ({ page }) => {
      await page.clock.install();
      await openBoard(page);
      await openSettings(page, 'people');
      await page.evaluate(() => window.ledgerboardHarness.holdConfirmedSave());
      await page.locator(directory.add).click();

      const row = page.locator(`${directory.list} > *`).last();
      const name = row.getByLabel(directory.name);
      const id = row.getByLabel(directory.id);
      await expect(name).toBeFocused();
      await name.fill(`New ${directory.kind} name`);
      await page.keyboard.press('Tab');
      await expect(id).toBeFocused();
      await expect(id).toHaveValue(directory.initialId);
      await id.fill('');
      await id.pressSequentially('team-');

      await page.clock.fastForward(1600);
      await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.lastPosted('confirmSave')?.type))
        .toBe('confirmSave');
      await expect(page.locator('#saveReviewDialog')).toBeHidden();
      await expect(id).toBeFocused();
      await expect(id).toHaveValue('team-');

      await page.evaluate(() => window.ledgerboardHarness.releaseConfirmedSave());
      await waitForSaved(page);
      await expect(page.locator('#saveReviewDialog')).toBeHidden();
      await expect(id).toBeFocused();
      await expect(id).toHaveValue('team-');
      expect(await configSource(page)).toContain(`"name": "New ${directory.kind} name"`);
      expect(await configSource(page)).toContain(`"id": "${directory.initialId}"`);

      await page.keyboard.type('entry');
      await expect(id).toHaveValue('team-entry');
      await page.keyboard.press('Tab');
      await expect(row.getByRole('button')).toBeFocused();
      await page.clock.fastForward(1600);
      await waitForSaved(page);
      expect(await configSource(page)).toContain('"id": "team-entry"');
      expect(await configSource(page)).toContain(`"name": "New ${directory.kind} name"`);
      await expect(page.locator('#saveReviewDialog')).toBeHidden();
    });

    test(`preserves an existing ${directory.kind} name and its selection across an earlier save`, async ({ page }) => {
      await page.clock.install();
      await openBoard(page);
      await openSettings(page);
      await page.evaluate(() => window.ledgerboardHarness.holdConfirmedSave());
      await page.locator('#configBoardTitle').fill('Renamed board');
      await page.clock.fastForward(1600);
      await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.lastPosted('confirmSave')?.type))
        .toBe('confirmSave');

      await openSettings(page, 'people');
      const row = page.locator(`${directory.list} > *`).first();
      const name = row.getByLabel(directory.name);
      const id = row.getByLabel(directory.id);
      const originalId = await id.inputValue();
      await name.fill(`Updated ${directory.kind}`);
      await name.evaluate((input) => input.setSelectionRange(2, 5, 'backward'));

      await page.evaluate(() => window.ledgerboardHarness.releaseConfirmedSave());
      await expect.poll(() => configSource(page)).toContain('"boardTitle": "Renamed board"');
      await expect(name).toBeFocused();
      await expect(name).toHaveValue(`Updated ${directory.kind}`);
      expect(await name.evaluate((input) => [input.selectionStart, input.selectionEnd, input.selectionDirection]))
        .toEqual([2, 5, 'backward']);
      await expect(id).toHaveValue(originalId);

      await page.keyboard.press('Tab');
      await expect(id).toBeFocused();
      await page.clock.fastForward(1600);
      await waitForSaved(page);
      expect(await configSource(page)).toContain(`"name": "Updated ${directory.kind}"`);
      expect(await configSource(page)).toContain(`"id": "${originalId}"`);
      await expect(page.locator('#saveReviewDialog')).toBeHidden();
    });
  }

  test('keeps a focused label ID and its selection when an external refresh reorders labels', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'people');
    const id = page.locator('#entityList .entity-row').nth(1).getByLabel('Label ID');
    await id.focus();
    await id.fill('draft-');
    await id.evaluate((input) => input.setSelectionRange(2, 4));

    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const config = window.LedgerBoardModel.parseConfig(harness.configSource());
      [config.entities[0], config.entities[1]] = [config.entities[1], config.entities[0]];
      harness.externalWrite({ configSource: window.LedgerBoardModel.serializeConfig(harness.configSource(), config) });
    });

    const moved = page.locator('#entityList .entity-row').first().getByLabel('Label ID');
    await expect(moved).toBeFocused();
    await expect(moved).toHaveValue('draft-');
    expect(await moved.evaluate((input) => [input.selectionStart, input.selectionEnd])).toEqual([2, 4]);
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    expect(await configSource(page)).toContain('"id": "northstar"');
  });

  test('applies an accent change to the board immediately', async ({ page }) => {
    await openBoard(page);
    await openSettings(page);

    await page.locator('#configAccent').fill('#123456');
    await page.locator('#configAccent').dispatchEvent('input');
    await expect(page.locator('#configAccentReset')).toBeVisible();

    const accent = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--board-accent').trim());
    expect(accent).toBe('#123456');
    await closeSettings(page);
    await expect(page.locator('#addCardButton')).toHaveCSS('background-color', 'rgb(18, 52, 86)');
    await expect(page.locator('#boardTab')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#boardTab')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await page.locator('#diagramsTab').click();
    const lilac = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--lilac)';
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    await expect(page.locator('#diagramsTab')).toHaveCSS('background-color', lilac);
    await openSettings(page);
    await page.locator('#configAccentReset').click();
    await expect(page.locator('#configAccentReset')).toBeHidden();
    await expect(page.locator('#configAccent')).toBeFocused();
    await expect(page.locator('#configAccent')).toHaveValue('#f56843');
    await expect.poll(() => configSource(page)).toContain('"accent": "#f56843"');
  });

  test('extreme board colours stand out from the page and keep button text readable', async ({ page }) => {
    await openBoard(page);
    await openSettings(page);
    for (const [theme, accent] of [['light', '#f4f4f4'], ['dark', '#101418']]) {
      await page.evaluate((value) => {
        document.body.classList.remove('vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast-light');
        document.documentElement.dataset.theme = value;
        document.body.classList.add(`vscode-${value}`);
      }, theme);
      await page.locator('#configAccent').fill(accent);
      await page.locator('#configAccent').dispatchEvent('input');
      await closeSettings(page);
      const button = page.locator('#addCardButton');
      const contrast = () => button.evaluate((element) => {
        const style = getComputedStyle(element);
        const page = getComputedStyle(document.body);
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        const luminance = (value) => {
          context.fillStyle = value;
          context.fillRect(0, 0, 1, 1);
          const data = context.getImageData(0, 0, 1, 1).data;
          const values = Array.from(data).slice(0, 3).map((channel) => {
            channel /= 255;
            return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
        };
        const background = luminance(style.backgroundColor);
        const surface = luminance(page.backgroundColor);
        const text = luminance(style.color);
        return {
          page: (Math.max(background, surface) + 0.05) / (Math.min(background, surface) + 0.05),
          text: (Math.max(background, text) + 0.05) / (Math.min(background, text) + 0.05),
        };
      });
      await expect.poll(async () => (await contrast()).page).toBeGreaterThanOrEqual(3);
      await expect.poll(async () => (await contrast()).text).toBeGreaterThanOrEqual(4.5);
      await openSettings(page);
    }
  });

  test('columns keep their remove and move controls at one size beside the field on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openBoard(page);
    await openSettings(page, 'people');
    const person = await page.locator('#peopleList .remove-person-button').first().evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return [rect.width, rect.height, getComputedStyle(element).fontSize];
    });
    await openSettings(page, 'columns');
    const row = page.locator('#columnList .column-row').nth(1);
    const field = await row.locator('.column-name-input').boundingBox();
    for (const button of await row.getByRole('button').all()) {
      const values = await button.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return [rect.width, rect.height, getComputedStyle(element).fontSize];
      });
      expect(values).toEqual(person);
    }
    const remove = await row.locator('.remove-column-button').boundingBox();
    expect(remove.x).toBeGreaterThan(field.x + field.width);
    expect(remove.y).toBeGreaterThanOrEqual(field.y);
    expect(remove.y + remove.height).toBeLessThanOrEqual(field.y + field.height);
  });

  test('configures, persists, and reorders board columns without losing tickets', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'columns');

    const columns = page.locator('#columnList .column-row');
    await expect(columns).toHaveCount(5);
    await columns.nth(0).locator('.column-name-input').fill('Capture');
    await columns.nth(0).locator('.column-name-input').blur();
    await page.locator('#addColumnButton').click();
    await expect(columns).toHaveCount(6);
    await columns.nth(5).locator('.column-name-input').fill('Release follow-through');
    await columns.nth(5).locator('.column-name-input').blur();
    await columns.nth(5).getByRole('button', { name: /move release follow-through earlier/i }).click();

    await saveNow(page);
    expect(await configSource(page)).toContain('"columns"');
    expect(await configSource(page)).toContain('"name": "Capture"');
    expect(await boardSource(page)).toContain('## Capture <!-- ledgerboard-column:inbox -->');
    expect(await boardSource(page)).toContain('## Release follow-through <!-- ledgerboard-column:column-6 -->');

    await closeSettings(page);
    await page.locator('.view-tab[data-view="board"]').click();
    await expect(page.locator('.kanban-column[data-column="inbox"] h2')).toHaveText('Capture');
    await expect(page.locator('.kanban-card')).toHaveCount(6);
  });

  test('saves column edits by themselves and removes the draft controls', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'columns');

    const name = page.locator('#columnList .column-name-input').first();
    await name.fill('Capture');
    await name.blur();
    await expect(page.locator('#discardColumnChangesButton')).toHaveCount(0);
    await expect(page.locator('#settingsSaveButton')).toHaveCount(0);
    await waitForSaved(page);
    expect(await configSource(page)).toContain('"name": "Capture"');
    expect(await boardSource(page)).toContain('## Capture <!-- ledgerboard-column:inbox -->');
    await closeSettings(page);
    await page.locator('.view-tab[data-view="board"]').click();
    await expect(page.locator('.kanban-column[data-column="inbox"] h2')).toHaveText('Capture');
  });

  test('prevents an eleventh board column with a clear limit message', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'columns');

    const columns = page.locator('#columnList .column-row');
    for (let index = 0; index < 5; index += 1) {
      await page.locator('#addColumnButton').click();
      await expect(columns).toHaveCount(6 + index);
    }

    await expect(columns).toHaveCount(10);
    const names = await columns.locator('.column-name-input').evaluateAll(
      (inputs) => inputs.map((input) => input.value),
    );
    expect(names.slice(5)).toEqual([
      'New column',
      'New column 2',
      'New column 3',
      'New column 4',
      'New column 5',
    ]);
    await expect(page.locator('#addColumnButton')).toBeDisabled();
    await expect(page.locator('#columnsLimitMessage')).toHaveText(
      'A board can have a maximum of 10 columns.',
    );
    await expect(page.locator('#kanbanBoard')).toHaveCSS('--column-count', '10');
    await closeSettings(page);
    await page.locator('.view-tab[data-view="board"]').click();
    await expect(page.locator('.kanban-column')).toHaveCount(10);
    expect(await page.locator('#kanbanBoard').evaluate((board) =>
      getComputedStyle(board).gridTemplateColumns.split(' ').length)).toBe(10);
  });

  test('requires a destination before removing a non-empty column', async ({ page }) => {
    await openBoard(page);
    await openSettings(page, 'columns');

    await page.getByRole('button', { name: 'Remove Doing' }).click();
    await expect(page.locator('#columnRemovalDialog')).toBeVisible();
    await expect(page.locator('#columnRemovalTargetField')).toBeVisible();
    await page.locator('#columnRemovalTarget').selectOption('inbox');
    await page.locator('#confirmColumnRemovalButton').click();

    await expect(page.locator('#columnRemovalDialog')).toBeHidden();
    await expect(page.locator('#columnList .column-row')).toHaveCount(4);
    await saveNow(page);
    await closeSettings(page);
    await page.locator('.view-tab[data-view="board"]').click();
    await expect(page.locator('.kanban-column[data-column="doing"]')).toHaveCount(0);
    await expect(page.locator('.kanban-card')).toHaveCount(6);
    await expect.poll(() => columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-002', 'AO-004']);
    expect(await boardSource(page)).not.toContain('ledgerboard-column:doing');
  });
});
