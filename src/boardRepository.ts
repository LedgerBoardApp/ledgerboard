import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  boardModel,
  type BoardDiagnostic,
  type BoardDocument,
  type BundleMigration,
  type BoardRepairStep,
  type HistoryEvent,
  type KanbanConfig,
} from './model';
import {
  BOARD_FILE,
  BOARD_TEMPLATE,
  BUNDLE_FILES,
  CONFIG_FILE,
  createConfigTemplate,
  HISTORY_FILE,
  HISTORY_TEMPLATE,
  localIsoTimestamp,
} from './templates';

const decoder = new TextDecoder();
const encoder = new TextEncoder();
export const REPAIR_BACKUP_FILE = '.ledgerboard-repair-backup.json';
export type BundleFileName = typeof BUNDLE_FILES[number];

export interface BoardBundle {
  boardSource: string;
  configSource: string;
  historySource: string;
}

export interface BundleValidation {
  board: BoardDocument;
  config: KanbanConfig;
  historyEvents: HistoryEvent[];
  cardCount: number;
  bundleVersion: number;
  declaredBundleVersion: number | null;
  requiresMigration: boolean;
  migrations: BundleMigration[];
  diagnostics: BoardDiagnostic[];
  warnings: BoardDiagnostic[];
}

export interface SaveRequest {
  base: BoardBundle;
  nextBoardSource: string;
  nextConfigSource: string;
  saveBoard: boolean;
  saveConfig: boolean;
  duplicateSources?: Record<string, string>;
}

export interface SaveResult extends BoardBundle {
  events: HistoryEvent[];
}

export interface BoardRepairPreview {
  base: BoardBundle;
  repaired: BoardBundle;
  repairs: BoardRepairStep[];
  remainingIssues: BoardRepairStep[];
  canApply: boolean;
}

export interface BoardRepairResult {
  backupFile: typeof REPAIR_BACKUP_FILE;
  changedFiles: BundleFileName[];
  validation: BundleValidation;
}

interface BoardRepairBackup {
  version: 1;
  bundle: BoardBundle;
}

/**
 * Identifies file-watcher events caused by the sources LedgerBoard just saved.
 * Expected sources remain tracked so delayed and duplicate provider events do
 * not masquerade as external edits while the user continues editing.
 */
export class OwnWriteTracker {
  private readonly expectedSources = new Map<BundleFileName, string>();

  public remember(changes: ReadonlyMap<BundleFileName, string>): void {
    for (const [fileName, source] of changes) {
      this.expectedSources.set(fileName, source);
    }
  }

  public isTracking(fileName: BundleFileName): boolean {
    return this.expectedSources.has(fileName);
  }

  public matches(fileName: BundleFileName, source: string): boolean {
    const expected = this.expectedSources.get(fileName);
    if (expected === undefined) {
      return false;
    }
    if (expected === source) {
      return true;
    }
    this.expectedSources.delete(fileName);
    return false;
  }

  public forget(fileName: BundleFileName): void {
    this.expectedSources.delete(fileName);
  }

  public forgetAll(fileNames: Iterable<BundleFileName>): void {
    for (const fileName of fileNames) {
      this.expectedSources.delete(fileName);
    }
  }
}

export class BoardRepository {
  private readonly ownWriteTracker = new OwnWriteTracker();

  public constructor(public readonly root: vscode.Uri) {}

  public get name(): string {
    return path.basename(this.root.fsPath) || this.root.fsPath;
  }

  public uri(fileName: BundleFileName): vscode.Uri {
    return vscode.Uri.joinPath(this.root, fileName);
  }

