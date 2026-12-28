import * as vscode from 'vscode';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { discoverBoardRepositories } from '../boardDiscovery';
import { BoardPanel } from '../boardPanel';
import { BoardRepository, OwnWriteTracker, type BoardBundle, type SaveRequest } from '../boardRepository';
import { buildInfoContract, stampExtensionBuildInfo } from '../buildInfo';
import { diagramDriveReply } from '../diagramDriveBridge';
import { createVsCodeDiagramDriveHost, createVsCodeDiagramOneDriveConnect, explicitGoogleDriveBroker } from '../diagramCloudHosts';
import { DIAGRAM_BYTE_LIMIT, DiagramFileError, DiagramFileStore, readDiagramSource } from '../diagramFiles';
import { DiagramModelRequests } from '../diagramModel';
import { DiagramOneDriveHost, type DiagramOneDriveItem, type DiagramOneDriveSession, type ConnectDiagramOneDrive } from '../diagramOneDriveHost';
import { describeRepairSteps, lowerFirst, repairActions } from '../extension';
import { boardModel } from '../model';
import { storageContract } from '../storageAdapter';
import { StartupProfile } from '../startupProfile';
import { BOARD_FILE, BUNDLE_FILES, CONFIG_FILE, HISTORY_FILE } from '../templates';

const { LEGACY_CONFIG, card } = require('../../test/fixtures/board-fixtures.js') as {
	LEGACY_CONFIG: string;
	card(options: { id: string; title: string; area?: string }): string;
};
const { shapePackFixture } = require('../../test/fixtures/diagram-fixtures.js') as {
	shapePackFixture(id?: string, overrides?: Record<string, unknown>): Record<string, unknown>;
};
const { makeZip } = require('../../test/fixtures/project-files.js') as {
	makeZip(entries: Array<{ name: string; source: string | Buffer; size?: number }>): Buffer;
};
const { ICON_FILE } = require('../../src/webview/project-files.js') as { ICON_FILE: number };

async function removeFixture(uri: vscode.Uri): Promise<void> {
	await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: false });
}

async function saveReviewed(repository: BoardRepository, request: SaveRequest) {
	const stage = await repository.stageSave(request);
	assert.equal(stage.current.boardSource, request.base.boardSource);
	assert.equal(stage.current.configSource, request.base.configSource);
	assert.equal(stage.current.historySource, request.base.historySource);
	return repository.saveReviewed(stage.operationId);
}

/**
 * Every test gets its own temporary workspace folder so no test can observe or
 * corrupt another test's board bundle, even when the suite is re-ordered.
 */
async function withWorkspace(
	label: string,
	body: (root: vscode.Uri) => Promise<void>,
): Promise<void> {
	const root = vscode.Uri.file(path.join(
		os.tmpdir(),
		`ledgerboard-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
	));
	await vscode.workspace.fs.createDirectory(root);
	try {
		await body(root);
	} finally {
		await removeFixture(root);
	}
}

function boardPanelContext(): vscode.ExtensionContext {
	const extension = vscode.extensions.getExtension('ricky-g.ledgerboard');
	assert.ok(extension);
	return {
		extensionUri: extension.extensionUri,
		extension: { packageJSON: extension.packageJSON },
		extensionMode: vscode.ExtensionMode.Test,
	} as unknown as vscode.ExtensionContext;
}

function captureBoardMessages(panel: BoardPanel): Array<{ type: string; bundle?: BoardBundle; editorDirty?: boolean }> {
	const messages: Array<{ type: string; bundle?: BoardBundle; editorDirty?: boolean }> = [];
	Reflect.set(panel, 'postBoardMessage', (message: { type: string; bundle?: BoardBundle; editorDirty?: boolean }) => {
		messages.push(message);
		return Promise.resolve(true);
	});
	return messages;
}

function controlBoardReads(repository: BoardRepository) {
	const pending: Array<(bundle: BoardBundle) => void> = [];
	repository.read = () => new Promise((resolve) => { pending.push(resolve); });
	return {
		count: () => pending.length,
		release(index: number, bundle: BoardBundle) {
			assert.ok(pending[index], `Board read ${index} has not started.`);
			pending[index](bundle);
		},
	};
}

function startupBundle(base: BoardBundle, title: string): BoardBundle {
	return {
		...base,
		boardSource: base.boardSource.replace('<!-- empty -->', card({ id: 'AO-001', title, area: 'meta' })),
	};
}

suite('Extension Test Suite', function () {
	this.timeout(30_000);

	suiteSetup(async () => {
		const extension = vscode.extensions.getExtension('ricky-g.ledgerboard');
		assert.ok(extension, 'LedgerBoard extension was not discovered by the test host.');
		await extension.activate();
	});

	test('registers the public command surface', async () => {
		const commands = await vscode.commands.getCommands(true);
		assert.ok(commands.includes('ledgerBoard.initializeBoard'));
		assert.ok(commands.includes('ledgerBoard.openBoard'));
		assert.ok(commands.includes('ledgerBoard.addOutcome'));
		assert.ok(commands.includes('ledgerBoard.validateBoard'));
		assert.ok(commands.includes('ledgerBoard.normalizeBoard'));
		assert.ok(commands.includes('ledgerBoard.repairBoard'));
		assert.ok(commands.includes('ledgerBoard.restoreRepairBackup'));
		assert.ok(commands.includes('ledgerBoard.openStandard'));
		assert.ok(commands.includes('ledgerBoard.openDiagrams'));
	});

	test('VS Code repair details use codes and never offer repair for manual-only problems', () => {
		const base = boardModel.createDraftBundle();
		const missing = { ...base, boardSource: base.boardSource.replace('<!-- empty -->', card({ id: 'AO-001', title: 'Missing', area: 'missing' })) };
		const duplicate = { ...base, boardSource: base.boardSource.replace('<!-- empty -->', [card({ id: 'AO-001', title: 'First', area: 'general' }), card({ id: 'AO-001', title: 'Second', area: 'general' })].join('\n\n')) };
		const history = { ...base, historySource: `${base.historySource}    {broken}\n` };
		const formatting = { ...base, boardSource: base.boardSource.replace('<!-- empty -->', [card({ id: 'AO-001', title: 'First', area: 'general' }), card({ id: 'AO-002', title: 'Second', area: 'general' })].join('\n')) };
		const many = { ...base, boardSource: base.boardSource.replace('<!-- empty -->', `${card({ id: 'AO-001', title: 'Many', area: 'general' })}\n    - **Description:** First\n    - **Description:** Second\n    - **Assignee:** jordan-lee\n    - **Assignee:** jordan-lee`) };
		for (const [bundle, expected] of [[missing, ['See the repair']], [duplicate, []], [history, []], [formatting, ['See the repair']], [many, ['Show all problems']]] as const) {
			const steps = boardModel.planBundleRepair(bundle.boardSource, bundle.configSource, bundle.historySource);
			assert.deepEqual(repairActions({ canRepair: true }, bundle), expected);
			for (const step of [...steps.repairs, ...steps.remainingIssues]) {
				const detail = describeRepairSteps([{ ...step, diagnosis: 'An unrelated diagnosis', proposedFix: 'An unrelated fix' }], bundle, steps.repairs.includes(step));
				assert.ok(detail);
				assert.doesNotMatch(detail, /An unrelated/);
			}
		}
		const manyPlan = boardModel.planBundleRepair(many.boardSource, many.configSource, many.historySource);
		assert.equal(manyPlan.remainingIssues.length, 2);
		assert.match(describeRepairSteps(manyPlan.remainingIssues, many), /AO-001 has two descriptions/);
		assert.match(describeRepairSteps(manyPlan.remainingIssues, many), /AO-001 has two people listed/);
		assert.deepEqual(repairActions({ canRepair: false }, formatting), []);
		assert.deepEqual(repairActions({ canRepair: true }), []);
		assert.equal(lowerFirst('Another line'), 'another line');
		assert.equal(lowerFirst('BOARD.md is ready'), 'BOARD.md is ready');
		assert.equal(lowerFirst('KANBAN-HISTORY.md is ready'), 'KANBAN-HISTORY.md is ready');
		assert.equal(lowerFirst('AO-001 is ready'), 'AO-001 is ready');
		assert.equal(lowerFirst('LedgerBoard is ready'), 'LedgerBoard is ready');
		assert.equal(lowerFirst(''), '');
		for (const code of boardModel.repairStepCodes()) {
			const detail = describeRepairSteps([{ fileName: BOARD_FILE, line: null, diagnosis: 'An unrelated diagnosis', proposedFix: 'An unrelated fix', code }], base, true);
			assert.ok(detail.startsWith('BOARD.md: '), code);
			assert.doesNotMatch(detail, /An unrelated/, code);
			assert.ok(detail.length > 'BOARD.md: '.length, code);
		}
	});

	test('startup profiling is disabled by default and records timing without board content', () => {
		const lines: string[] = [];
		let now = 100;
		const profile = new StartupProfile({ enabled: true, now: () => now, write: (line) => lines.push(line) });
		profile.begin('open-board');
		now = 123.4;
		profile.mark('data-read');
		assert.deepEqual(lines, ['open-board: 0.0ms', 'data-read: 23.4ms']);
		assert.equal(profile.stamp('<body data-board-cloud="true">'), '<body data-ledgerboard-profile="true" data-board-cloud="true">');
		const disabled = new StartupProfile({ enabled: false, write: (line) => lines.push(line) });
		disabled.begin('disabled');
		disabled.mark('disabled');
		assert.equal(disabled.stamp('<body data-board-cloud="true">'), '<body data-board-cloud="true">');
		assert.equal(lines.length, 2);
	});

	test('a broken board keeps its source and opens only its own files in VS Code', async () => {
		await withWorkspace('board-trouble-host', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const bundle = await repository.readFromDisk();
			const boardSource = bundle.boardSource.replace('<!-- empty -->', card({ id: 'AO-001', title: 'Broken ticket', area: 'missing-label' }));
			await vscode.workspace.fs.writeFile(repository.uri(BOARD_FILE), new TextEncoder().encode(boardSource));
			const panel = Reflect.construct(BoardPanel, [boardPanelContext(), undefined]) as BoardPanel;
			const handle = Reflect.get(panel, 'handleMessage').bind(panel);
			// The real webview may send ready while this test drives host messages itself.
			Reflect.set(panel, 'handleMessage', () => Promise.resolve());
			const messages: Array<Record<string, unknown>> = [];
			const notices: string[] = [];
			Reflect.set(panel, 'postBoardMessage', (message: Record<string, unknown>) => {
				messages.push(message);
				return Promise.resolve(true);
			});
			Reflect.set(panel, 'notifyLoadError', (error: unknown) => { notices.push(String(error)); });
			try {
				let failure: unknown;
				try { await panel.setRepository(repository); } catch (error) { failure = error; }
				assert.ok(failure instanceof Error);
				assert.match(failure.message, /Missing label configuration: missing-label/);
				assert.equal(Reflect.get(failure, 'boardSource'), boardSource);
				await Reflect.get(panel, 'postLoadError').call(panel, failure);
				const message = messages.find((value) => value.type === 'loadError');
				assert.ok(message);
				assert.equal(message.fileName, BOARD_FILE);
				assert.equal(message.folderName, repository.name);
				assert.equal(message.ticketId, 'AO-001');
				assert.equal(message.reference, 'missing-label');
				assert.equal(message.boardSource, boardSource);
				assert.equal(message.configSource, bundle.configSource);
				assert.equal(message.historySource, bundle.historySource);

				Reflect.set(panel, 'repository', repository);
				await handle({ type: 'reload' });
				assert.deepEqual(notices, []);
				Reflect.set(panel, 'postBoardMessage', (message: Record<string, unknown>) => {
					messages.push(message);
					return Promise.resolve(false);
				});
				await handle({ type: 'reload' });
				assert.equal(notices.length, 1);
				assert.match(notices[0], /Missing label configuration: missing-label/);
				await handle({ type: 'openBoardFile', fileName: CONFIG_FILE, line: 3 });
				assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), repository.uri(CONFIG_FILE).toString());
				assert.equal(vscode.window.activeTextEditor?.selection.active.line, 2);
				await handle({ type: 'openBoardFile', fileName: '../outside.md' });
				assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), repository.uri(BOARD_FILE).toString());
			} finally {
				panel.dispose();
			}
		});
	});

	test('reopening a board reads current files and validates only once for the first action', async () => {
		await withWorkspace('cold-first-use', async (root) => {
			const extension = vscode.extensions.getExtension('ricky-g.ledgerboard');
			assert.ok(extension);
			const context = {
				extensionUri: extension.extensionUri,
				extension: { packageJSON: extension.packageJSON },
				extensionMode: vscode.ExtensionMode.Test,
			} as unknown as vscode.ExtensionContext;
			const repository = new BoardRepository(root);
			await repository.initialize();
			const initialValidate = repository.validate.bind(repository);
			let initialValidations = 0;
			repository.validate = (bundle) => {
				initialValidations += 1;
				return initialValidate(bundle);
			};
			const panel = BoardPanel.show(context, repository);
			try {
				await waitForDiagramEvent(() => Reflect.get(panel, 'ready') === true && initialValidations > 0,
					'The first board webview did not load its current bundle.');
				assert.equal(initialValidations, 1, 'The first board load must validate the current bundle once.');
				const base = await repository.readFromDisk();
				const source = base.boardSource.replace('<!-- empty -->', card({ id: 'AO-001', title: 'Current disk ticket', area: 'meta' }));
				const document = await vscode.workspace.openTextDocument(repository.uri(BOARD_FILE));
				await vscode.workspace.fs.writeFile(repository.uri(BOARD_FILE), new TextEncoder().encode(source));
				assert.equal(document.isDirty, false);

				const reopened = new BoardRepository(root);
				const validate = reopened.validate.bind(reopened);
				const validated: BoardBundle[] = [];
				reopened.validate = (bundle) => {
					validated.push(bundle);
					return validate(bundle);
				};
				await panel.setRepository(reopened);
				assert.equal(validated.length, 1, 'The same current bundle must not be validated twice before it is posted.');
				assert.match(validated[0].boardSource, /Current disk ticket/);
			} finally {
				panel.dispose();
			}
		});
	});

	test('a first ticket request waits for an in-flight board read instead of using the previous bundle', async () => {
		await withWorkspace('cold-ticket-race', async (root) => {
			const extension = vscode.extensions.getExtension('ricky-g.ledgerboard');
			assert.ok(extension);
			const context = {
				extensionUri: extension.extensionUri,
				extension: { packageJSON: extension.packageJSON },
				extensionMode: vscode.ExtensionMode.Test,
			} as unknown as vscode.ExtensionContext;
			const repository = new BoardRepository(root);
			await repository.initialize();
			const panel = BoardPanel.show(context, repository);
			try {
				await waitForDiagramEvent(() => Reflect.get(panel, 'ready') === true, 'The first board webview did not become ready.');
				const base = await repository.readFromDisk();
				const reopened = new BoardRepository(root);
				let release: (() => void) | undefined;
				reopened.read = () => new Promise((resolve) => { release = () => resolve(base); });
				const refresh = panel.setRepository(reopened);
				await waitForDiagramEvent(() => Boolean(release), 'The board refresh did not start.');
				panel.openNewCard();
				assert.equal(Reflect.get(panel, 'openNewCardWhenReady'), true, 'The ticket request must wait for current board data.');
				release?.();
				await refresh;
				assert.equal(Reflect.get(panel, 'openNewCardWhenReady'), false, 'The queued ticket request must be released after loading.');
			} finally {
				panel.dispose();
			}
		});
	});

	test('a superseded same-root read cannot post stale data or release a queued ticket', async () => {
		await withWorkspace('cold-same-root-race', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const panel = BoardPanel.show(boardPanelContext(), repository);
			try {
				await waitForDiagramEvent(() => Reflect.get(panel, 'boardLoaded') === true, 'The initial board did not load.');
				const base = await repository.readFromDisk();
				const messages = captureBoardMessages(panel);
				const older = new BoardRepository(root);
				const newer = new BoardRepository(root);
				const olderReads = controlBoardReads(older);
				const newerReads = controlBoardReads(newer);
				const oldRequest = panel.setRepository(older);
				await waitForDiagramEvent(() => olderReads.count() === 1, 'The older board read did not start.');
				panel.openNewCard();
				const newRequest = panel.setRepository(newer);
				await waitForDiagramEvent(() => newerReads.count() === 1, 'The newer board read did not start.');
				newerReads.release(0, startupBundle(base, 'Newest same-root ticket'));
				await newRequest;
				assert.deepEqual(messages.map(({ type }) => type), ['load', 'openNewCard']);
				assert.match(messages[0].bundle?.boardSource ?? '', /Newest same-root ticket/);
				olderReads.release(0, startupBundle(base, 'Superseded same-root ticket'));
				await oldRequest;
				assert.deepEqual(messages.map(({ type }) => type), ['load', 'openNewCard']);
				assert.equal(Reflect.get(panel, 'openNewCardWhenReady'), false);
			} finally {
				panel.dispose();
			}
		});
	});

	test('a ready refresh uses the newest selected repository and ignores an older selection', async () => {
		await withWorkspace('cold-selection-race', async (root) => {
			const olderRoot = vscode.Uri.joinPath(root, 'older');
			const newerRoot = vscode.Uri.joinPath(root, 'newer');
			await vscode.workspace.fs.createDirectory(olderRoot);
			await vscode.workspace.fs.createDirectory(newerRoot);
			const repository = new BoardRepository(root);
			const older = new BoardRepository(olderRoot);
			const newer = new BoardRepository(newerRoot);
			await Promise.all([repository.initialize(), older.initialize(), newer.initialize()]);
			const base = await repository.readFromDisk();
			const panel = BoardPanel.show(boardPanelContext(), repository);
			try {
				await waitForDiagramEvent(() => Reflect.get(panel, 'boardLoaded') === true, 'The initial board did not load.');
				const messages = captureBoardMessages(panel);
				const olderReads = controlBoardReads(older);
				const newerReads = controlBoardReads(newer);
				const oldRequest = panel.setRepository(older);
				await waitForDiagramEvent(() => olderReads.count() === 1, 'The older selection did not start.');
				const newRequest = panel.setRepository(newer);
				await waitForDiagramEvent(() => newerReads.count() === 1, 'The newer selection did not start.');
				panel.openNewCard();
				const refresh = BoardPanel.refreshAfterMaintenance();
				await waitForDiagramEvent(() => newerReads.count() === 2, 'The ready refresh did not read the newest selection.');
				olderReads.release(0, startupBundle(base, 'Old repository ticket'));
				await oldRequest;
				newerReads.release(0, startupBundle(base, 'Superseded selection ticket'));
				await newRequest;
				assert.equal(messages.length, 0, 'Superseded reads must not post or release the ticket.');
				newerReads.release(1, startupBundle(base, 'Current repository ticket'));
				await refresh;
				assert.deepEqual(messages.map(({ type }) => type), ['load', 'openNewCard']);
				assert.match(messages[0].bundle?.boardSource ?? '', /Current repository ticket/);
			} finally {
				panel.dispose();
			}
		});
	});

	test('a ticket requested during a refresh waits for that refresh and posts current data first', async () => {
		await withWorkspace('cold-refresh-race', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const panel = BoardPanel.show(boardPanelContext(), repository);
			try {
				await waitForDiagramEvent(() => Reflect.get(panel, 'boardLoaded') === true, 'The initial board did not load.');
				const base = await repository.readFromDisk();
				const messages = captureBoardMessages(panel);
				const reads = controlBoardReads(repository);
				const refresh = BoardPanel.refreshAfterMaintenance();
				await waitForDiagramEvent(() => reads.count() === 1, 'The refresh did not start.');
				panel.openNewCard();
				assert.equal(Reflect.get(panel, 'boardLoaded'), false, 'A refresh must clear board readiness.');
				assert.equal(Reflect.get(panel, 'openNewCardWhenReady'), true, 'A ticket must wait for the refresh.');
				assert.equal(messages.length, 0);
				reads.release(0, startupBundle(base, 'Refreshed current ticket'));
				await refresh;
				assert.deepEqual(messages.map(({ type }) => type), ['load', 'openNewCard']);
				assert.match(messages[0].bundle?.boardSource ?? '', /Refreshed current ticket/);
			} finally {
				panel.dispose();
			}
		});
	});

	test('diagram OneDrive requests have a separate, disposable host connection and never receive board sources', async () => {
		const { createOneDriveDiagramSession } = require('../../src/webview/diagram-onedrive-versions.js') as {
			createOneDriveDiagramSession(options: { readDiagram(source: string): unknown; connect: ConnectDiagramOneDrive }): DiagramOneDriveSession;
		};
		const { readDiagram, writeDiagram } = await import('../../src/webview/diagram-codec.mjs' as string);
		const { checkoutDiagram } = require('../../test/fixtures/diagram-fixtures.js');
		const files = new Map<string, DiagramOneDriveItem & { bytes: Uint8Array }>();
		const session = createOneDriveDiagramSession({
			readDiagram,
			connect: async ({ signal }) => ({
				find: async (name) => files.get(name) ?? null,
				list: async () => [...files.values()],
				read: async (item) => {
					const file = files.get(item.name);
					assert.ok(file, 'Expected a written version to verify');
					return file.bytes;
				},
				upload: async (name, bytes) => {
					signal.throwIfAborted();
					assert.ok(!files.has(name), 'Versions must not be overwritten');
					files.set(name, { id: 'app-item', name, eTag: '"1"', bytes });
				},
				disconnect: async () => {assert.equal(signal.aborted, true);},
			}),
		});
		const replies: Record<string, unknown>[] = [];
		const post = async (reply: Record<string, unknown>) => {
			replies.push(reply);
			return true;
		};
		const source: string = writeDiagram(checkoutDiagram());
		const payload = { source, requestId: 'diagram-1', boardSource: '# Board must stay local' };
		const disabled = new DiagramOneDriveHost();
		await disabled.handle({ ...payload, type: 'diagramOneDriveStatus' }, post);
		assert.equal(replies.at(-1)?.available, false);
		const host = new DiagramOneDriveHost(session);
		assert.equal(await host.handle({ ...payload, type: 'diagramSave' }, post), false);
		await host.handle({ ...payload, type: 'diagramOneDriveConnect' }, post);
		await host.handle({ ...payload, type: 'diagramOneDriveSave' }, post);
		assert.equal(replies.at(-1)?.ok, true, String(replies.at(-1)?.message));
		assert.equal(replies.at(-1)?.type, 'diagramResult');
		assert.equal(replies.at(-1)?.requestId, payload.requestId);
		assert.deepEqual([...files.values()].map(({ bytes }) => new TextDecoder().decode(bytes)), [source]);
		await host.dispose();
		const count = replies.length;
		await host.handle({ ...payload, type: 'diagramOneDriveSave' }, post);
		assert.equal(replies.length, count);
		assert.equal(files.size, 1);
	});

	test('repository diagnostics and normalization preserve history', async () => {
		const root = vscode.Uri.file(path.join(os.tmpdir(), `ledgerboard-normalize-${Date.now()}`));
		await vscode.workspace.fs.createDirectory(root);
		try {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const adjacentCards = base.boardSource.replace(
				'<!-- empty -->',
				'- [ ] AO-001 — First ticket · P1 · area:meta\n'
					+ '    - **Description:** First description.\n'
					+ '- [ ] AO-002 — Second ticket · P2 · area:meta\n'
					+ '    - **Description:** Second description.',
			);
			const boardDocument = await vscode.workspace.openTextDocument(repository.uri(BOARD_FILE));
			const edit = new vscode.WorkspaceEdit();
			edit.replace(
				boardDocument.uri,
				new vscode.Range(boardDocument.positionAt(0), boardDocument.positionAt(boardDocument.getText().length)),
				adjacentCards,
			);
			assert.equal(await vscode.workspace.applyEdit(edit), true);
			assert.equal(await boardDocument.save(), true);
			const invalid = await repository.read();

			assert.throws(
				() => repository.validate(invalid),
				/Cards AO-001 and AO-002 must be separated by exactly one blank physical line/,
			);
			const result = await repository.normalizeBoard(invalid.boardSource);
			const normalized = await repository.read();
			assert.equal(result.changed, true);
			assert.equal(normalized.historySource, invalid.historySource);
			assert.doesNotThrow(() => repository.validate(normalized));
			assert.match(normalized.boardSource, /First description\.\n\n- \[ \] AO-002/);

			await assert.rejects(
				repository.normalizeBoard(invalid.boardSource),
				/changed outside LedgerBoard/,
			);
		} finally {
			await removeFixture(root);
		}
	});

	test('repository normalization retains multiline descriptions', async () => {
		const root = vscode.Uri.file(path.join(os.tmpdir(), `ledgerboard-multiline-${Date.now()}`));
		await vscode.workspace.fs.createDirectory(root);
		try {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const multiline = base.boardSource.replace(
				'<!-- empty -->',
				'- [ ] AO-001 — First ticket · P1 · area:meta\n'
					+ '    - **Description:** First line.\n'
					+ '      Second physical line.',
			);
			const boardDocument = await vscode.workspace.openTextDocument(repository.uri(BOARD_FILE));
			const edit = new vscode.WorkspaceEdit();
			edit.replace(
				boardDocument.uri,
				new vscode.Range(boardDocument.positionAt(0), boardDocument.positionAt(boardDocument.getText().length)),
				multiline,
			);
			assert.equal(await vscode.workspace.applyEdit(edit), true);
			assert.equal(await boardDocument.save(), true);

			const result = await repository.normalizeBoard(multiline);
			const normalized = await repository.read();
			assert.equal(result.changed, false);
			assert.equal(normalized.boardSource, multiline);
			assert.doesNotThrow(() => repository.validate(normalized));
		} finally {
			await removeFixture(root);
		}
	});

	test('repairs missing directories only after previewing and restores the original bundle from backup', async () => {
		await withWorkspace('repair-backup', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const initial = await repository.read();
			const invalidBoard = initial.boardSource.replace(
				'<!-- empty -->',
				'- [ ] AO-001 — Repaired ticket · P2 · area:missing-label\n'
					+ '    - **Assignee:** missing-person',
			);
			const boardDocument = await vscode.workspace.openTextDocument(repository.uri(BOARD_FILE));
			const edit = new vscode.WorkspaceEdit();
			edit.replace(
				boardDocument.uri,
				new vscode.Range(boardDocument.positionAt(0), boardDocument.positionAt(boardDocument.getText().length)),
				invalidBoard,
			);
			assert.equal(await vscode.workspace.applyEdit(edit), true);
			assert.equal(await boardDocument.save(), true);
			const invalid = await repository.read();

			assert.throws(() => repository.validate(invalid), /Missing label configuration: missing-label/);
			assert.equal(await repository.hasRepairBackup(), false);
			const preview = await repository.previewRepair();
			assert.equal(preview.canApply, true);
			assert.equal(preview.repairs.length, 2);
			assert.equal(preview.repaired.boardSource, invalid.boardSource);
			assert.equal((await repository.readFromDisk()).configSource, invalid.configSource);

			const result = await repository.applyRepair(preview);
			assert.deepEqual(result.changedFiles, [CONFIG_FILE]);
			assert.equal(result.backupFile, '.ledgerboard-repair-backup.json');
			const repaired = await repository.read();
			assert.doesNotThrow(() => repository.validate(repaired));
			assert.match(repaired.configSource, /"id": "missing-label"/);
			assert.equal(repaired.historySource, invalid.historySource);

			const backup = await repository.readRepairBackup();
			assert.deepEqual(backup, invalid);
			assert.equal(await repository.hasRepairBackup(), true);
			await repository.restoreLatestRepairBackup();
			assert.deepEqual(await repository.readFromDisk(), invalid);
		});
	});

	test('previews and restores a bundle format migration with a configuration backup', async () => {
		await withWorkspace('format-migration', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const initial = await repository.read();
			const configDocument = await vscode.workspace.openTextDocument(repository.uri(CONFIG_FILE));
			const edit = new vscode.WorkspaceEdit();
			edit.replace(
				configDocument.uri,
				new vscode.Range(configDocument.positionAt(0), configDocument.positionAt(configDocument.getText().length)),
				LEGACY_CONFIG,
			);
			assert.equal(await vscode.workspace.applyEdit(edit), true);
			assert.equal(await configDocument.save(), true);
			const legacy = await repository.read();

			assert.equal(repository.validate(legacy).requiresMigration, true);
			await assert.rejects(
				repository.stageSave({
					base: legacy,
					nextBoardSource: legacy.boardSource,
					nextConfigSource: legacy.configSource,
					saveBoard: false,
					saveConfig: true,
				}),
				/older version and must be updated/,
			);
			const preview = await repository.previewRepair();
			assert.equal(preview.canApply, true);
			assert.ok(preview.repairs.some((step) => step.fileName === CONFIG_FILE));
			assert.equal(preview.repaired.boardSource, legacy.boardSource);
			assert.equal(preview.repaired.historySource, legacy.historySource);
			assert.deepEqual(await repository.readFromDisk(), legacy);

			const originalValidate = repository.validate.bind(repository);
			let validationCalls = 0;
			repository.validate = (bundle) => {
				const validation = originalValidate(bundle);
				validationCalls += 1;
				if (validationCalls === 2) {
					throw new Error('Post-write validation fixture failed.');
				}
				return validation;
			};
			await assert.rejects(
				repository.applyRepair(preview),
				/Post-write validation fixture failed/,
			);
			assert.equal(validationCalls, 2);
			assert.deepEqual(await repository.readFromDisk(), legacy);
			repository.validate = originalValidate;

			const result = await repository.applyRepair(preview);
			assert.deepEqual(result.changedFiles, [CONFIG_FILE]);
			assert.equal(result.validation.bundleVersion, 1);
			assert.equal(result.validation.requiresMigration, false);
			const migrated = await repository.readFromDisk();
			assert.equal(boardModel.parseConfig(migrated.configSource).version, 1);
			assert.equal(migrated.boardSource, legacy.boardSource);
			assert.equal(migrated.historySource, legacy.historySource);
			assert.deepEqual(await repository.readRepairBackup(), legacy);

			await repository.restoreLatestRepairBackup();
			assert.deepEqual(await repository.readFromDisk(), legacy);
		});
	});

	test('creates a label, preserves an external config edit, and retries from a reloaded base', async () => {
		const root = vscode.Uri.file(path.join(os.tmpdir(), `ledgerboard-${Date.now()}`));
		await vscode.workspace.fs.createDirectory(root);
		try {
			const repository = new BoardRepository(root);
			const started = performance.now();
			const initialized = await repository.initialize();
			const initializationMs = performance.now() - started;
			assert.deepEqual(initialized.created.sort(), ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md'].sort());
			assert.ok(initializationMs < 5_000, `Initialization took ${Math.round(initializationMs)}ms; budget is 5000ms.`);

			const base = await repository.read();
			const validation = repository.validate(base);
			assert.equal(validation.cardCount, 0);
			assert.equal(validation.config.entities.length, 1);
			assert.equal(validation.config.people.length, 0);

			const withLabel = (source: string, id: string, name: string): string => {
				const config = boardModel.parseConfig(source);
				config.entities.push({ id, name, color: '#7257b5' });
				return boardModel.serializeConfig(source, config);
			};
			const createdConfigSource = withLabel(base.configSource, 'release', 'Release');
			const created = await saveReviewed(repository, {
				base,
				nextBoardSource: base.boardSource,
				nextConfigSource: createdConfigSource,
				saveBoard: false,
				saveConfig: true,
			});
			assert.equal(boardModel.parseConfig(created.configSource).entities.at(-1)?.id, 'release');

			const externalConfigSource = withLabel(created.configSource, 'external', 'External edit');
			const configDocument = await vscode.workspace.openTextDocument(repository.uri(CONFIG_FILE));
			const edit = new vscode.WorkspaceEdit();
			edit.replace(
				configDocument.uri,
				new vscode.Range(configDocument.positionAt(0), configDocument.positionAt(configDocument.getText().length)),
				externalConfigSource,
			);
			assert.equal(await vscode.workspace.applyEdit(edit), true);
			assert.equal(await configDocument.save(), true);

			await assert.rejects(
				repository.save({
					base: created,
					nextBoardSource: created.boardSource,
					nextConfigSource: withLabel(created.configSource, 'incident', 'Incident'),
					saveBoard: false,
					saveConfig: true,
				}),
				/does not support the "unreviewed save"/,
			);
			const staged = await repository.stageSave({
				base: created,
				nextBoardSource: created.boardSource,
				nextConfigSource: withLabel(created.configSource, 'incident', 'Incident'),
				saveBoard: false,
				saveConfig: true,
			});
			assert.equal(staged.current.configSource, externalConfigSource);
			assert.equal((await repository.readFromDisk()).configSource, externalConfigSource);

			const reloaded = await repository.read();
			const retried = await saveReviewed(repository, {
				base: reloaded,
				nextBoardSource: reloaded.boardSource,
				nextConfigSource: withLabel(reloaded.configSource, 'incident', 'Incident'),
				saveBoard: false,
				saveConfig: true,
			});
			assert.deepEqual(
				boardModel.parseConfig(retried.configSource).entities.map((entity) => entity.id),
				['meta', 'release', 'external', 'incident'],
			);
			assert.doesNotThrow(() => repository.validate(retried));
		} finally {
			await removeFixture(root);
		}
	});

	test('cancellation does not replace the latest reviewed save with a stale stage', async () => {
		await withWorkspace('cancelled-stage', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const validConfig = boardModel.parseConfig(base.configSource);
			validConfig.workspace.name = 'Current reviewed name';
			const validStage = await repository.stageSave({
				base,
				nextBoardSource: base.boardSource,
				nextConfigSource: boardModel.serializeConfig(base.configSource, validConfig),
				saveBoard: false,
				saveConfig: true,
			});

			const staleConfig = boardModel.parseConfig(base.configSource);
			staleConfig.workspace.name = 'Cancelled stale name';
			const staleRequest = {
				base,
				nextBoardSource: base.boardSource,
				nextConfigSource: boardModel.serializeConfig(base.configSource, staleConfig),
				saveBoard: false,
				saveConfig: true,
			};
			const originalRead = repository.read.bind(repository);
			let releaseRead!: () => void;
			let markReadStarted!: () => void;
			const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
			const readStarted = new Promise<void>((resolve) => { markReadStarted = resolve; });
			repository.read = async () => {
				const bundle = await originalRead();
				markReadStarted();
				await readGate;
				return bundle;
			};
			const controller = new AbortController();
			const staleStage = repository.stageSave(staleRequest, { signal: controller.signal });
			await readStarted;
			controller.abort();
			releaseRead();
			await assert.rejects(staleStage, (error) => error instanceof Error && error.name === 'AbortError');
			repository.read = originalRead;

			const saved = await repository.saveReviewed(validStage.operationId);
			assert.equal(boardModel.parseConfig(saved.configSource).workspace.name, 'Current reviewed name');
		});
	});

	test('self-write tracking suppresses delayed config notifications without hiding conflicts', () => {
		const tracker = new OwnWriteTracker();
		const internalSource = '# Config\n\n```json\n{"version":1}\n```\n';
		const externalSource = '# Config\n\n```json\n{"version":2}\n```\n';
		tracker.remember(new Map([[CONFIG_FILE, internalSource]]));

		assert.equal(tracker.matches(CONFIG_FILE, internalSource), true);
		assert.equal(
			tracker.matches(CONFIG_FILE, internalSource),
			true,
			'Duplicate watcher events for a LedgerBoard save must stay suppressed.',
		);
		assert.equal(tracker.matches(CONFIG_FILE, externalSource), false);
		assert.equal(tracker.isTracking(CONFIG_FILE), false);
	});

	test('persists assignment and unassignment history', async () => {
		const root = vscode.Uri.file(path.join(os.tmpdir(), `ledgerboard-assignment-${Date.now()}`));
		await vscode.workspace.fs.createDirectory(root);
		try {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const config = boardModel.parseConfig(base.configSource);
			config.people.push({ id: 'alex-smith', name: 'Alex Smith', color: '#7257b5' });
			const assignedBoardSource = base.boardSource.replace(
				'<!-- empty -->',
				'- [ ] AO-001 — Prepare review · P2 · area:meta\n'
					+ '    - **Assignee:** alex-smith',
			);
			const assigned = await saveReviewed(repository, {
				base,
				nextBoardSource: assignedBoardSource,
				nextConfigSource: boardModel.serializeConfig(base.configSource, config),
				saveBoard: true,
				saveConfig: true,
			});
			assert.equal(assigned.events[0].assignee, 'alex-smith');

			const board = boardModel.parseBoard(assigned.boardSource);
			board.columns[0].cards[0].detailValues.assignee = '';
			const unassigned = await saveReviewed(repository, {
				base: assigned,
				nextBoardSource: boardModel.serializeBoard(board),
				nextConfigSource: assigned.configSource,
				saveBoard: true,
				saveConfig: false,
			});
			const history = boardModel.parseHistory(unassigned.historySource).events;
			assert.equal(history.at(-1)?.previousAssignee, 'alex-smith');
			assert.equal(history.at(-1)?.assignee, null);
		} finally {
			await removeFixture(root);
		}
	});

	test('persists a duplicated card with its creation source', async () => {
		await withWorkspace('duplicate-history', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const created = await saveReviewed(repository, {
				base,
				nextBoardSource: base.boardSource.replace(
					'<!-- empty -->',
					'- [ ] AO-001 — Prepare the release · P1 · area:meta\n'
						+ '    - **Description:** Collect final approval evidence.',
				),
				nextConfigSource: base.configSource,
				saveBoard: true,
				saveConfig: false,
			});
			const board = boardModel.parseBoard(created.boardSource);
			const duplicate = boardModel.duplicateCard(
				board,
				'AO-001',
				boardModel.parseHistory(created.historySource).events,
			);

			const saved = await saveReviewed(repository, {
				base: created,
				nextBoardSource: boardModel.serializeBoard(board),
				nextConfigSource: created.configSource,
				saveBoard: true,
				saveConfig: false,
				duplicateSources: { [duplicate.id]: 'AO-001' },
			});

			assert.equal(saved.events.length, 1);
			assert.equal(saved.events[0].event, 'created');
			assert.equal(saved.events[0].duplicatedFrom, 'AO-001');
			assert.equal(saved.events[0].card, duplicate.id);
			assert.equal(boardModel.parseHistory(saved.historySource).events.at(-1)?.duplicatedFrom, 'AO-001');
		});
	});

	test('persists same-column ticket reorders through the workspace save path', async () => {
		await withWorkspace('ticket-order-history', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const empty = await repository.read();
			const base = await saveReviewed(repository, {
				base: empty,
				nextBoardSource: empty.boardSource.replace('<!-- empty -->', [
					card({ id: 'AO-001', title: 'First', area: 'meta' }),
					card({ id: 'AO-002', title: 'Second', area: 'meta' }),
				].join('\n\n')),
				nextConfigSource: empty.configSource,
				saveBoard: true,
				saveConfig: false,
			});
			for (const [index, expected] of [[0, ['AO-002', 'AO-001']], [2, ['AO-001', 'AO-002']]] as const) {
				const board = boardModel.parseBoard((await repository.read()).boardSource);
				boardModel.moveCard(board, 'AO-002', 'inbox', index);
				const current = await repository.read();
				const staged = await repository.stageSave({
					base: current,
					nextBoardSource: boardModel.serializeBoard(board),
					nextConfigSource: current.configSource,
					saveBoard: true,
					saveConfig: false,
					merge: true,
					reorderedCardIds: ['AO-002'],
				});
				assert.deepEqual(staged.events.map((event) => [event.card, event.from, event.to]),
					[['AO-002', 'inbox', 'inbox']]);
				const saved = await repository.saveReviewed(staged.operationId);
				assert.deepEqual(boardModel.parseBoard(saved.boardSource).columns[0].cards.map((ticket) => ticket.id), expected);
			}
			const disk = await repository.readFromDisk();
			assert.equal(disk.historySource.startsWith(base.historySource), true);
			assert.deepEqual(boardModel.parseHistory(disk.historySource).events.filter((event) => event.event === 'moved')
				.map((event) => [event.card, event.from, event.to]), [
				['AO-002', 'inbox', 'inbox'],
				['AO-002', 'inbox', 'inbox'],
			]);
		});
	});

	test('prefers a valid workspace-root board over invalid nested bundles', async () => {
		const root = vscode.Uri.file(path.join(os.tmpdir(), `ledgerboard-discovery-${Date.now()}`));
		const nested = vscode.Uri.joinPath(root, 'reference', 'nested-board');
		await vscode.workspace.fs.createDirectory(nested);
		try {
			await new BoardRepository(root).initialize();
			const nestedRepository = new BoardRepository(nested);
			await nestedRepository.initialize();
			const nestedBundle = await nestedRepository.read();
			const invalidBoard = nestedBundle.boardSource.replace(
				'<!-- empty -->',
				'- [ ] AO-001 — Invalid nested ticket · P2 · area:missing-label',
			);
			await vscode.workspace.fs.writeFile(
				nestedRepository.uri(BOARD_FILE),
				new TextEncoder().encode(invalidBoard),
			);

			const discovery = await discoverBoardRepositories([{
				uri: root,
				name: 'Test workspace',
				index: 0,
			}]);

			assert.equal(discovery.scope, 'workspace-roots');
			assert.equal(discovery.valid.length, 1);
			assert.equal(discovery.valid[0].repository.root.toString(), root.toString());
			assert.equal(discovery.invalid.length, 0);
		} finally {
			await removeFixture(root);
		}
	});

	test('classifies separator-only invalid boards as normalizable', async () => {
		const root = vscode.Uri.file(path.join(os.tmpdir(), `ledgerboard-invalid-discovery-${Date.now()}`));
		await vscode.workspace.fs.createDirectory(root);
		try {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const bundle = await repository.readFromDisk();
			const adjacent = bundle.boardSource.replace(
				'<!-- empty -->',
				'- [ ] AO-001 — First ticket · P1 · area:meta\n'
					+ '- [ ] AO-002 — Second ticket · P2 · area:meta',
			);
			await vscode.workspace.fs.writeFile(repository.uri(BOARD_FILE), new TextEncoder().encode(adjacent));

			const discovery = await discoverBoardRepositories([{ uri: root, name: 'Invalid board', index: 0 }]);
			assert.equal(discovery.valid.length, 0);
			assert.equal(discovery.invalid.length, 1);
			assert.equal(discovery.invalid[0].canNormalize, true);
			assert.ok(discovery.invalid[0].line && discovery.invalid[0].line > 0);
			assert.match(discovery.invalid[0].message, /Cards AO-001 and AO-002/);
		} finally {
			await removeFixture(root);
		}
	});

	test('discovers twenty workspace-root boards within the performance budget', async () => {
		const parent = vscode.Uri.file(path.join(os.tmpdir(), `ledgerboard-performance-${Date.now()}`));
		await vscode.workspace.fs.createDirectory(parent);
		try {
			const folders = await Promise.all(Array.from({ length: 20 }, async (_, index) => {
				const uri = vscode.Uri.joinPath(parent, `board-${index}`);
				await vscode.workspace.fs.createDirectory(uri);
				await new BoardRepository(uri).initialize();
				return { uri, name: `Board ${index}`, index };
			}));
			const started = performance.now();
			const discovery = await discoverBoardRepositories(folders);
			const durationMs = performance.now() - started;

			assert.equal(discovery.valid.length, 20);
			assert.equal(discovery.invalid.length, 0);
			assert.ok(durationMs < 5_000, `Discovery took ${Math.round(durationMs)}ms; budget is 5000ms.`);
		} finally {
			await removeFixture(parent);
		}
	});

	test('every contributed command is registered by activation', async () => {
		const extension = vscode.extensions.getExtension('ricky-g.ledgerboard');
		assert.ok(extension);
		const contributed: Array<{ command: string }> = extension.packageJSON.contributes.commands;
		const registered = new Set(await vscode.commands.getCommands(true));
		const missing = contributed
			.map((entry) => entry.command)
			.filter((command) => !registered.has(command));
		assert.deepEqual(missing, [], `Commands declared but never registered: ${missing}`);
	});

	test('Open Diagrams opens a diagram file in the panel without a board or any board files', async () => {
		await withWorkspace('open-diagrams', async (root) => {
			const extension = vscode.extensions.getExtension('ricky-g.ledgerboard');
			assert.ok(extension);
			const sample = vscode.Uri.joinPath(extension.extensionUri, 'docs', 'diagrams', 'checkout.ledger.json');
			const target = vscode.Uri.joinPath(root, 'checkout.ledger.json');
			await vscode.workspace.fs.copy(sample, target);
			const before = await vscode.workspace.fs.readFile(target);

			const result = await vscode.commands.executeCommand('ledgerBoard.openDiagrams', target);
			assert.deepEqual(result, { name: 'checkout.ledger.json' });
			const panelIsOpen = () => vscode.window.tabGroups.all
				.flatMap((group) => group.tabs)
				.some((tab) => tab.label === 'LedgerBoard · Diagrams');
			const deadline = Date.now() + 10_000;
			while (!panelIsOpen() && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			assert.equal(panelIsOpen(), true, 'The command did not open the Diagrams panel.');
			const entries = (await vscode.workspace.fs.readDirectory(root)).map(([name]) => name).sort();
			assert.deepEqual(entries, ['checkout.ledger.json'], 'Opening a diagram must not create board files.');
			assert.deepEqual(await vscode.workspace.fs.readFile(target), before, 'Opening a diagram must not rewrite it.');
		});
	});

	test('a first ticket in a diagrams workspace initializes only the missing board files', async () => {
		await withWorkspace('diagram-first-board', async (root) => {
			const diagram = vscode.Uri.joinPath(root, 'diagrams', 'Bridge.ledgerdraw');
			await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(root, 'diagrams'));
			await vscode.workspace.fs.writeFile(diagram, Buffer.from('diagram stays'));
			const panel = Reflect.construct(BoardPanel, [boardPanelContext(), undefined]) as BoardPanel;
			Reflect.set(panel, 'diagramRoot', () => root);
			const messages = captureBoardMessages(panel);
			try {
				const handle = Reflect.get(panel, 'handleMessage').bind(panel);
				await handle({ type: 'ready' });
				await handle({ type: 'initializeDiagramBoard' });
				assert.deepEqual((await vscode.workspace.fs.readDirectory(root)).map(([name]) => name).sort(), [...BUNDLE_FILES, 'diagrams'].sort());
				assert.equal((await vscode.workspace.fs.readFile(diagram)).toString(), 'diagram stays');
				assert.equal(messages.filter((message) => message.type === 'load').length, 1);
				await handle({ type: 'initializeDiagramBoard' });
				assert.equal(messages.filter((message) => message.type === 'load').length, 1);
			} finally {
				panel.dispose();
			}
		});
	});

	test('diagram model sends exactly one approved user message and reads its text stream', async () => {
		const payload = 'Reviewed instructions\n{"request":"Add a queue"}';
		const requests = new DiagramModelRequests({
			async selectChatModels(selector) {
				assert.deepEqual(selector, { vendor: 'copilot' });
				return [{
					async sendRequest(messages, options, token) {
						assert.deepEqual(messages, [vscode.LanguageModelChatMessage.User(payload)]);
						assert.equal(options, undefined, 'No tools or extra provider options');
						assert.equal(token?.isCancellationRequested, false);
						return {
							text: (async function* () { yield '{"ops":'; yield '[]}'; })(),
							stream: (async function* () { yield new vscode.LanguageModelTextPart('Not the text stream'); })(),
						};
					},
				}];
			},
		});
		assert.deepEqual(await requests.propose('diagram-1', payload), { ok: true, source: '{"ops":[]}' });
	});

	test('cloud icon sets stay in VS Code global storage and separate native pickers skip bad pictures', async () => {
		await withWorkspace('diagram-icons-host', async (root) => {
			const globalStorageUri = vscode.Uri.joinPath(root, 'global');
			const context = { globalStorageUri };
			const replies: Record<string, unknown>[] = [];
			const panel = () => {
				const instance = Object.create(BoardPanel.prototype) as BoardPanel;
				Reflect.set(instance, 'context', context);
				Reflect.set(instance, 'panel', { webview: { postMessage: async (value: Record<string, unknown>) => { replies.push(value); return true; } } });
				return instance;
			};
			const send = async (instance: BoardPanel, message: Record<string, unknown>) => {
				await Reflect.get(instance, 'handleDiagramMessage').call(instance, message);
				return replies.at(-1);
			};
			const first = panel();
			const pack = shapePackFixture('azure-icons', { iconSet: { provider: 'azure' } });
			assert.deepEqual(await send(first, { type: 'diagramIconList', requestId: '1' }), { type: 'diagramResult', requestId: '1', ok: true, providers: [] });
			assert.deepEqual(await send(first, { type: 'diagramIconRead', requestId: 'missing', provider: 'azure' }), { type: 'diagramResult', requestId: 'missing', ok: true, pack: null });
			assert.deepEqual(await send(first, { type: 'diagramIconWrite', requestId: '2', provider: 'azure', pack }), { type: 'diagramResult', requestId: '2', ok: true });
			assert.deepEqual(await vscode.workspace.fs.readDirectory(globalStorageUri), [['azure.json', vscode.FileType.File]]);
			assert.deepEqual(JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(globalStorageUri, 'azure.json')))), pack);
			const second = panel();
			assert.deepEqual(await send(second, { type: 'diagramIconList', requestId: '3' }), { type: 'diagramResult', requestId: '3', ok: true, providers: ['azure'] });
			assert.deepEqual(await send(second, { type: 'diagramIconRead', requestId: '4', provider: 'azure' }), { type: 'diagramResult', requestId: '4', ok: true, pack });
			const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><path d="M0 0h18v18H0z"/></svg>';
			const folder = vscode.Uri.joinPath(root, 'Azure');
			const zip = vscode.Uri.joinPath(root, 'azure.zip');
			await vscode.workspace.fs.createDirectory(folder);
			await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(folder, 'Key-Vault.svg'), Buffer.from(svg));
			await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(folder, 'bad.svg'), Buffer.from([0xff]));
			await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(folder, 'large.svg'), Buffer.alloc(ICON_FILE + 1));
			await vscode.workspace.fs.writeFile(zip, makeZip([{ name: 'Icons/security/Key-Vault.svg', source: svg },
				{ name: 'Icons/security/bad.svg', source: Buffer.from([0xff]) }, { name: 'Icons/security/large.svg', source: '', size: ICON_FILE + 1 }]));
			const optionsSeen: vscode.OpenDialogOptions[] = [];
			Reflect.set(second, 'pickDiagramIcons', async (options: vscode.OpenDialogOptions) => {
				optionsSeen.push(options);
				return options.canSelectFolders ? [folder] : [zip];
			});
			const picked = await send(second, { type: 'diagramIconOpen', requestId: '5', provider: 'azure' });
			assert.equal(picked?.ok, true);
			assert.deepEqual(picked?.inputs, [
				{ provider: 'azure', files: [{ path: 'Icons/security/Key-Vault.svg', source: svg }], skipped: 2 },
			]);
			const pickedFolder = await send(second, { type: 'diagramIconOpen', requestId: '5f', provider: 'azure', folder: true });
			assert.equal(pickedFolder?.ok, true);
			assert.deepEqual(pickedFolder?.inputs, [
				{ provider: 'azure', files: [{ path: 'Azure/Key-Vault.svg', source: svg }], skipped: 2 },
			]);
			assert.deepEqual(optionsSeen, [
				{ canSelectFiles: true, canSelectFolders: false, canSelectMany: true, title: 'Add cloud icons', openLabel: 'Add icons', filters: { 'Icon ZIP': ['zip'] } },
				{ canSelectFiles: false, canSelectFolders: true, canSelectMany: true, title: 'Add cloud icons', openLabel: 'Add icons' },
			]);
			assert.deepEqual(await send(second, { type: 'diagramIconDelete', requestId: '6', provider: 'azure' }), { type: 'diagramResult', requestId: '6', ok: true });
			assert.deepEqual(await send(first, { type: 'diagramIconList', requestId: '7' }), { type: 'diagramResult', requestId: '7', ok: true, providers: [] });
			await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(globalStorageUri, 'azure.json'), Buffer.from('{'));
			const corrupt = await send(first, { type: 'diagramIconRead', requestId: 'corrupt', provider: 'azure' });
			assert.equal(corrupt?.ok, false);
			assert.match(String(corrupt?.message), /Azure icons stored on this device are unreadable/);
		});
	});

	test('diagram model can cancel discovery and streaming and discard late replies', async () => {
		type Model = Pick<vscode.LanguageModelChat, 'sendRequest'>;
		let resolveDiscovery!: (models: Model[]) => void;
		const discovering = new DiagramModelRequests({
			selectChatModels: () => new Promise(resolve => { resolveDiscovery = resolve; }),
		});
		const pending = discovering.propose('diagram-1', 'Approved');
		discovering.cancel('diagram-1');
		let sent = false;
		resolveDiscovery([{ async sendRequest() { sent = true; throw new Error('Unexpected request'); } }]);
		assert.equal(await pending, undefined);
		assert.equal(sent, false, 'Cancelled discovery must not send');

		let streamStarted!: () => void;
		let finishStream!: () => void;
		const started = new Promise<void>(resolve => { streamStarted = resolve; });
		const finish = new Promise<void>(resolve => { finishStream = resolve; });
		let token: vscode.CancellationToken | undefined;
		const streaming = new DiagramModelRequests({
			async selectChatModels() {
				return [{
					async sendRequest(_messages, _options, requestToken) {
						token = requestToken;
						return {
							text: (async function* () {
								streamStarted();
								await finish;
								yield 'late response';
							})(),
							stream: (async function* () { yield new vscode.LanguageModelTextPart('late response'); })(),
						};
					},
				}];
			},
		});
		const inFlight = streaming.propose('diagram-2', 'Approved');
		await started;
		streaming.cancel('diagram-1');
		assert.equal(token?.isCancellationRequested, false, 'A stale cancellation must not cancel a newer request');
		streaming.dispose();
		assert.equal(token?.isCancellationRequested, true);
		finishStream();
		assert.equal(await inFlight, undefined);
	});

	test('diagram model handles unavailable and blocked providers without a fallback and permits a fresh retry', async () => {
		let attempt = 0;
		const requests = new DiagramModelRequests({
			async selectChatModels() {
				if (++attempt === 1) {return [];}
				return [{
					async sendRequest() {
						if (attempt === 2) {throw vscode.LanguageModelError.Blocked('may contain the prompt');}
						return {
							text: (async function* () { yield 'x'.repeat(32 * 1024 + 1); })(),
							stream: (async function* () { yield new vscode.LanguageModelTextPart('unused'); })(),
						};
					},
				}, {
					async sendRequest() { assert.fail('An alternate model must not be used as a fallback'); },
				}];
			},
		});
		assert.equal((await requests.propose('diagram-1', 'x'.repeat(32 * 1024 + 1)))?.ok, false);
		const unavailable = await requests.propose('diagram-2', 'Approved');
		assert.ok(unavailable && !unavailable.ok);
		assert.equal(unavailable.code, 'unavailable');
		const blocked = await requests.propose('diagram-3', 'Approved again');
		assert.ok(blocked && !blocked.ok);
		assert.equal(blocked.code, 'quota');
		assert.doesNotMatch(blocked.message, /may contain the prompt/);
		const oversized = await requests.propose('diagram-4', 'New approval');
		assert.ok(oversized && !oversized.ok);
		assert.equal(oversized.code, 'invalid');
	});

	test('diagram Drive requests are disabled unless an independent host is explicitly injected', async () => {
		const request = { type: 'diagramDriveOpen', requestId: 'diagram-1', id: 'version-1', boardSource: '# Board' };
		const disabled = await diagramDriveReply(request);
		assert.equal(disabled.ok, false);
		assert.equal(disabled.available, false);
		assert.equal(disabled.requestId, request.requestId);
		const reply = await diagramDriveReply(request, {
			async handle(message) {
				assert.deepEqual(message, { type: 'diagramDriveOpen', source: undefined, id: 'version-1', otherId: undefined });
				return { ok: true, requestId: 'should-not-be-forwarded', file: { name: 'version.ledger.json', source: '{}' } };
			},
			async dispose() { return { ok: true }; },
		});
		assert.deepEqual(reply, {
			type: 'diagramResult', requestId: request.requestId, ok: true, file: { name: 'version.ledger.json', source: '{}' },
		});
	});

	test('the production diagram cloud hosts are available without a board or startup network request', async () => {
		const drive = createVsCodeDiagramDriveHost();
		const status = await drive.handle({ type: 'diagramDriveStatus' });
		assert.equal(status.available, false);
		assert.equal(status.connected, false);
		assert.equal(status.folder, null);
		const inspect = (values: Record<string, unknown>) => ({ inspect: () => ({ key: 'ledgerBoard.googleDriveBrokerUrl', ...values }) });
		assert.equal(explicitGoogleDriveBroker(inspect({ defaultValue: 'https://default.example.test' })), undefined);
		assert.equal(explicitGoogleDriveBroker(inspect({ globalValue: 'https://global.example.test' })), 'https://global.example.test');
		assert.equal(explicitGoogleDriveBroker(inspect({ workspaceFolderValue: 'https://workspace.example.test', globalValue: 'https://global.example.test' })), 'https://workspace.example.test');
		assert.equal(typeof createVsCodeDiagramOneDriveConnect(), 'function');
		assert.equal((await drive.dispose()).ok, true);
	});

	test('diagram saves re-read the file and refuse to overwrite a changed or missing file', async () => {
		await withWorkspace('diagram-stale-write', async (root) => {
			const store = new DiagramFileStore();
			const uri = vscode.Uri.joinPath(root, 'flow.ledger.json');
			const original = '{"version":1}\n';
			await vscode.workspace.fs.writeFile(uri, Buffer.from(original, 'utf8'));

			const opened = await store.open(uri);
			assert.equal(opened.name, 'flow.ledger.json');
			assert.equal(opened.source, original);
			assert.equal(store.register(uri), opened.fileId, 'One file keeps one ID.');
			assert.equal(store.uri(opened.fileId)?.toString(), uri.toString());

			const saved = await store.save(opened.fileId, original, '{"version":1,"title":"é"}\n');
			assert.equal(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)), saved.source);

			const external = '{"version":1,"title":"theirs"}\n';
			await vscode.workspace.fs.writeFile(uri, Buffer.from(external, 'utf8'));
			await assert.rejects(store.save(opened.fileId, saved.source, '{"mine":true}\n'), (error: unknown) =>
				error instanceof DiagramFileError && error.code === 'stale' && /changed outside LedgerBoard/.test(error.message));
			assert.equal(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)), external, 'A stale save must not write.');

			await vscode.workspace.fs.delete(uri);
			await assert.rejects(store.save(opened.fileId, external, '{"mine":true}\n'), (error: unknown) =>
				error instanceof DiagramFileError && error.code === 'stale' && /moved or deleted/.test(error.message));
			await assert.rejects(store.save('unknown', '', '{}'), (error: unknown) =>
				error instanceof DiagramFileError && error.code === 'error');

			const copy = vscode.Uri.joinPath(root, 'copy.ledger.json');
			const written = await store.saveAs(copy, '{"copy":true}\n');
			assert.equal(written.name, 'copy.ledger.json');
			assert.notEqual(written.fileId, opened.fileId);
			await assert.rejects(store.saveAs(copy, 'x'.repeat(DIAGRAM_BYTE_LIMIT + 1)), (error: unknown) =>
				error instanceof DiagramFileError && error.code === 'invalid');
			await assert.rejects(store.saveAs(copy, 42), (error: unknown) =>
				error instanceof DiagramFileError && error.code === 'invalid');
		});
	});

	test('diagram reads keep a byte-order mark and reject invalid UTF-8', async () => {
		await withWorkspace('diagram-encoding', async (root) => {
			const bom = vscode.Uri.joinPath(root, 'bom.ledger.json');
			await vscode.workspace.fs.writeFile(bom, new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]));
			assert.equal(await readDiagramSource(bom), '\ufeff{}', 'The shared reader must see the BOM to reject it.');

			const broken = vscode.Uri.joinPath(root, 'broken.ledger.json');
			await vscode.workspace.fs.writeFile(broken, new Uint8Array([0x7b, 0xff, 0x7d]));
			await assert.rejects(readDiagramSource(broken), (error: unknown) =>
				error instanceof DiagramFileError && error.code === 'invalid' && /not valid UTF-8/.test(error.message));
		});
	});

	test('diagram exports write separate copies but never over the linked diagram or Markdown targets', async () => {
		await withWorkspace('diagram-export', async (root) => {
			const store = new DiagramFileStore();
			const created = await store.create(root, '{"version":1}');
			const linked = store.uri(created.fileId);
			assert.ok(linked);
			await assert.rejects(store.saveAs(linked, '{"version":1,"modified":true}', created.fileId), /Choose a new file/);
			await assert.rejects(store.exportCopy(linked, 'json', '{"version":1,"modified":true}', created.fileId), /Choose a new file/);
			assert.deepEqual(await store.read(created.fileId), created);

			const note = vscode.Uri.joinPath(root, 'flow.md');
			const markdown = Buffer.from('```mermaid\nflowchart LR\nA --> B\n```\n');
			await vscode.workspace.fs.writeFile(note, markdown);

			const source = 'flowchart LR\n  A --> B\n';
			const mermaid = vscode.Uri.joinPath(root, 'flow.mmd');
			assert.deepEqual(await store.exportCopy(mermaid, 'mermaid', source, created.fileId), { name: 'flow.mmd' });
			assert.deepEqual(Buffer.from(await vscode.workspace.fs.readFile(mermaid)), Buffer.from(source));
			await assert.rejects(store.exportCopy(note, 'mermaid', source, created.fileId), /Choose a \.mmd file/);
			assert.deepEqual(Buffer.from(await vscode.workspace.fs.readFile(note)), markdown);

			const png = vscode.Uri.joinPath(root, 'flow.png');
			const payload = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXZsAAAAASUVORK5CYII=';
			assert.deepEqual(await store.exportCopy(png, 'png', payload, created.fileId), { name: 'flow.png' });
			await assert.rejects(store.exportCopy(png, 'png', 'invalid', created.fileId), /not a valid PNG/);
			assert.deepEqual(Buffer.from(await vscode.workspace.fs.readFile(png)), Buffer.from(payload, 'base64'));
		});
	});

	test('diagram gallery lists direct diagram files without opening them or touching board files', async () => {
		await withWorkspace('diagram-gallery', async (root) => {
			const store = new DiagramFileStore();
			const directory = vscode.Uri.joinPath(root, 'diagrams');
			const nested = vscode.Uri.joinPath(directory, 'nested.ledger.json');
			await vscode.workspace.fs.createDirectory(nested);
			for (const target of [
				vscode.Uri.joinPath(root, 'outside.ledger.json'),
				vscode.Uri.joinPath(directory, 'notes.json'),
				vscode.Uri.joinPath(nested, 'inside.ledger.json'),
			]) {
				await vscode.workspace.fs.writeFile(target, Buffer.from('{}'));
			}
			const raw = vscode.Uri.joinPath(directory, 'unread.ledger.json');
			await vscode.workspace.fs.writeFile(raw, Buffer.from([0xff]));
			const created = await store.create(root, '{"version":1,"tickets":["AO-001","AO-002"]}\n');
			const gallery = await store.list(root);
			assert.deepEqual(gallery.entries.map(({ name }) => name).sort(), [created.name, 'unread.ledger.json'].sort());
			assert.equal(gallery.truncated, false);
			assert.deepEqual(await store.read(created.fileId), created);
			const unread = gallery.entries.find(({ name }) => name === 'unread.ledger.json');
			assert.ok(unread);
			await assert.rejects(store.read(unread.fileId), /UTF-8/);
			assert.deepEqual((await vscode.workspace.fs.readDirectory(root)).map(([name]) => name).sort(),
				['diagrams', 'outside.ledger.json']);
		});
	});

	test('simultaneous diagram saves recheck their base after the preceding write', async () => {
		await withWorkspace('diagram-serial-write', async (root) => {
			const store = new DiagramFileStore();
			const uri = vscode.Uri.joinPath(root, 'flow.ledger.json');
			const original = await store.saveAs(uri, '{}');
			const first = store.save(original.fileId, original.source, '{"generation":1}');
			const second = store.save(original.fileId, original.source, '{"generation":2}');
			const rejected = assert.rejects(second, /changed outside LedgerBoard/);
			assert.equal((await first).source, '{"generation":1}');
			await rejected;
			assert.equal(await readDiagramSource(uri), '{"generation":1}');
		});
	});

	test('diagram watcher observes an external edit to the registered file', async () => {
		await withWorkspace('diagram-watch', async (root) => {
			const store = new DiagramFileStore();
			const target = vscode.Uri.joinPath(root, 'flow.ledger.json');
			const base = await store.saveAs(target, '{}');
			let detected = false;
			const watcher = store.watch(base.fileId, () => { detected = true; });
			try {
				const deadline = Date.now() + 5000;
				let revision = 0;
				while (!detected && Date.now() < deadline) {
					await vscode.workspace.fs.writeFile(target, Buffer.from(`{"revision":${++revision}}`));
					await new Promise((resolve) => setTimeout(resolve, 50));
				}
				assert.equal(detected, true, 'Editing the watched diagram should trigger recovery.');
			} finally {
				watcher.dispose();
			}
		});
	});

	function diagramUri(root: vscode.Uri, treePath = ''): vscode.Uri {
		return vscode.Uri.joinPath(root, 'diagrams', ...treePath.split('/').filter(Boolean));
	}

	async function writeDiagramFiles(root: vscode.Uri, files: Record<string, string>): Promise<void> {
		for (const [treePath, source] of Object.entries(files)) {
			await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(diagramUri(root, treePath), '..'));
			await vscode.workspace.fs.writeFile(diagramUri(root, treePath), Buffer.from(source, 'utf8'));
		}
	}

	async function diagramFolderNames(root: vscode.Uri, treePath = ''): Promise<string[]> {
		return (await vscode.workspace.fs.readDirectory(diagramUri(root, treePath))).map(([name]) => name).sort();
	}

	function rejectsDiagram(operation: Promise<unknown>, code: string, message?: RegExp): Promise<void> {
		return assert.rejects(operation, (error: unknown) => {
			assert.ok(error instanceof DiagramFileError, String(error));
			assert.equal(error.code, code, error.message);
			if (message) {assert.match(error.message, message);}
			return true;
		});
	}

	function exactly(text: string): RegExp {
		return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
	}

	async function waitForDiagramEvent(seen: () => boolean, description: string, act?: () => PromiseLike<void>): Promise<void> {
		const deadline = Date.now() + 10_000;
		while (!seen() && Date.now() < deadline) {
			await act?.();
			await new Promise((resolve) => setTimeout(resolve, act ? 100 : 25));
		}
		assert.equal(seen(), true, description);
	}

	test('diagram tree lists nested diagrams and folders in order without creating or following anything', async () => {
		await withWorkspace('diagram-tree', async (root) => {
			const store = new DiagramFileStore();
			const rootLabel = `${path.basename(root.fsPath)}/diagrams`;
			assert.deepEqual(await store.tree(root), { entries: [], truncated: false, rootAvailable: true, rootLabel });
			assert.deepEqual(await store.tree(root, true), { entries: [], truncated: false, rootAvailable: true, folderExists: false, rootLabel });
			assert.deepEqual(await vscode.workspace.fs.readDirectory(root), [], 'Listing must not create the diagrams folder.');

			const files: Record<string, string> = {
				'Roadmap.ledgerdraw': 'roadmap',
				'Roadmap 2.ledgerdraw': 'second roadmap',
				'legacy.ledger.json': '{"version":1}',
				'notes.txt': 'not a diagram',
				'.hidden.ledgerdraw': 'hidden',
				'.git/config.ledgerdraw': 'hidden folder',
				'Azure/hub 10.ledgerdraw': 'hub ten',
				'Azure/hub 9.ledgerdraw': 'hub nine',
				'Azure/readme.md': 'not a diagram',
				'Azure/Network/vnet.ledgerdraw': 'é',
			};
			await writeDiagramFiles(root, files);
			const tree = await store.tree(root);
			assert.equal((await store.tree(root, true)).folderExists, true);
			assert.deepEqual(tree.entries.map(({ path: treePath, type }) => [treePath, type]), [
				['Azure', 'folder'],
				['Azure/Network', 'folder'],
				['Azure/Network/vnet.ledgerdraw', 'file'],
				['Azure/hub 9.ledgerdraw', 'file'],
				['Azure/hub 10.ledgerdraw', 'file'],
				['legacy.ledger.json', 'file'],
				['Roadmap 2.ledgerdraw', 'file'],
				['Roadmap.ledgerdraw', 'file'],
			]);
			assert.deepEqual({ truncated: tree.truncated, rootAvailable: tree.rootAvailable, rootLabel: tree.rootLabel },
				{ truncated: false, rootAvailable: true, rootLabel });
			for (const entry of tree.entries) {
				assert.equal(entry.name, entry.path.split('/').at(-1));
				if (entry.type === 'folder') {
					assert.deepEqual(Object.keys(entry).sort(), ['name', 'path', 'type']);
					continue;
				}
				assert.equal(entry.size, Buffer.byteLength(files[entry.path], 'utf8'));
				assert.equal(typeof entry.modified, 'number');
				assert.deepEqual(await store.read(entry.fileId as string), { fileId: entry.fileId, name: entry.name, source: files[entry.path] });
			}
			assert.deepEqual((await store.tree(root)).entries.map(({ fileId }) => fileId), tree.entries.map(({ fileId }) => fileId),
				'A listed diagram keeps its ID across listings.');

			await writeDiagramFiles(root, { 'd1/d2/d3/d4/d5/d6/too deep.ledgerdraw': 'deep' });
			const deep = await store.tree(root);
			assert.equal(deep.truncated, true);
			assert.deepEqual(deep.entries.filter(({ path: treePath }) => treePath.startsWith('d1')).map(({ path: treePath }) => treePath),
				['d1', 'd1/d2', 'd1/d2/d3', 'd1/d2/d3/d4', 'd1/d2/d3/d4/d5', 'd1/d2/d3/d4/d5/d6']);
			assert.equal(deep.entries.length, tree.entries.length + 6);
		});
	});

	test('diagram tree stops at 5,000 entries and reports the listing as truncated', async () => {
		await withWorkspace('diagram-tree-limit', async (root) => {
			const folder = path.join(root.fsPath, 'diagrams', 'bulk');
			await fs.mkdir(folder, { recursive: true });
			const names = Array.from({ length: 5001 }, (_, index) => `d${String(index).padStart(4, '0')}.ledgerdraw`);
			for (let start = 0; start < names.length; start += 250) {
				await Promise.all(names.slice(start, start + 250).map((name) => fs.writeFile(path.join(folder, name), '')));
			}
			const store = new DiagramFileStore();
			const tree = await store.tree(root);
			assert.equal(tree.truncated, true);
			assert.equal(tree.entries.length, 5000);
			const files = tree.entries.filter(({ type }) => type === 'file');
			assert.equal(new Set(files.map(({ fileId }) => fileId)).size, 4999);
			await rejectsDiagram(store.delete(root, 'bulk'), 'unmanaged', exactly('bulk holds more than LedgerBoard can check '
				+ '(over 5,000 items, or items nested more than 6 levels deep), so nothing was deleted. Delete it in your file manager instead.'));
			assert.equal((await fs.readdir(folder)).length, 5001);
		});
	});

	test('diagram tree creates nested diagrams with unique names and never overwrites', async () => {
		await withWorkspace('diagram-tree-create', async (root) => {
			const store = new DiagramFileStore();
			const first = await store.createAt(root, 'Azure/Hub/Landing zone.ledgerdraw', 'one');
			assert.deepEqual({ ...first, fileId: typeof first.fileId },
				{ fileId: 'string', name: 'Landing zone.ledgerdraw', path: 'Azure/Hub/Landing zone.ledgerdraw', source: 'one' });
			assert.deepEqual(await vscode.workspace.fs.readDirectory(root), [['diagrams', vscode.FileType.Directory]]);

			await rejectsDiagram(store.createAt(root, 'azure/hub/landing ZONE.ledgerdraw', 'two'), 'exists', /already exists/);
			const second = await store.createAt(root, 'azure/hub/landing ZONE.ledgerdraw', 'two', true);
			assert.equal(second.path, 'Azure/Hub/landing ZONE 2.ledgerdraw', 'Existing folders keep their stored names.');
			assert.notEqual(second.fileId, first.fileId);
			assert.equal(await readDiagramSource(diagramUri(root, first.path)), 'one');
			assert.equal(await readDiagramSource(diagramUri(root, second.path)), 'two');

			const [left, right] = await Promise.all([
				store.createAt(root, 'Same.ledger.json', 'left', true),
				store.createAt(root, 'same.ledger.json', 'right', true),
			]);
			assert.deepEqual([left.path, right.path], ['Same.ledger.json', 'same 2.ledger.json']);

			assert.deepEqual(await store.newFolder(root, 'AZURE/hub'), { path: 'Azure/Hub' });
			assert.deepEqual(await store.newFolder(root, 'Azure/Spoke/Shared'), { path: 'Azure/Spoke/Shared' });
			await rejectsDiagram(store.newFolder(root, 'Azure/Hub/Landing zone.ledgerdraw'), 'exists');
			await rejectsDiagram(store.createAt(root, 'Azure/Hub/Landing zone.ledgerdraw/inner.ledgerdraw', 'x'), 'exists');
			await rejectsDiagram(store.createAt(root, 'Azure/Spoke', 'x'), 'invalid');
			await rejectsDiagram(store.createAt(root, 'Large.ledgerdraw', 'x'.repeat(DIAGRAM_BYTE_LIMIT + 1)), 'invalid');

			assert.deepEqual(await diagramFolderNames(root), ['Azure', 'Same.ledger.json', 'same 2.ledger.json'].sort());
			assert.deepEqual(await diagramFolderNames(root, 'Azure'), ['Hub', 'Spoke']);
			assert.deepEqual(await diagramFolderNames(root, 'Azure/Hub'), ['Landing zone.ledgerdraw', 'landing ZONE 2.ledgerdraw'].sort());
		});
	});

	test('renaming or moving an open diagram keeps its ID, its saves and its watcher', async () => {
		await withWorkspace('diagram-tree-move', async (root) => {
			const store = new DiagramFileStore();
			const created = await store.createAt(root, 'Drafts/flow.ledgerdraw', 'v1');
			await store.newFolder(root, 'Archive');
			let changes = 0;
			const watcher = store.watch(created.fileId, () => { changes += 1; });
			try {
				assert.deepEqual(await store.rename(root, 'Drafts/flow.ledgerdraw', 'Checkout'),
					{ path: 'Drafts/Checkout.ledgerdraw', fileId: created.fileId });
				assert.deepEqual(await store.save(created.fileId, 'v1', 'v2'),
					{ fileId: created.fileId, name: 'Checkout.ledgerdraw', source: 'v2' });
				assert.deepEqual(await store.rename(root, 'Drafts', 'Designs'), { path: 'Designs' });
				assert.deepEqual(await store.move(root, 'Designs', 'Archive'), { path: 'Archive/Designs' });
				assert.equal(await readDiagramSource(diagramUri(root, 'Archive/Designs/Checkout.ledgerdraw')), 'v2');
				assert.deepEqual(await store.move(root, 'Archive/Designs/Checkout.ledgerdraw', ''),
					{ path: 'Checkout.ledgerdraw', fileId: created.fileId });
				assert.deepEqual(await store.rename(root, 'Checkout.ledgerdraw', 'checkout'),
					{ path: 'checkout.ledgerdraw', fileId: created.fileId });
				const current = diagramUri(root, 'checkout.ledgerdraw');
				assert.equal(store.uri(created.fileId)?.toString(), current.toString());
				assert.ok((await diagramFolderNames(root)).includes('checkout.ledgerdraw'));

				changes = 0;
				let revision = 0;
				await waitForDiagramEvent(() => changes > 0, 'The watcher should follow the diagram to its new location.',
					() => vscode.workspace.fs.writeFile(current, Buffer.from(`{"revision":${++revision}}`)));
				const latest = await store.read(created.fileId);
				assert.deepEqual(await store.save(created.fileId, latest.source, 'v3'),
					{ fileId: created.fileId, name: 'checkout.ledgerdraw', source: 'v3' });
				assert.equal(await readDiagramSource(current), 'v3');
			} finally {
				watcher.dispose();
			}

			await store.createAt(root, 'Other.ledgerdraw', 'other');
			await store.createAt(root, 'Archive/Other.ledgerdraw', 'archived');
			await store.newFolder(root, 'a/b/c/d/e');
			await rejectsDiagram(store.rename(root, 'checkout.ledgerdraw', 'OTHER'), 'exists', /already exists/);
			await rejectsDiagram(store.rename(root, 'checkout.ledgerdraw', 'checkout.ledger.json'), 'invalid');
			await rejectsDiagram(store.rename(root, 'Missing.ledgerdraw', 'Found'), 'stale', /moved or deleted/);
			await rejectsDiagram(store.move(root, 'Other.ledgerdraw', 'Archive'), 'exists', /already exists/);
			await rejectsDiagram(store.move(root, 'Archive', 'Archive/Designs'), 'invalid', /into itself/);
			await rejectsDiagram(store.move(root, 'Archive', 'Other.ledgerdraw'), 'invalid', /not a folder/);
			await rejectsDiagram(store.move(root, 'Archive', 'Other.ledgerdraw/inner'), 'invalid');
			await rejectsDiagram(store.move(root, 'Archive', 'a/b/c/d/e'), 'invalid', /levels deep/);
			assert.deepEqual(await store.move(root, 'checkout.ledgerdraw', ''), { path: 'checkout.ledgerdraw', fileId: created.fileId });

			assert.deepEqual((await store.tree(root)).entries.map(({ path: treePath }) => treePath), [
				'a', 'a/b', 'a/b/c', 'a/b/c/d', 'a/b/c/d/e',
				'Archive', 'Archive/Designs', 'Archive/Other.ledgerdraw',
				'checkout.ledgerdraw', 'Other.ledgerdraw',
			]);
			assert.equal(await readDiagramSource(diagramUri(root, 'Other.ledgerdraw')), 'other');
			assert.equal(await readDiagramSource(diagramUri(root, 'Archive/Other.ledgerdraw')), 'archived');
		});
	});

	test('deleting a diagram or folder moves it to the trash and retires its open IDs', async () => {
		await withWorkspace('diagram-tree-delete', async (root) => {
			const store = new DiagramFileStore();
			const kept = await store.createAt(root, 'Keep.ledgerdraw', 'keep');
			const inner = await store.createAt(root, 'Old/Nested/inner.ledgerdraw', 'inner');
			const deleted = await store.delete(root, 'Old').then(() => true, (error: unknown) => {
				// Some Linux hosts have no trash; the store must then delete nothing.
				assert.ok(error instanceof DiagramFileError && error.code === 'error' && /trash/.test(error.message), String(error));
				return false;
			});
			if (!deleted) {
				assert.equal(await readDiagramSource(diagramUri(root, inner.path)), 'inner');
				return;
			}
			assert.deepEqual(await diagramFolderNames(root), ['Keep.ledgerdraw']);
			await rejectsDiagram(store.save(inner.fileId, 'inner', 'lost'), 'stale', /inner\.ledgerdraw was moved or deleted/);
			await rejectsDiagram(store.read(inner.fileId), 'stale');
			await rejectsDiagram(store.delete(root, 'Old'), 'stale', /moved or deleted/);
			assert.deepEqual(await store.delete(root, 'keep.LEDGERDRAW'), {});
			await rejectsDiagram(store.save(kept.fileId, 'keep', 'lost'), 'stale');
			assert.deepEqual(await store.newFolder(root, 'Empty'), { path: 'Empty' });
			assert.deepEqual(await store.delete(root, 'empty'), {});
			assert.deepEqual(await diagramFolderNames(root), []);

			const recreated = await store.createAt(root, 'Old/Nested/inner.ledgerdraw', 'new');
			assert.notEqual(recreated.fileId, inner.fileId, 'A deleted diagram ID must not reach a new file at the same path.');
			await rejectsDiagram(store.save(inner.fileId, 'new', 'lost'), 'stale');
			assert.equal(await readDiagramSource(diagramUri(root, recreated.path)), 'new');
		});
	});

	test('deleting a folder deletes nothing while it holds anything LedgerBoard does not manage', async () => {
		await withWorkspace('diagram-tree-delete-unmanaged', async (root) => {
			const store = new DiagramFileStore();
			const files: Record<string, string> = {
				'Notes/Important.txt': 'keep me',
				'Mixed/Flow.ledgerdraw': 'flow',
				'Mixed/Notes.txt': 'notes',
				'Nested/Plans/Plan.ledgerdraw': 'plan',
				'Nested/Plans/photo.png': 'png',
				'Nested/Plans/scan.pdf': 'pdf',
				'Hidden/.cache/blob.ledgerdraw': 'blob',
				'Deep/2/3/4/5/6/7.ledgerdraw': 'seven levels',
			};
			await writeDiagramFiles(root, files);
			const flow = (await store.tree(root)).entries.find(({ path: treePath }) => treePath === 'Mixed/Flow.ledgerdraw')?.fileId;
			assert.ok(flow);
			const refusal = (treePath: string, contents: string, pronoun: string) => exactly(`${treePath} also contains ${contents} `
				+ `that LedgerBoard does not manage, so nothing was deleted. Remove ${pronoun} in your file manager first.`);

			await rejectsDiagram(store.delete(root, 'Notes'), 'unmanaged', refusal('Notes', '1 file', 'it'));
			await rejectsDiagram(store.delete(root, 'mixed'), 'unmanaged', refusal('Mixed', '1 file', 'it'));
			await rejectsDiagram(store.delete(root, 'Nested'), 'unmanaged', refusal('Nested', '2 files', 'them'));
			await rejectsDiagram(store.delete(root, 'Hidden'), 'unmanaged', refusal('Hidden', '1 item', 'it'));
			await rejectsDiagram(store.delete(root, 'Deep'), 'unmanaged', exactly('Deep holds more than LedgerBoard can check '
				+ '(over 5,000 items, or items nested more than 6 levels deep), so nothing was deleted. Delete it in your file manager instead.'));
			for (const [treePath, source] of Object.entries(files)) {
				assert.equal(await readDiagramSource(diagramUri(root, treePath)), source, treePath);
			}
			assert.deepEqual(await store.save(flow, 'flow', 'flow 2'), { fileId: flow, name: 'Flow.ledgerdraw', source: 'flow 2' });

			const outside = vscode.Uri.joinPath(root, 'outside');
			await vscode.workspace.fs.createDirectory(outside);
			await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(outside, 'secret.ledgerdraw'), Buffer.from('secret'));
			await store.newFolder(root, 'Linked');
			try {
				// A junction needs no elevated rights on Windows; other platforms ignore the type.
				await fs.symlink(outside.fsPath, diagramUri(root, 'Linked/Shortcut').fsPath, 'junction');
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'EPERM') {throw error;}
				console.warn('  This host does not allow creating links, so the link refusal was not exercised.');
				return;
			}
			await rejectsDiagram(store.delete(root, 'Linked'), 'unmanaged', refusal('Linked', '1 item', 'it'));
			assert.deepEqual(await diagramFolderNames(root, 'Linked'), ['Shortcut']);
			assert.deepEqual((await vscode.workspace.fs.readDirectory(outside)).map(([name]) => name), ['secret.ledgerdraw']);
		});
	});

	test('deleting a folder deletes nothing when the folder changes after it was checked', async () => {
		await withWorkspace('diagram-tree-delete-race', async (root) => {
			let listings = 0;
			class RacingStore extends DiagramFileStore {
				protected override async readFolder(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
					if (uri.path.endsWith('/diagrams/Shared') && ++listings === 2) {
						await vscode.workspace.fs.writeFile(diagramUri(root, 'Shared/Late.ledgerdraw'), Buffer.from('late'));
					}
					return super.readFolder(uri);
				}
			}
			const store = new RacingStore();
			await writeDiagramFiles(root, { 'Shared/Flow.ledgerdraw': 'flow' });
			await rejectsDiagram(store.delete(root, 'Shared'), 'stale',
				exactly('Shared changed while it was being deleted, so nothing was deleted. Refresh the list and try again.'));
			assert.equal(listings, 2);
			assert.deepEqual(await diagramFolderNames(root, 'Shared'), ['Flow.ledgerdraw', 'Late.ledgerdraw']);
		});
	});

	test('diagram tree applies the shared naming rules and rejects paths outside the diagrams folder', async () => {
		await withWorkspace('diagram-tree-names', async (root) => {
			const { DIAGRAM_NAME_RULES } = require('../../test/fixtures/diagram-name-rules.js') as {
				DIAGRAM_NAME_RULES: readonly { name: string; folder: boolean; diagram: boolean }[];
			};
			const store = new DiagramFileStore();
			await store.newFolder(root, 'Folder');
			for (const rule of DIAGRAM_NAME_RULES) {
				const renamed = await store.rename(root, 'Folder', rule.name).then(
					(result) => result,
					(error: unknown) => {
						assert.ok(error instanceof DiagramFileError && error.code === 'invalid', `rename to ${JSON.stringify(rule.name)}: ${String(error)}`);
						return undefined;
					});
				assert.equal(renamed !== undefined, rule.folder, `rename a folder to ${JSON.stringify(rule.name)}`);
				if (renamed) {assert.deepEqual(await store.rename(root, renamed.path, 'Folder'), { path: 'Folder' });}
				if (rule.name.includes('/')) {continue;}
				const created = await store.createAt(root, rule.name, 'rule').then(
					() => true,
					(error: unknown) => {
						assert.ok(error instanceof DiagramFileError && error.code === 'invalid', `create ${JSON.stringify(rule.name)}: ${String(error)}`);
						return false;
					});
				assert.equal(created, rule.diagram, `create ${JSON.stringify(rule.name)}`);
			}
			for (const treePath of ['../escape.ledgerdraw', '/absolute.ledgerdraw', 'C:/drive.ledgerdraw', 'a//b.ledgerdraw',
				'a/./b.ledgerdraw', 'Folder\\inner.ledgerdraw', '1/2/3/4/5/6/7.ledgerdraw', 'Folder/notes.txt', '', 42]) {
				await rejectsDiagram(store.createAt(root, treePath, 'x'), 'invalid');
			}
			await rejectsDiagram(store.newFolder(root, 'Folder/../..'), 'invalid');
			await rejectsDiagram(store.move(root, 'Folder', '..'), 'invalid');
			await rejectsDiagram(store.rename(root, '../Folder', 'Other'), 'invalid');
			await rejectsDiagram(store.delete(root, '..'), 'invalid');
			const valid = DIAGRAM_NAME_RULES.filter(({ diagram }) => diagram).map(({ name }) => name);
			assert.deepEqual(await diagramFolderNames(root), ['Folder', ...valid].sort());
			assert.deepEqual((await vscode.workspace.fs.readDirectory(root)).map(([name]) => name), ['diagrams']);
		});
	});

	test('diagram tree never lists or follows a link inside the diagrams folder', async () => {
		await withWorkspace('diagram-tree-link', async (root) => {
			const store = new DiagramFileStore();
			await store.newFolder(root, 'Real');
			const outside = vscode.Uri.joinPath(root, 'outside');
			await vscode.workspace.fs.createDirectory(outside);
			await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(outside, 'secret.ledgerdraw'), Buffer.from('secret'));
			try {
				// A junction needs no elevated rights on Windows; other platforms ignore the type.
				await fs.symlink(outside.fsPath, diagramUri(root, 'Linked').fsPath, 'junction');
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'EPERM') {throw error;}
				console.warn('  This host does not allow creating links, so the link checks were not exercised.');
				return;
			}
			assert.deepEqual((await store.tree(root)).entries.map(({ path: treePath }) => treePath), ['Real']);
			await rejectsDiagram(store.createAt(root, 'Linked/new.ledgerdraw', 'x'), 'invalid', /link/);
			await rejectsDiagram(store.newFolder(root, 'Linked/Inner'), 'invalid', /link/);
			await rejectsDiagram(store.rename(root, 'Linked', 'Renamed'), 'invalid');
			await rejectsDiagram(store.move(root, 'Real', 'Linked'), 'invalid');
			await rejectsDiagram(store.delete(root, 'Linked'), 'invalid');
			await rejectsDiagram(store.delete(root, 'Linked/secret.ledgerdraw'), 'invalid');
			assert.deepEqual((await vscode.workspace.fs.readDirectory(outside)).map(([name]) => name), ['secret.ledgerdraw']);
		});
	});

	test('diagram tree watcher reports entries appearing and disappearing anywhere under the diagrams folder', async () => {
		await withWorkspace('diagram-tree-watch', async (root) => {
			const store = new DiagramFileStore();
			let events = 0;
			const watcher = store.watchTree(root, () => { events += 1; }, 20);
			try {
				let attempt = 0;
				await waitForDiagramEvent(() => events > 0, 'Creating a nested diagram should refresh the tree.',
					async () => { await store.createAt(root, `Nested/first ${++attempt}.ledgerdraw`, '{}'); });
				events = 0;
				await vscode.workspace.fs.delete(diagramUri(root, 'Nested'), { recursive: true, useTrash: false });
				await waitForDiagramEvent(() => events > 0, 'Deleting a folder outside LedgerBoard should refresh the tree.');
			} finally {
				watcher.dispose();
			}
		});
	});

	test('pack files are listed, read, written and removed without colliding or disturbing a user packs folder', async () => {
		await withWorkspace('diagram-packs', async (root) => {
			const store = new DiagramFileStore();
			assert.deepEqual(await store.listPacks(root), { entries: [], count: 0, total: 0, truncated: false });
			assert.deepEqual(await vscode.workspace.fs.readDirectory(root), [], 'Listing packs must not create anything.');
			await writeDiagramFiles(root, { 'packs/Existing.ledgerdraw': 'old', 'Team/packs/Nested.ledgerdraw': 'nested' });
			const source = JSON.stringify(shapePackFixture('sample'));
			const first = await store.writePack(root, 'sample.ledgerpack.json', source);
			assert.deepEqual(first, { name: 'sample.ledgerpack.json' });
			assert.deepEqual(await store.readPack(root, 'SAMPLE.LEDGERPACK.JSON'), { name: 'sample.ledgerpack.json', source });
			const listing = await store.listPacks(root);
			assert.equal(listing.entries.length, 1);
			assert.deepEqual(listing.entries[0], { name: 'sample.ledgerpack.json', size: Buffer.byteLength(source) });
			assert.deepEqual((await store.tree(root)).entries.map(({ path: treePath }) => treePath),
				['packs', 'packs/Existing.ledgerdraw', 'Team', 'Team/packs', 'Team/packs/Nested.ledgerdraw']);
			await rejectsDiagram(store.writePack(root, 'sample.ledgerpack.json', source), 'exists');
			await rejectsDiagram(store.writePack(root, 'alias.ledgerpack.json', source), 'exists', /already registered/);
			await rejectsDiagram(store.writePack(root, 'basic.ledgerpack.json', JSON.stringify(shapePackFixture('basic'))), 'exists', /built.in/);
			await rejectsDiagram(store.writePack(root, 'bad.ledgerpack.json', '{'), 'invalid', /valid JSON/);
			for (const name of ['../escape.ledgerpack.json', 'packs/sample.ledgerpack.json', 'sample\\evil.ledgerpack.json', 'sample.json']) {
				await rejectsDiagram(store.readPack(root, name), 'invalid');
				await rejectsDiagram(store.deletePack(root, name), 'invalid');
			}
			await rejectsDiagram(store.rename(root, 'packs', 'Renamed'), 'unmanaged', /shape packs/);
			await rejectsDiagram(store.move(root, 'packs', 'Team'), 'unmanaged', /shape packs/);
			await rejectsDiagram(store.delete(root, 'packs'), 'unmanaged', /shape packs/);
			await store.deletePack(root, 'sample.ledgerpack.json');
			assert.deepEqual((await store.listPacks(root)).entries, []);
			await rejectsDiagram(store.readPack(root, 'sample.ledgerpack.json'), 'stale');
			assert.equal(await fs.readFile(diagramUri(root, 'packs/Existing.ledgerdraw').fsPath, 'utf8'), 'old');
		});
	});

	test('pack files enforce byte, count and total caps and never overwrite an invalid or oversized file', async () => {
		await withWorkspace('diagram-pack-count', async (root) => {
			const store = new DiagramFileStore();
			await vscode.workspace.fs.createDirectory(diagramUri(root, 'packs'));
			for (let index = 0; index < 2048; index++) {
				const id = `pack${index}`;
				await fs.writeFile(diagramUri(root, `packs/${id}.ledgerpack.json`).fsPath, '{}');
			}
			const listing = await store.listPacks(root);
			assert.equal(listing.count, 2048);
			await rejectsDiagram(store.writePack(root, 'overflow.ledgerpack.json', JSON.stringify(shapePackFixture('overflow'))), 'invalid', /at most 2048/);
			await rejectsDiagram(store.writePack(root, 'large.ledgerpack.json', 'x'.repeat(4 * 1024 * 1024 + 1)), 'invalid', /4 MiB/);
			assert.equal((await store.listPacks(root)).entries.length, 2048);
		});
		await withWorkspace('diagram-pack-total', async (root) => {
			const store = new DiagramFileStore();
			await vscode.workspace.fs.createDirectory(diagramUri(root, 'packs'));
			for (let index = 0; index < 16; index++) {
				await fs.writeFile(diagramUri(root, `packs/p${index}.ledgerpack.json`).fsPath, Buffer.alloc(4 * 1024 * 1024));
			}
			await rejectsDiagram(store.writePack(root, 'extra.ledgerpack.json', JSON.stringify(shapePackFixture('extra'))), 'invalid', /64 MiB/);
			assert.equal((await store.listPacks(root)).total, 64 * 1024 * 1024);
			assert.equal((await store.listPacks(root)).entries.length, 16);
			await fs.writeFile(diagramUri(root, 'packs/oversized.ledgerpack.json').fsPath, Buffer.alloc(4 * 1024 * 1024 + 1));
			await rejectsDiagram(store.readPack(root, 'oversized.ledgerpack.json'), 'invalid', /4 MiB/);
			assert.match((await store.listPacks(root)).entries.find(({ name }) => name === 'oversized.ledgerpack.json')?.error ?? '', /4 MiB/);
			await store.deletePack(root, 'oversized.ledgerpack.json');
		});
	});

	test('pack folders and files never follow links and a content watcher reports external pack edits', async () => {
		await withWorkspace('diagram-pack-links', async (root) => {
			const store = new DiagramFileStore();
			const outside = vscode.Uri.joinPath(root, 'outside');
			await vscode.workspace.fs.createDirectory(outside);
			await fs.writeFile(vscode.Uri.joinPath(outside, 'secret.ledgerpack.json').fsPath, 'secret');
			await vscode.workspace.fs.createDirectory(diagramUri(root));
			try {
				await fs.symlink(outside.fsPath, diagramUri(root, 'packs').fsPath, 'junction');
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'EPERM') {throw error;}
				console.warn('  This host does not allow creating links, so the pack link checks were not exercised.');
				return;
			}
			await rejectsDiagram(store.listPacks(root), 'invalid', /link/);
			await rejectsDiagram(store.writePack(root, 'new.ledgerpack.json', JSON.stringify(shapePackFixture())), 'invalid', /link/);
			assert.deepEqual(await fs.readdir(outside.fsPath), ['secret.ledgerpack.json']);
			await vscode.workspace.fs.delete(diagramUri(root, 'packs'), { recursive: false, useTrash: false });
			await vscode.workspace.fs.createDirectory(diagramUri(root, 'packs'));
			try {
				await fs.symlink(vscode.Uri.joinPath(outside, 'secret.ledgerpack.json').fsPath,
					diagramUri(root, 'packs/linked.ledgerpack.json').fsPath, 'file');
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'EPERM') {throw error;}
				return;
			}
			assert.match((await store.listPacks(root)).entries[0].error ?? '', /link/);
			await rejectsDiagram(store.readPack(root, 'linked.ledgerpack.json'), 'invalid', /link/);
			await rejectsDiagram(store.deletePack(root, 'linked.ledgerpack.json'), 'invalid', /link/);
			assert.equal(await fs.readFile(vscode.Uri.joinPath(outside, 'secret.ledgerpack.json').fsPath, 'utf8'), 'secret');
		});
		await withWorkspace('diagram-pack-watch', async (root) => {
			const store = new DiagramFileStore();
			const source = JSON.stringify(shapePackFixture());
			await store.writePack(root, 'watch.ledgerpack.json', source);
			let events = 0;
			const watcher = store.watchTree(root, () => { events += 1; }, 20);
			try {
				let attempt = 0;
				await waitForDiagramEvent(() => events > 0, 'Editing a pack outside LedgerBoard should refresh packs.',
					async () => { await fs.writeFile(diagramUri(root, 'packs/watch.ledgerpack.json').fsPath, `${source}${'\n'.repeat(++attempt % 2 + 1)}`); });
			} finally {
				watcher.dispose();
			}
		});
	});

	test('the initialize command creates a complete bundle and opens the webview', async () => {
		await withWorkspace('command-initialize', async (root) => {
			await vscode.commands.executeCommand('ledgerBoard.initializeBoard', root);

			const repository = new BoardRepository(root);
			const panelTitle = `LedgerBoard · ${repository.name}`;
			const panelIsOpen = () => vscode.window.tabGroups.all
				.flatMap((group) => group.tabs)
				.some((tab) => tab.label === panelTitle);
			const deadline = Date.now() + 10_000;
			while ((!await repository.exists() || !panelIsOpen()) && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 100));
			}

			assert.equal(await repository.exists(), true, 'The command did not create the bundle.');
			assert.equal(panelIsOpen(), true, 'The command did not open the generated webview.');
			const validation = repository.validate(await repository.readFromDisk());
			assert.equal(validation.cardCount, 0);
			assert.equal(validation.diagnostics.length, 0);
		});
	});

	test('bundles fixed first-open positioning for ticket action menus', async () => {
		const extension = vscode.extensions.getExtension('ricky-g.ledgerboard');
		assert.ok(extension, 'LedgerBoard extension was not discovered by the test host.');
		const html = new TextDecoder().decode(await vscode.workspace.fs.readFile(
			vscode.Uri.joinPath(extension.extensionUri, 'media', 'index.html'),
		));

		assert.match(
			html,
			/\.card-action-menu\s*\{[^}]*\bposition:\s*fixed;/,
			'The action menu must be fixed before its initial dimensions are measured.',
		);
		assert.match(
			html,
			/window\.LedgerBoardMenuPosition/,
			'The generated webview must use the shared viewport positioning helper.',
		);
	});

	test('the board panel describes the installed extension version, not the latest release', async () => {
		const extension = vscode.extensions.getExtension('ricky-g.ledgerboard');
		assert.ok(extension, 'LedgerBoard extension was not discovered by the test host.');
		const html = new TextDecoder().decode(await vscode.workspace.fs.readFile(
			vscode.Uri.joinPath(extension.extensionUri, 'media', 'index.html'),
		));
		const version = String(extension.packageJSON.version);
		const contextFor = (extensionMode: vscode.ExtensionMode) => ({
			extension: { packageJSON: { version } },
			extensionMode,
		}) as unknown as vscode.ExtensionContext;

		assert.deepEqual(
			{ ...buildInfoContract.readBuildInfoDocument(
				stampExtensionBuildInfo(html, contextFor(vscode.ExtensionMode.Production)),
			) },
			{
				schema: 1,
				channel: 'release',
				version,
				revision: null,
				releaseUrl: `https://github.com/LedgerBoardApp/ledgerboard/releases/tag/v${version}`,
			},
		);
		assert.deepEqual(
			{ ...buildInfoContract.readBuildInfoDocument(
				stampExtensionBuildInfo(html, contextFor(vscode.ExtensionMode.Development)),
			) },
			{ schema: 1, channel: 'development', version, revision: null, releaseUrl: null },
			'A development host must show its version without linking release notes.',
		);
		assert.match(html, /window\.LedgerBoardBuildInfo|root\.LedgerBoardBuildInfo = api/);
	});

	test('keeps the OneDrive project host out of VS Code and retains its diagram versions', async () => {
		const extension = vscode.extensions.getExtension('ricky-g.ledgerboard');
		assert.ok(extension, 'LedgerBoard extension was not discovered by the test host.');
		const html = new TextDecoder().decode(await vscode.workspace.fs.readFile(
			vscode.Uri.joinPath(extension.extensionUri, 'media', 'index.html'),
		));

		const standalone = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)]
			.map((match) => match[1])
			.find((source) => source.includes('function initializeStandaloneHost'));
		assert.ok(standalone, 'The standalone host must be present in the offline webview.');
		const window = {
			acquireVsCodeApi: () => ({}),
			get LedgerBoardStorage(): unknown { return assert.fail('The standalone host must not select storage inside VS Code.'); },
			get LedgerBoardOneDrive(): unknown { return assert.fail('The standalone host must not initialize OneDrive inside VS Code.'); },
			get LedgerBoardGoogleDrive(): unknown { return assert.fail('The standalone host must not initialize Google Drive inside VS Code.'); },
		};
		vm.runInNewContext(standalone, { window });
		assert.doesNotMatch(html, /id="(?:connectOneDriveButton|oneDriveConnectDialog)"/);
		assert.match(html, /id="diagramOneDriveVersions"/);
		assert.match(html, /data-ledgerboard-module="onedrive-storage"/);
		assert.match(html, /data-ledgerboard-module="google-drive-storage"/);
		const gate = html.match(/\b([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*&&\s*(?:Boolean\(window\.LedgerBoardGoogleDrive\)|!!window\.LedgerBoardGoogleDrive)\s*&&\s*document\.body\.dataset\.boardCloud\s*!==\s*"false"/);
		assert.ok(gate, 'The Google connector must also remain standalone-only.');
		assert.ok([...html.matchAll(/\b([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\.mode\s*===\s*"standalone"/g)]
			.some((match) => match[1] === gate[2]), 'The connector guard must use the host mode.');
		const available = (standalone: boolean, module = true, cloud = true) => vm.runInNewContext(
			`let ${gate[0]}; ${gate[1]}`, {
				[gate[2]]: standalone,
				window: { LedgerBoardGoogleDrive: module ? {} : undefined },
				document: { body: { dataset: { boardCloud: cloud ? undefined : 'false' } } },
			},
		);
		assert.equal(available(false), false);
		assert.equal(available(true), true);
		assert.equal(available(true, false), false);
		assert.equal(available(true, true, false), false);
	});

	test('initialization preserves files that already exist', async () => {
		await withWorkspace('preserve', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const withCard = (await repository.readFromDisk()).boardSource.replace(
				'<!-- empty -->',
				'- [ ] AO-001 — Existing ticket · P2 · area:meta',
			);
			await vscode.workspace.fs.writeFile(
				repository.uri(BOARD_FILE),
				new TextEncoder().encode(withCard),
			);

			const second = await repository.initialize();
			assert.deepEqual(second.created, []);
			assert.deepEqual([...second.preserved].sort(), [...BUNDLE_FILES].sort());
			assert.match((await repository.readFromDisk()).boardSource, /AO-001 — Existing ticket/);
		});
	});

	test('exists reports false while any bundle file is missing', async () => {
		await withWorkspace('partial-bundle', async (root) => {
			const repository = new BoardRepository(root);
			assert.equal(await repository.exists(), false);

			await repository.initialize();
			assert.equal(await repository.exists(), true);

			await vscode.workspace.fs.delete(repository.uri(HISTORY_FILE), { useTrash: false });
			assert.equal(await repository.exists(), false, 'A partial bundle must not count as a board.');
		});
	});

	test('the VS Code repository reports the shared adapter contract without claiming transactions', async () => {
		await withWorkspace('adapter-contract', async (root) => {
			const repository = new BoardRepository(root);
			await repository.create();

			assert.equal(repository.descriptor.adapterId, 'vscode-workspace');
			assert.deepEqual(repository.descriptor.capabilities, {
				directoryPersistence: true,
				externalChangeDetection: true,
				revisions: false,
				offlineQueueing: false,
				deletion: false,
				multiFileTransactions: false,
				conditionalWrite: false,
			});
			const targets = await repository.discover();
			assert.deepEqual(targets.map((target) => target.name), [repository.name]);
			const opened = await repository.open(targets[0]);
			assert.doesNotThrow(() => repository.validate(opened));
			const reloaded = await repository.reload();
			assert.doesNotThrow(() => repository.validate(reloaded));
			await assert.rejects(
				repository.export(),
				/does not support the "export" storage operation/,
			);
		});
	});

	test('the VS Code repository does not report a no-op disconnect as successful', async () => {
		await withWorkspace('adapter-disconnect', async (root) => {
			const repository = new BoardRepository(root);
			await repository.create();

			const target = (await repository.discover())[0];
			await repository.disconnect();
			await assert.rejects(repository.read(), /no longer connected/);
			const reopened = await repository.open(target);
			assert.doesNotThrow(() => repository.validate(reopened));
		});
	});

	test('saving a board rejects a changed file outside the edited pair', async () => {
		await withWorkspace('complete-stale-base', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const nextBoardSource = base.boardSource.replace(
				'<!-- empty -->',
				'- [ ] AO-001 — Complete-base ticket · P1 · area:meta',
			);
			const staged = await repository.stageSave({
				base,
				nextBoardSource,
				nextConfigSource: base.configSource,
				saveBoard: true,
				saveConfig: false,
			});
			await vscode.workspace.fs.writeFile(
				repository.uri(CONFIG_FILE),
				new TextEncoder().encode(`${base.configSource}\n`),
			);

			await assert.rejects(
				repository.saveReviewed(staged.operationId),
				/changed.*KANBAN-CONFIG\.md|KANBAN-CONFIG\.md.*changed/,
			);
			assert.equal((await repository.readFromDisk()).boardSource, base.boardSource);
		});
	});

	test('an unsaved editor is not read as the board and does not overwrite disk', async () => {
		await withWorkspace('dirty-editor', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const document = await vscode.workspace.openTextDocument(repository.uri(BOARD_FILE));
			const edit = new vscode.WorkspaceEdit();
			edit.replace(
				document.uri,
				new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
				document.getText().replace(
					'<!-- empty -->',
					'- [ ] AO-001 — Unsaved ticket · P3 · area:meta',
				),
			);
			assert.equal(await vscode.workspace.applyEdit(edit), true);

			await assert.rejects(repository.read(), (error: unknown) => {
				const failure = storageContract.serializeError(error);
				assert.equal(failure.message, 'An open VS Code editor has unsaved changes to the board files. Save or revert that editor to refresh the board.');
				assert.equal(failure.documentDiskDivergence, true);
				assert.deepEqual(failure.changedFiles, [BOARD_FILE]);
				assert.match((failure.expected as BoardBundle).boardSource, /AO-001 — Unsaved ticket/);
				return true;
			});
			assert.doesNotMatch((await repository.readFromDisk()).boardSource, /AO-001 — Unsaved ticket/);

			assert.equal(await document.save(), true);
			assert.match((await repository.readFromDisk()).boardSource, /AO-001 — Unsaved ticket/);
			assert.match((await repository.read()).boardSource, /AO-001 — Unsaved ticket/);
		});

		test('staging reports all disk and editor differences without writing', async () => {
			await withWorkspace('multi-file-review-conflict', async (root) => {
				const repository = new BoardRepository(root);
				await repository.initialize();
				const base = await repository.read();
				const edit = new vscode.WorkspaceEdit();
				for (const file of [CONFIG_FILE, HISTORY_FILE] as const) {
					const document = await vscode.workspace.openTextDocument(repository.uri(file));
					edit.insert(document.uri, document.positionAt(document.getText().length), '\n');
				}
				assert.equal(await vscode.workspace.applyEdit(edit), true);
				const editorBundle = {
					...base,
					configSource: (await vscode.workspace.openTextDocument(repository.uri(CONFIG_FILE))).getText(),
					historySource: (await vscode.workspace.openTextDocument(repository.uri(HISTORY_FILE))).getText(),
				};
				await assert.rejects(repository.stageSave({
					base,
					nextBoardSource: base.boardSource.replace('<!-- empty -->', '- [ ] AO-001 — Pending · P1 · area:meta'),
					nextConfigSource: base.configSource,
					saveBoard: true,
					saveConfig: false,
				}), (error: unknown) => {
					const failure = storageContract.serializeError(error);
					assert.equal(failure.code, 'stale-conflict');
					assert.equal(failure.message, 'An open VS Code editor has unsaved changes to the board files. Save or revert that editor to refresh the board.');
					assert.deepEqual(failure.changedFiles, [CONFIG_FILE, HISTORY_FILE]);
					const conflict = failure as typeof failure & {
						current: BoardBundle;
						expected: BoardBundle;
						currentLabel: string;
						expectedLabel: string;
					};
					assert.deepEqual(conflict.current, base, 'The stored bundle must be preserved as evidence.');
					assert.deepEqual(conflict.expected, editorBundle, 'Unsaved editor text must survive recovery.');
					assert.equal(conflict.currentLabel, 'Stored files');
					assert.equal(conflict.expectedLabel, 'Open editor buffers');
					return true;
				});
				await assert.rejects(
					repository.assertDocumentDiskSynchronized(),
					(error: unknown) => storageContract.serializeError(error).documentDiskDivergence === true,
				);
				assert.deepEqual(await repository.readFromDisk(), base);
			});
		});
	});

	test('opening a board with an unsaved editor shows disk and posts the plain notice', async () => {
		await withWorkspace('dirty-editor-open', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const disk = base.boardSource.replace('<!-- empty -->', '- [ ] AO-001 — Stored ticket · P2 · area:meta');
			await vscode.workspace.fs.writeFile(repository.uri(BOARD_FILE), new TextEncoder().encode(disk));
			const document = await vscode.workspace.openTextDocument(repository.uri(BOARD_FILE));
			const edit = new vscode.WorkspaceEdit();
			edit.insert(document.uri, document.positionAt(document.getText().length), '\n<!-- Unsaved editor text -->');
			assert.equal(await vscode.workspace.applyEdit(edit), true);
			const panel = Reflect.construct(BoardPanel, [boardPanelContext(), repository]) as BoardPanel;
			const messages = captureBoardMessages(panel);
			Reflect.set(panel, 'ready', true);
			try {
				await panel.setRepository(repository);
				const load = messages.find((message) => message.type === 'load');
				assert.equal(load?.bundle?.boardSource, disk);
				assert.doesNotMatch(load?.bundle?.boardSource ?? '', /Unsaved editor text/);
				assert.equal(messages.at(-1)?.type, 'loadError');
				assert.equal(messages.at(-1)?.editorDirty, true);
				assert.equal(Reflect.get(panel, 'editorWait'), true);
				assert.equal(await document.save(), true);
				await waitForDiagramEvent(() => Reflect.get(panel, 'editorWait') === false, 'The saved editor did not resume the board.');
			} finally {
				panel.dispose();
				if (document.isDirty) {await document.save();}
			}
		});
	});

	test('format on save cannot rewrite a board saved by LedgerBoard', async () => {
		await withWorkspace('format-on-save', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const document = await vscode.workspace.openTextDocument(repository.uri(BOARD_FILE));
			await vscode.window.showTextDocument(document);
			let calls = 0;
			const formatter = vscode.languages.registerDocumentFormattingEditProvider({ language: 'markdown', scheme: 'file' }, {
				provideDocumentFormattingEdits: (current) => {
					if (current.uri.toString() !== document.uri.toString()) {return [];}
					calls++;
					return [vscode.TextEdit.replace(new vscode.Range(current.positionAt(0), current.positionAt(current.getText().length)),
						current.getText().replace(/^ {4}/gm, '  '))];
				},
			});
			const config = vscode.workspace.getConfiguration('editor', document.uri);
			const old = config.inspect('formatOnSave')?.globalValue;
			try {
				await config.update('formatOnSave', true, vscode.ConfigurationTarget.Global);
				const result = await saveReviewed(repository, {
					base,
					nextBoardSource: base.boardSource.replace('<!-- empty -->', '- [ ] AO-001 — Kept formatting · P1 · area:meta\n    - **Description:** Four spaces'),
					nextConfigSource: base.configSource, saveBoard: true, saveConfig: false,
				});
				assert.match(result.boardSource, / {4}- \*\*Description:\*\* Four spaces/);
				assert.equal((await repository.readFromDisk()).boardSource, result.boardSource);
				assert.equal(calls, 0);
				assert.equal(document.isDirty, false);
				assert.doesNotThrow(() => repository.validate(result));
			} finally {
				formatter.dispose();
				await config.update('formatOnSave', old, vscode.ConfigurationTarget.Global);
			}
		});
	});

	test('a clean editor that has not caught up never blocks a disk edit and save', async () => {
		await withWorkspace('clean-editor-lag', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const document = await vscode.workspace.openTextDocument(repository.uri(BOARD_FILE));
			const external = base.boardSource.replace('<!-- empty -->', '- [ ] AO-002 — External · P2 · area:meta');
			await vscode.workspace.fs.writeFile(repository.uri(BOARD_FILE), new TextEncoder().encode(external));
			const observed = await repository.read();
			assert.equal(observed.boardSource, external);
			assert.equal(document.isDirty, false);
			const staged = await repository.stageSave({
				base, nextBoardSource: base.boardSource.replace('<!-- empty -->', '- [ ] AO-001 — Local · P1 · area:meta'),
				nextConfigSource: base.configSource, saveBoard: true, saveConfig: false, merge: true, keepNewTickets: true,
			});
			assert.match(staged.next.boardSource, /AO-001 — Local/);
			assert.match(staged.next.boardSource, /AO-002 — External/);
			const saved = await repository.saveReviewed(staged.operationId);
			assert.equal((await repository.readFromDisk()).boardSource, saved.boardSource);
		});
	});

	test('an unsaved editor waits until it is saved, then a semantic save can continue', async () => {
		await withWorkspace('dirty-editor-resume', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const document = await vscode.workspace.openTextDocument(repository.uri(BOARD_FILE));
			const edit = new vscode.WorkspaceEdit();
			edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
				base.boardSource.replace('<!-- empty -->', '- [ ] AO-002 — Editor · P2 · area:meta'));
			assert.equal(await vscode.workspace.applyEdit(edit), true);
			const request = {
				base, nextBoardSource: base.boardSource.replace('<!-- empty -->', '- [ ] AO-001 — Local · P1 · area:meta'),
				nextConfigSource: base.configSource, saveBoard: true, saveConfig: false, merge: true, keepNewTickets: true,
			};
			const panel = Reflect.construct(BoardPanel, [boardPanelContext(), repository]) as BoardPanel;
			Reflect.set(panel, 'handleMessage', () => Promise.resolve());
			await assert.rejects(repository.stageSave(request), (error: unknown) => {
				const failure = storageContract.serializeError(error);
				assert.equal(failure.message, 'An open VS Code editor has unsaved changes to the board files. Save or revert that editor to refresh the board.');
				assert.equal(failure.documentDiskDivergence, true);
				Reflect.set(panel, 'editorWait', true);
				return true;
			});
			assert.equal((await repository.readFromDisk()).boardSource, base.boardSource);
			try {
				assert.equal(await document.save(), true);
				await waitForDiagramEvent(() => Reflect.get(panel, 'editorWait') === false, 'The saved editor did not resume the board.');
				const staged = await repository.stageSave(request);
				assert.match(staged.next.boardSource, /AO-001 — Local/);
				assert.match(staged.next.boardSource, /AO-002 — Editor/);
				assert.equal((await repository.saveReviewed(staged.operationId)).boardSource, staged.next.boardSource);
			} finally {
				panel.dispose();
			}
		});
	});

	test('saving a board rejects an externally rewritten history ledger', async () => {
		await withWorkspace('stale-history', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const nextBoardSource = base.boardSource.replace(
				'<!-- empty -->',
				'- [ ] AO-001 — Recorded ticket · P1 · area:meta',
			);
			const staged = await repository.stageSave({
				base,
				nextBoardSource,
				nextConfigSource: base.configSource,
				saveBoard: true,
				saveConfig: false,
			});

			const historyDocument = await vscode.workspace.openTextDocument(repository.uri(HISTORY_FILE));
			const edit = new vscode.WorkspaceEdit();
			edit.insert(historyDocument.uri, historyDocument.positionAt(historyDocument.getText().length), '\n');
			assert.equal(await vscode.workspace.applyEdit(edit), true);
			assert.equal(await historyDocument.save(), true);

			await assert.rejects(
				repository.saveReviewed(staged.operationId),
				new RegExp(`changed.*${HISTORY_FILE}|${HISTORY_FILE}.*changed`),
			);
		});
	});

	test('semantic workspace saves retain disjoint external tickets and append-only history', async () => {
		await withWorkspace('semantic-merge', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const empty = await repository.read();
			const base = await saveReviewed(repository, {
				base: empty,
				nextBoardSource: empty.boardSource.replace('<!-- empty -->', '- [ ] AO-001 — Original ticket · P2 · area:meta'),
				nextConfigSource: empty.configSource,
				saveBoard: true,
				saveConfig: false,
			});
			const externalBoard = base.boardSource.replace('<!-- empty -->', '- [ ] AO-002 — External ticket · P2 · area:meta');
			const externalHistory = boardModel.appendHistory(base.historySource, [{
				at: '2026-04-03T12:00:00.000Z', card: 'AO-002', event: 'created', to: 'next',
				area: 'meta', priority: 'P2', title: 'External ticket',
			}]);
			for (const [file, source] of [[BOARD_FILE, externalBoard], [HISTORY_FILE, externalHistory]] as const) {
				const document = await vscode.workspace.openTextDocument(repository.uri(file));
				const edit = new vscode.WorkspaceEdit();
				edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), source);
				assert.equal(await vscode.workspace.applyEdit(edit), true);
				assert.equal(await document.save(), true);
			}
			const staged = await repository.stageSave({
				base,
				nextBoardSource: base.boardSource.replace('Original ticket', 'Local title'),
				nextConfigSource: base.configSource,
				saveBoard: true,
				saveConfig: false,
				merge: true,
			});
			assert.deepEqual(staged.conflicts, []);
			assert.equal(staged.safeChanges, true);
			assert.match(staged.next.boardSource, /AO-001 — Local title/);
			assert.match(staged.next.boardSource, /AO-002 — External ticket/);
			assert.ok(staged.next.historySource.startsWith(externalHistory));
			const result = await repository.saveReviewed(staged.operationId);
			assert.equal(result.historySource, staged.next.historySource);
			assert.deepEqual(boardModel.parseHistory(result.historySource).events.filter((event) => event.card === 'AO-001' && event.event === 'updated').map((event) => event.title), ['Local title']);
			assert.deepEqual(await repository.readFromDisk(), {
				boardSource: result.boardSource, configSource: result.configSource, historySource: result.historySource,
			});
		});
	});

	test('semantic workspace saves report the assigned number when two tickets share a proposal', async () => {
		await withWorkspace('semantic-number', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const proposal = (title: string) => base.boardSource.replace('<!-- empty -->', `- [ ] AO-001 — ${title} · P2 · area:meta`);
			const external = proposal('External proposal');
			const document = await vscode.workspace.openTextDocument(repository.uri(BOARD_FILE));
			const edit = new vscode.WorkspaceEdit();
			edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), external);
			assert.equal(await vscode.workspace.applyEdit(edit), true);
			assert.equal(await document.save(), true);
			const staged = await repository.stageSave({
				base, nextBoardSource: proposal('Local proposal'), nextConfigSource: base.configSource,
				saveBoard: true, saveConfig: false, merge: true, keepNewTickets: true,
			});
			assert.deepEqual(staged.conflicts, []);
			assert.deepEqual(staged.renames, { 'AO-001': 'AO-002' });
			assert.match(staged.next.boardSource, /AO-001 — External proposal/);
			assert.match(staged.next.boardSource, /AO-002 — Local proposal/);
			const result = await repository.saveReviewed(staged.operationId);
			assert.deepEqual(result.renames, { 'AO-001': 'AO-002' });
			assert.equal((await repository.readFromDisk()).boardSource, result.boardSource);
			assert.deepEqual(boardModel.parseHistory(result.historySource).events.filter((event) => event.card === 'AO-002').map((event) => event.title), ['Local proposal']);
		});
	});

	test('semantic workspace staging accepts rewritten history and keeps its current rows', async () => {
		await withWorkspace('semantic-history', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const history = boardModel.appendHistory(base.historySource, [{
				at: '2026-04-03T12:00:00.000Z', card: 'AO-009', event: 'created', to: 'inbox',
				area: 'meta', priority: 'P2', title: 'Existing row',
			}]);
			const document = await vscode.workspace.openTextDocument(repository.uri(HISTORY_FILE));
			const edit = new vscode.WorkspaceEdit();
			edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), history);
			assert.equal(await vscode.workspace.applyEdit(edit), true);
			assert.equal(await document.save(), true);
			const staged = await repository.stageSave({
				base,
				nextBoardSource: base.boardSource.replace('<!-- empty -->', '- [ ] AO-001 — Local · P2 · area:meta'),
				nextConfigSource: base.configSource,
				saveBoard: true,
				saveConfig: false,
				merge: true,
			});
			assert.deepEqual(staged.conflicts, []);
			assert.ok(staged.next.historySource.startsWith(history));
			const rewritten = history.replace('Existing row', 'Rewritten row');
			const rewrite = new vscode.WorkspaceEdit();
			rewrite.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), rewritten);
			assert.equal(await vscode.workspace.applyEdit(rewrite), true);
			assert.equal(await document.save(), true);
			const nextBase = { ...base, historySource: history };
			const conflict = await repository.stageSave({
				base: nextBase,
				nextBoardSource: base.boardSource.replace('<!-- empty -->', '- [ ] AO-001 — Local · P2 · area:meta'),
				nextConfigSource: base.configSource,
				saveBoard: true,
				saveConfig: false,
				merge: true,
			});
			assert.deepEqual(conflict.conflicts, []);
			assert.equal(conflict.safeChanges, true);
			assert.ok(conflict.changedFiles.includes('BOARD.md'));
			assert.ok(conflict.next.historySource.includes('Rewritten row'));
			assert.ok(!conflict.next.historySource.includes('Existing row'));
			assert.equal((await repository.readFromDisk()).historySource, rewritten);
		});
	});

	test('saving a board that fails validation leaves every file untouched', async () => {
		await withWorkspace('atomic-save', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();

			await assert.rejects(repository.stageSave({
				base,
				// area:not-a-real-label is not present in KANBAN-CONFIG.md.
				nextBoardSource: base.boardSource.replace(
					'<!-- empty -->',
					'- [ ] AO-001 — Rejected ticket · P1 · area:not-a-real-label',
				),
				nextConfigSource: base.configSource,
				saveBoard: true,
				saveConfig: false,
			}), (error: unknown) => {
				assert.equal(storageContract.serializeError(error).code, 'validation-failure');
				return true;
			});

			const afterFailure = await repository.readFromDisk();
			assert.equal(afterFailure.boardSource, base.boardSource);
			assert.equal(afterFailure.configSource, base.configSource);
			assert.equal(
				afterFailure.historySource,
				base.historySource,
				'A rejected save must not append history events.',
			);
		});

		test('retains reviewed intent and retries a proven partial workspace write', async () => {
			await withWorkspace('reviewed-partial-write', async (root) => {
				const repository = new BoardRepository(root);
				await repository.initialize();
				const base = await repository.read();
				const stage = await repository.stageSave({
					base,
					nextBoardSource: base.boardSource.replace(
						'<!-- empty -->',
						'- [ ] AO-001 — Recovery ticket · P1 · area:meta',
					),
					nextConfigSource: base.configSource,
					saveBoard: true,
					saveConfig: false,
				});
				const applyChanges = repository['applyChanges'].bind(repository);
				repository['applyChanges'] = async (changes) => {
					if (changes.has(HISTORY_FILE)) { throw new Error('Injected interruption'); }
					await applyChanges(changes);
				};
				await assert.rejects(repository.saveReviewed(stage.operationId), (error) => {
					const failure = storageContract.serializeError(error);
					assert.equal(failure.code, 'partial-write');
					assert.equal(failure.canRetry, true);
					assert.ok(failure.recovery && 'operationId' in failure.recovery);
					assert.equal(failure.recovery.operationId, stage.operationId);
					assert.equal(failure.recovery.ambiguous, false);
					assert.equal(failure.recovery.canRetry, true);
					assert.deepEqual(failure.recovery.persistedFiles, [BOARD_FILE]);
					assert.deepEqual(failure.recovery.base, base);
					assert.deepEqual(failure.recovery.next, stage.next);
					assert.deepEqual(failure.recovery.events, stage.events);
					return true;
				});
				const partial = await repository.readFromDisk();
				assert.equal(partial.boardSource, stage.next.boardSource);
				assert.equal(partial.historySource, base.historySource);
				repository['applyChanges'] = applyChanges;
				const recovered = await repository.saveReviewed(stage.operationId, true);
				assert.deepEqual(await repository.readFromDisk(), {
					boardSource: recovered.boardSource,
					configSource: recovered.configSource,
					historySource: recovered.historySource,
				});
				assert.equal(
					boardModel.parseHistory(recovered.historySource).events.length,
					boardModel.parseHistory(base.historySource).events.length + stage.events.length,
				);
			});
		});
	});

	test('existing decision note files stay byte-identical through board reads and saves', async () => {
		await withWorkspace('retired-draw-notes', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const noteFolder = vscode.Uri.joinPath(root, 'draw');
			const noteUri = vscode.Uri.joinPath(noteFolder, 'ao-001.md');
			// CRLF, a BOM and trailing spaces would all be lost by any rewrite.
			const noteBytes = new TextEncoder().encode(
				'\uFEFF<!-- ledgerboard-draw-note: v1 -->\r\n# Plan  \r\n\r\n```mermaid\r\nflowchart LR\r\n    a --> b\r\n```\r\n',
			);
			await vscode.workspace.fs.createDirectory(noteFolder);
			await vscode.workspace.fs.writeFile(noteUri, noteBytes);

			const base = await repository.read();
			await saveReviewed(repository, {
				base,
				nextBoardSource: base.boardSource.replace(
					'<!-- empty -->',
					'- [ ] AO-001 — Keep the note · P1 · area:meta',
				),
				nextConfigSource: base.configSource,
				saveBoard: true,
				saveConfig: false,
			});
			await repository.readFromDisk();

			assert.deepEqual([...await vscode.workspace.fs.readFile(noteUri)], [...noteBytes]);
			const entries = await vscode.workspace.fs.readDirectory(noteFolder);
			assert.deepEqual(entries, [['ao-001.md', vscode.FileType.File]]);
		});
	});

	test('the file watcher only reports the bundle files and disposes cleanly', async () => {
		await withWorkspace('watcher', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();

			const observed: string[] = [];
			const subscription = repository.watch((fileName) => observed.push(fileName));
			try {
				// VS Code installs watchers for folders outside the workspace
				// asynchronously, so give the provider a moment before writing.
				await new Promise((resolve) => setTimeout(resolve, 2_000));

				const bundle = await repository.readFromDisk();
				await vscode.workspace.fs.writeFile(
					repository.uri(CONFIG_FILE),
					new TextEncoder().encode(`${bundle.configSource}\n`),
				);
				// A sibling Markdown file matches the watcher glob but is not part
				// of the bundle, so it must never reach the callback.
				await vscode.workspace.fs.writeFile(
					vscode.Uri.joinPath(root, 'NOTES.md'),
					new TextEncoder().encode('# Not part of the bundle\n'),
				);

				const deadline = Date.now() + 5_000;
				while (observed.length === 0 && Date.now() < deadline) {
					await new Promise((resolve) => setTimeout(resolve, 100));
				}

				// File-system notification delivery is an operating-system service,
				// so the assertion covers the filter rather than the delivery: any
				// event that does arrive must name a bundle file and nothing else.
				const unexpected = observed.filter((fileName) => !BUNDLE_FILES.includes(
					fileName as typeof BUNDLE_FILES[number],
				));
				assert.deepEqual(
					unexpected,
					[],
					`The watcher reported files outside the bundle: ${JSON.stringify(unexpected)}`,
				);
				assert.ok(
					!observed.includes(BOARD_FILE),
					`${BOARD_FILE} never changed but the watcher reported it.`,
				);
			} finally {
				subscription.dispose();
				// Disposal must be idempotent so a panel can dispose during teardown.
				assert.doesNotThrow(() => subscription.dispose());
			}
		});
	});

	test('a burst of external writes reaches the monitor as one stable, complete bundle', async () => {
		await withWorkspace('external-burst', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.readFromDisk();
			const reports: BoardBundle[] = [];
			const failures: unknown[] = [];
			const monitor = storageContract.createExternalChangeMonitor({
				read: () => repository.readFromDisk(),
				onChange: ({ bundle }) => reports.push(bundle),
				onError: ({ error }) => failures.push(error),
			});
			monitor.acknowledge(base);
			const subscription = repository.watch((fileName) => monitor.notify(fileName as typeof BUNDLE_FILES[number]));
			try {
				await new Promise((resolve) => setTimeout(resolve, 2_000));
				const config = boardModel.parseConfig(base.configSource);
				let finalSource = base.configSource;
				for (let index = 1; index <= 5; index += 1) {
					config.workspace.name = `Burst write ${index}`;
					finalSource = boardModel.serializeConfig(base.configSource, config);
					// Every intermediate write is a truncated file, which a refresh
					// must never parse.
					const content = index < 5 ? finalSource.slice(0, finalSource.length / 2) : finalSource;
					await vscode.workspace.fs.writeFile(repository.uri(CONFIG_FILE), new TextEncoder().encode(content));
				}

				const deadline = Date.now() + 8_000;
				while (reports.length === 0 && failures.length === 0 && Date.now() < deadline) {
					await new Promise((resolve) => setTimeout(resolve, 100));
				}

				// Notification delivery is an operating-system service, so the
				// assertions cover what the monitor reports when events do arrive.
				assert.deepEqual(failures, []);
				assert.ok(reports.length <= 1, `The burst produced ${reports.length} refreshes.`);
				for (const report of reports) {
					assert.equal(report.configSource, finalSource, 'A partially written file was reported.');
					assert.doesNotThrow(() => repository.validate(report));
				}
			} finally {
				subscription.dispose();
				monitor.dispose();
			}
		});
	});

	test('a held reviewed save is not reported as an external change', async () => {
		await withWorkspace('external-own-save', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const reports: string[][] = [];
			const monitor = storageContract.createExternalChangeMonitor({
				read: () => repository.readFromDisk(),
				onChange: ({ fileNames }) => reports.push(fileNames),
				onError: () => undefined,
			});
			monitor.acknowledge(base);
			const subscription = repository.watch((fileName) => monitor.notify(fileName as typeof BUNDLE_FILES[number]));
			try {
				await new Promise((resolve) => setTimeout(resolve, 2_000));
				const config = boardModel.parseConfig(base.configSource);
				config.workspace.name = 'Saved by LedgerBoard';
				const release = monitor.hold();
				try {
					const saved = await saveReviewed(repository, {
						base,
						nextBoardSource: base.boardSource,
						nextConfigSource: boardModel.serializeConfig(base.configSource, config),
						saveBoard: false,
						saveConfig: true,
					});
					monitor.acknowledge(saved);
				} finally {
					release();
				}

				// A later external edit anchors the assertion: once it is reported,
				// a report of the earlier own save would already have arrived.
				const current = await repository.readFromDisk();
				await vscode.workspace.fs.writeFile(
					repository.uri(BOARD_FILE),
					new TextEncoder().encode(`${current.boardSource}\n`),
				);
				const deadline = Date.now() + 8_000;
				while (reports.length === 0 && Date.now() < deadline) {
					await new Promise((resolve) => setTimeout(resolve, 100));
				}
				for (const fileNames of reports) {
					assert.deepEqual(fileNames, [BOARD_FILE], 'The own configuration save was reported as external.');
				}
			} finally {
				subscription.dispose();
				monitor.dispose();
			}
		});
	});

	test('discovery falls back to descendant boards when no workspace root holds one', async () => {
		await withWorkspace('descendants', async (root) => {
			const nested = vscode.Uri.joinPath(root, 'programmes', 'alpha');
			await vscode.workspace.fs.createDirectory(nested);
			await new BoardRepository(nested).initialize();

			const discovery = await discoverBoardRepositories([{ uri: root, name: 'Outer', index: 0 }]);

			// The workspace root has no bundle, so discovery must widen its search
			// rather than reporting that the workspace holds no board at all.
			assert.equal(discovery.scope, 'workspace-descendants');
		});
	});

	test('a round trip through the model preserves byte-for-byte Markdown', async () => {
		await withWorkspace('round-trip', async (root) => {
			const repository = new BoardRepository(root);
			await repository.initialize();
			const base = await repository.read();
			const populated = base.boardSource.replace(
				'<!-- empty -->',
				'- [ ] AO-001 — Round trip ticket · P2 · area:meta\n'
					+ '    - **Description:** Stable text.',
			);

			const parsed = boardModel.parseBoard(populated);
			assert.equal(
				boardModel.serializeBoard(parsed),
				populated,
				'parseBoard then serializeBoard must not rewrite the author\'s Markdown.',
			);
			assert.equal(
				boardModel.serializeConfig(base.configSource, boardModel.parseConfig(base.configSource)),
				base.configSource,
			);
		});
	});

	test('the standard command opens the bundled BOARD-STANDARDS document', async () => {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await vscode.commands.executeCommand('ledgerBoard.openStandard');

		const deadline = Date.now() + 10_000;
		while (Date.now() < deadline) {
			const open = vscode.workspace.textDocuments.some(
				(document) => document.uri.fsPath.endsWith('BOARD-STANDARDS.md'),
			);
			const previewed = vscode.window.tabGroups.all.some((group) => group.tabs.some(
				(tab) => tab.label.includes('BOARD-STANDARDS'),
			));
			if (open || previewed) {
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		assert.fail('ledgerBoard.openStandard did not surface BOARD-STANDARDS.md.');
	});
});