  public async initialize(): Promise<{ created: string[]; preserved: string[] }> {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Etc/UTC';
    const templates: Record<typeof BUNDLE_FILES[number], string> = {
      [BOARD_FILE]: BOARD_TEMPLATE,
      [CONFIG_FILE]: createConfigTemplate(this.name, timezone),
      [HISTORY_FILE]: HISTORY_TEMPLATE,
    };
    const created: string[] = [];
    const preserved: string[] = [];

    const results = await Promise.all(BUNDLE_FILES.map(async (fileName) => {
      const target = this.uri(fileName);
      if (await fileExists(target)) {
        return { fileName, created: false };
      } else {
        await vscode.workspace.fs.writeFile(target, encoder.encode(templates[fileName]));
        return { fileName, created: true };
      }
    }));
    results.forEach((result) => (result.created ? created : preserved).push(result.fileName));

    this.validate(await this.readFromDisk());
    return { created, preserved };
  }

  public async exists(timeoutMs?: number): Promise<boolean> {
    const results = await Promise.all(BUNDLE_FILES.map((fileName) => fileExists(this.uri(fileName), timeoutMs)));
    return results.every(Boolean);
  }

  public async read(): Promise<BoardBundle> {
    const documents = await Promise.all(BUNDLE_FILES.map((fileName) => vscode.workspace.openTextDocument(this.uri(fileName))));
    return {
      boardSource: documents[0].getText(),
      configSource: documents[1].getText(),
      historySource: documents[2].getText(),
    };
  }

  public async readFromDisk(): Promise<BoardBundle> {
    const contents = await Promise.all(BUNDLE_FILES.map((fileName) => vscode.workspace.fs.readFile(this.uri(fileName))));
    return {
      boardSource: decoder.decode(contents[0]),
      configSource: decoder.decode(contents[1]),
      historySource: decoder.decode(contents[2]),
    };
  }

  public validate(bundle: BoardBundle): BundleValidation {
    return boardModel.validateBundleSources(bundle.boardSource, bundle.configSource, bundle.historySource);
  }

  public async normalizeBoard(expectedSource?: string): Promise<{ changed: boolean; diagnostics: BoardDiagnostic[] }> {
    const current = await this.read();
    if (expectedSource !== undefined && current.boardSource !== expectedSource) {
      throw new Error(`${BOARD_FILE} changed outside LedgerBoard. Reload before normalizing.`);
    }

    const normalized = boardModel.normalizeBoardSource(current.boardSource);
    if (!normalized.changed) {
      return { changed: false, diagnostics: normalized.diagnostics };
    }

    await this.applyChanges(new Map<BundleFileName, string>([[BOARD_FILE, normalized.source]]));
    return { changed: true, diagnostics: normalized.diagnostics };
  }

  public async previewRepair(): Promise<BoardRepairPreview> {
    const base = await this.read();
    const plan = boardModel.planBundleRepair(base.boardSource, base.configSource, base.historySource);
    return {
      base,
      repaired: {
        boardSource: plan.boardSource,
        configSource: plan.configSource,
        historySource: plan.historySource,
      },
      repairs: plan.repairs,
      remainingIssues: plan.remainingIssues,
      canApply: plan.canApply,
    };
  }

  public async applyRepair(preview: BoardRepairPreview): Promise<BoardRepairResult> {
    const current = await this.read();
    if (!bundlesMatch(current, preview.base)) {
      throw new Error('A board file changed outside LedgerBoard. Review the repair plan again before applying it.');
    }
    if (!preview.canApply) {
      throw new Error('LedgerBoard cannot apply a repair plan that still has unresolved issues.');
    }

    this.validate(preview.repaired);
    const changes = changedBundleFiles(current, preview.repaired);
    if (changes.size === 0) {
      throw new Error('LedgerBoard repair plan does not change any board files.');
    }

    await this.writeRepairBackup(current);
    let validation: BundleValidation;
    try {
      await this.applyChanges(changes);
      const applied = await this.readFromDisk();
      if (!bundlesMatch(applied, preview.repaired)) {
        throw new Error('The persisted board bundle differs from the reviewed repair preview.');
      }
      validation = this.validate(applied);
    } catch (error) {
      try {
        await this.restoreLatestRepairBackup();
      } catch (restoreError) {
        throw new Error(
          `LedgerBoard could not apply the repair and could not restore the backup: ${errorMessage(error)} `
          + `Restore error: ${errorMessage(restoreError)}`,
        );
      }
      throw new Error(`LedgerBoard could not apply the repair. The original board files were restored: ${errorMessage(error)}`);
    }

    return {
      backupFile: REPAIR_BACKUP_FILE,
      changedFiles: [...changes.keys()],
      validation,
    };
  }

  public async restoreLatestRepairBackup(): Promise<BoardBundle> {
    const backup = await this.readRepairBackup();
    await this.applyChanges(new Map<BundleFileName, string>([
      [BOARD_FILE, backup.boardSource],
      [CONFIG_FILE, backup.configSource],
      [HISTORY_FILE, backup.historySource],
    ]));
    return backup;
  }

  public async readRepairBackup(): Promise<BoardBundle> {
    let source: string;
    try {
      source = decoder.decode(await vscode.workspace.fs.readFile(this.repairBackupUri()));
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
        throw new Error(`No ${REPAIR_BACKUP_FILE} file exists for this board.`);
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch (error) {
      throw new Error(`Cannot read ${REPAIR_BACKUP_FILE}: ${errorMessage(error)}`);
    }
    if (!isRepairBackup(parsed)) {
      throw new Error(`Cannot read ${REPAIR_BACKUP_FILE}: it does not contain a board repair backup.`);
    }
    return parsed.bundle;
  }

  public async save(request: SaveRequest): Promise<SaveResult> {
    const current = await this.read();
    if (request.saveBoard && current.boardSource !== request.base.boardSource) {
      throw new Error(`${BOARD_FILE} changed outside LedgerBoard. Reload before saving.`);
    }
    if (request.saveConfig && current.configSource !== request.base.configSource) {
      throw new Error(`${CONFIG_FILE} changed outside LedgerBoard. Reload before saving.`);
    }
    if (request.saveConfig) {
      const contract = this.validate(current);
      if (contract.requiresMigration) {
        throw new Error(
          `${CONFIG_FILE} requires a previewed bundle format migration. `
          + 'Review and apply Repair Board Bundle before saving configuration changes.',
        );
      }
    }

    const nextBoardSource = request.saveBoard ? request.nextBoardSource : current.boardSource;
    const nextConfigSource = request.saveConfig ? request.nextConfigSource : current.configSource;
    const beforeBoard = boardModel.parseBoard(current.boardSource);
    const afterBoard = boardModel.parseBoard(nextBoardSource);
    boardModel.parseConfig(nextConfigSource);
    if (!request.saveBoard && request.duplicateSources && Object.keys(request.duplicateSources).length > 0) {
      throw new Error('Duplicate source metadata requires a board save.');
    }
    const events = request.saveBoard
      ? boardModel.diffBoardEvents(
        beforeBoard,
        afterBoard,
        localIsoTimestamp(),
        request.duplicateSources,
      )
      : [];

    if (events.length > 0 && current.historySource !== request.base.historySource) {
      throw new Error(`${HISTORY_FILE} changed outside LedgerBoard. Reload before saving.`);
    }

    const nextHistorySource = boardModel.appendHistory(current.historySource, events);
    const nextBundle = { boardSource: nextBoardSource, configSource: nextConfigSource, historySource: nextHistorySource };
    this.validate(nextBundle);

    const changes = new Map<BundleFileName, string>();
    if (request.saveBoard) {changes.set(BOARD_FILE, nextBoardSource);}
    if (request.saveConfig) {changes.set(CONFIG_FILE, nextConfigSource);}
    if (events.length > 0) {changes.set(HISTORY_FILE, nextHistorySource);}
    await this.applyChanges(changes);

    return { ...nextBundle, events };
  }

  public watch(onChange: (fileName: string) => void): vscode.Disposable {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.root, '*.md'));
    const reportChange = (uri: vscode.Uri) => {
      const fileName = bundleFileName(uri);
      if (fileName && this.shouldReportChange(fileName, uri)) {
        onChange(fileName);
      }
    };
    const reportDeletion = (uri: vscode.Uri) => {
      const fileName = bundleFileName(uri);
      if (!fileName) {
        return;
      }
      this.ownWriteTracker.forget(fileName);
      onChange(fileName);
    };
    return vscode.Disposable.from(
      watcher,
      watcher.onDidChange(reportChange),
      watcher.onDidCreate(reportChange),
      watcher.onDidDelete(reportDeletion),
    );
  }

  private shouldReportChange(fileName: BundleFileName, uri: vscode.Uri): boolean {
    if (!this.ownWriteTracker.isTracking(fileName)) {
      return true;
    }
    const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
    if (!document) {
      this.ownWriteTracker.forget(fileName);
      return true;
    }
    return !this.ownWriteTracker.matches(fileName, document.getText());
  }

  private async applyChanges(changes: ReadonlyMap<BundleFileName, string>): Promise<void> {
    if (changes.size === 0) {return;}

    this.ownWriteTracker.remember(changes);
    let completed = false;
    try {
      const edit = new vscode.WorkspaceEdit();
      const documents: vscode.TextDocument[] = [];
      for (const [fileName, content] of changes) {
        const document = await vscode.workspace.openTextDocument(this.uri(fileName));
        documents.push(document);
        edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), content);
      }

      if (!await vscode.workspace.applyEdit(edit)) {
        throw new Error('VS Code rejected the Markdown workspace edit.');
      }
      const saved = await Promise.all(documents.map((document) => document.save()));
      if (saved.some((result) => !result)) {
        throw new Error('One or more Markdown files could not be saved.');
      }
      completed = true;
    } finally {
      if (!completed) {
        this.ownWriteTracker.forgetAll(changes.keys());
      }
    }
  }

  private repairBackupUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.root, REPAIR_BACKUP_FILE);
  }

  private async writeRepairBackup(bundle: BoardBundle): Promise<void> {
    const backup: BoardRepairBackup = { version: 1, bundle };
    await vscode.workspace.fs.writeFile(
      this.repairBackupUri(),
      encoder.encode(`${JSON.stringify(backup, null, 2)}\n`),
    );
  }
}

function bundlesMatch(left: BoardBundle, right: BoardBundle): boolean {
  return left.boardSource === right.boardSource
    && left.configSource === right.configSource
    && left.historySource === right.historySource;
}

function changedBundleFiles(current: BoardBundle, repaired: BoardBundle): Map<BundleFileName, string> {
  const changes = new Map<BundleFileName, string>();
  if (current.boardSource !== repaired.boardSource) {
    changes.set(BOARD_FILE, repaired.boardSource);
  }
  if (current.configSource !== repaired.configSource) {
    changes.set(CONFIG_FILE, repaired.configSource);
  }
  if (current.historySource !== repaired.historySource) {
    changes.set(HISTORY_FILE, repaired.historySource);
  }
  return changes;
}

function isRepairBackup(value: unknown): value is BoardRepairBackup {
  if (!value || typeof value !== 'object' || !('version' in value) || !('bundle' in value)) {
    return false;
  }
  if (value.version !== 1 || !value.bundle || typeof value.bundle !== 'object') {
    return false;
  }
  const bundle = value.bundle;
  return 'boardSource' in bundle && typeof bundle.boardSource === 'string'
    && 'configSource' in bundle && typeof bundle.configSource === 'string'
    && 'historySource' in bundle && typeof bundle.historySource === 'string';
}

function bundleFileName(uri: vscode.Uri): BundleFileName | undefined {
  const name = path.basename(uri.fsPath);
  return BUNDLE_FILES.find((fileName) => fileName === name);
}

export async function readUtf8(uri: vscode.Uri): Promise<string> {
  return decoder.decode(await vscode.workspace.fs.readFile(uri));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fileExists(uri: vscode.Uri, timeoutMs?: number): Promise<boolean> {
  const operation = (async () => {
    try {
      await vscode.workspace.fs.stat(uri);
      return true;
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {return false;}
      throw error;
    }
  })();
  return timeoutMs === undefined ? operation : withTimeout(operation, timeoutMs, false);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
