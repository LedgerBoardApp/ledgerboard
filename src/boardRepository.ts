import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import {
  boardModel,
  type BoardDiagnostic,
  type BoardDocument,
  type BundleMigration,
  type BoardRepairStep,
  type BundleMergePlan,
  type BundleSavePlan,
  type HistoryEvent,
  type KanbanConfig,
} from './model';
import {
  storageContract,
  type BoardBundle,
  type BundleSaveRequest,
  type ReviewedBundleSave,
  type ReviewedSaveRecovery,
  type BundleSnapshot,
  type StorageAdapterContract,
  type StorageAdapterDescriptor,
  type StorageTarget,
} from './storageAdapter';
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

export type { BoardBundle, BundleSnapshot } from './storageAdapter';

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

export type SaveRequest = BundleSaveRequest;

export interface SaveResult extends BoardBundle {
  events: HistoryEvent[];
  renames?: Record<string, string>;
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

function throwIfSaveAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) {return;}
  if (typeof signal.throwIfAborted === 'function') {
    signal.throwIfAborted();
  }
  const error = new Error('The save operation was cancelled.');
  error.name = 'AbortError';
  throw error;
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

export class BoardRepository implements StorageAdapterContract {
  private readonly ownWriteTracker = new OwnWriteTracker();
  private connected = true;
  private stagedSave: ReviewedBundleSave | undefined;
  private stagedRecovery: ReviewedSaveRecovery | undefined;
  public readonly descriptor: StorageAdapterDescriptor = storageContract.createDescriptor(
    'vscode-workspace',
    {
      directoryPersistence: true,
      externalChangeDetection: true,
      revisions: false,
      offlineQueueing: false,
      deletion: false,
      multiFileTransactions: false,
      conditionalWrite: false,
    },
  );

  public constructor(public readonly root: vscode.Uri) {}

  public get name(): string {
    return path.basename(this.root.fsPath) || this.root.fsPath;
  }

  public uri(fileName: BundleFileName): vscode.Uri {
    return vscode.Uri.joinPath(this.root, fileName);
  }

  public async initialize(): Promise<{ created: string[]; preserved: string[] }> {
    this.connected = true;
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

  public async create(): Promise<{ created: string[]; preserved: string[] }> {
    return this.initialize();
  }

  public async exists(timeoutMs?: number): Promise<boolean> {
    const results = await Promise.all(BUNDLE_FILES.map((fileName) => fileExists(this.uri(fileName), timeoutMs)));
    return results.every(Boolean);
  }

  public async read(): Promise<BoardBundle> {
    this.assertConnected('read');
    const documents = await Promise.all(BUNDLE_FILES.map(async (fileName) => {
      try {
        return await vscode.workspace.openTextDocument(this.uri(fileName));
      } catch (error) {
        if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
          throw new storageContract.MissingBundleFileError(fileName);
        }
        throw error;
      }
    }));
    return {
      boardSource: documents[0].getText(),
      configSource: documents[1].getText(),
      historySource: documents[2].getText(),
    };
  }

  public async discover(): Promise<StorageTarget[]> {
    if (!await this.exists()) {
      return [];
    }
    return [{ id: this.root.toString(), name: this.name }];
  }

  public async open(target?: StorageTarget): Promise<BundleSnapshot> {
    if (target && target.id !== this.root.toString()) {
      throw new storageContract.UnsupportedStorageOperationError(
        this.descriptor.adapterId,
        'open',
      );
    }
    this.connected = true;
    try {
      const bundle = await this.read();
      this.validate(bundle);
      return bundle;
    } catch (error) {
      this.connected = false;
      throw error;
    }
  }

  public async readFromDisk(): Promise<BoardBundle> {
    this.assertConnected('read');
    const contents = await Promise.all(BUNDLE_FILES.map(async (fileName) => {
      try {
        return await vscode.workspace.fs.readFile(this.uri(fileName));
      } catch (error) {
        if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
          throw new storageContract.MissingBundleFileError(fileName);
        }
        throw error;
      }
    }));
    return {
      boardSource: decoder.decode(contents[0]),
      configSource: decoder.decode(contents[1]),
      historySource: decoder.decode(contents[2]),
    };
  }

  public async assertDocumentDiskSynchronized(): Promise<void> {
    const document = await this.read();
    const disk = await this.readFromDisk();
    if (!bundlesMatch(document, disk)) {
      throw new storageContract.SaveConflictError(
        disk,
        document,
        document,
        document,
        null,
        { currentLabel: 'Stored files', expectedLabel: 'Open editor buffers' },
      );
    }
  }

  public validate(bundle: BoardBundle): BundleValidation {
    return boardModel.validateBundleSources(bundle.boardSource, bundle.configSource, bundle.historySource);
  }

  public async reload(): Promise<BundleSnapshot> {
    const bundle = await this.read();
    this.validate(bundle);
    return bundle;
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
  }

  public async export(): Promise<never> {
    throw new storageContract.UnsupportedStorageOperationError(
      this.descriptor.adapterId,
      'export',
    );
  }

  public async normalizeBoard(expectedSource?: string): Promise<{ changed: boolean; diagnostics: BoardDiagnostic[] }> {
    this.assertConnected('normalize');
    const current = await this.read();
    if (expectedSource !== undefined && current.boardSource !== expectedSource) {
      throw new Error(`${BOARD_FILE} changed outside LedgerBoard. Reload before tidying it.`);
    }

    const normalized = boardModel.normalizeBoardSource(current.boardSource);
    if (!normalized.changed) {
      return { changed: false, diagnostics: normalized.diagnostics };
    }

    await this.applyChanges(new Map<BundleFileName, string>([[BOARD_FILE, normalized.source]]));
    return { changed: true, diagnostics: normalized.diagnostics };
  }

  public async previewRepair(): Promise<BoardRepairPreview> {
    this.assertConnected('repair');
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
    this.assertConnected('repair');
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
        throw new Error('The board files in the folder differ from the repair you checked.');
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
    this.assertConnected('restore');
    const backup = await this.readRepairBackup();
    await this.applyChanges(new Map<BundleFileName, string>([
      [BOARD_FILE, backup.boardSource],
      [CONFIG_FILE, backup.configSource],
      [HISTORY_FILE, backup.historySource],
    ]));
    return backup;
  }

  public async hasRepairBackup(): Promise<boolean> {
    this.assertConnected('restore');
    return fileExists(this.repairBackupUri());
  }

  public async readRepairBackup(): Promise<BoardBundle> {
    this.assertConnected('restore');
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

  public async stageSave(
    request: SaveRequest,
    options: { signal?: AbortSignal } = {},
  ): Promise<ReviewedBundleSave> {
    throwIfSaveAborted(options.signal);
    if (this.stagedRecovery) {
      throw new Error('Resolve the incomplete save before staging another replacement.');
    }
    const eventTimestamp = localIsoTimestamp();
    let plan: BundleSavePlan | BundleMergePlan;
    let mergeCurrent: BoardBundle | undefined;
    try {
      if (request.replaceInvalid) {
        plan = boardModel.planBundleSave({ ...request, current: request.base, at: eventTimestamp });
      } else if (request.merge) {
        const current = await this.read();
        const disk = await this.readFromDisk();
        if (!bundlesMatch(current, disk)) {
          throw new storageContract.SaveConflictError(disk, current, request.base, request.base, null,
            { currentLabel: 'Stored files', expectedLabel: 'Open editor buffers' });
        }
        mergeCurrent = current;
        plan = boardModel.planBundleMergeSave({ request, current, at: eventTimestamp });
      } else {
        plan = boardModel.planBundleSave({
          ...request,
          recovery: undefined,
          current: request.base,
          at: eventTimestamp,
        });
      }
    } catch (error) {
      if (request.merge && error instanceof storageContract.SaveConflictError) {throw error;}
      throw new storageContract.BundleStorageError(
        error instanceof Error
          ? error.message
          : 'The board files could not be checked.',
        'validation-failure',
      );
    }
    throwIfSaveAborted(options.signal);
    const current = await this.read();
    throwIfSaveAborted(options.signal);
    const disk = await this.readFromDisk();
    throwIfSaveAborted(options.signal);
    if (!bundlesMatch(current, disk)) {
      throw new storageContract.SaveConflictError(
        disk,
        current,
        request.base,
        plan.bundle,
        null,
        { currentLabel: 'Stored files', expectedLabel: 'Open editor buffers' },
      );
    }
    if (request.merge && !request.replaceInvalid && mergeCurrent && !bundlesMatch(mergeCurrent, current)) {
      plan = boardModel.planBundleMergeSave({ request, current, at: eventTimestamp });
    }
    const stage = {
      operationId: randomUUID(),
      base: request.base,
      current,
      next: plan.bundle,
      events: plan.events,
      changedFiles: [...changedBundleFiles(current, plan.bundle).keys()],
      eventTimestamp,
      ...(request.replaceInvalid ? { conflicts: [], changes: [], safeChanges: true, semantic: true }
        : 'conflicts' in plan ? { conflicts: plan.conflicts, changes: plan.changes, safeChanges: plan.safeChanges, semantic: true,
          ...(plan.renames ? { renames: plan.renames } : {}) } : {}),
    };
    throwIfSaveAborted(options.signal);
    this.stagedSave = stage;
    return stage;
  }

  public async save(_request: SaveRequest): Promise<SaveResult> {
    throw new storageContract.UnsupportedStorageOperationError(
      this.descriptor.adapterId,
      'unreviewed save',
    );
  }

  public async saveReviewed(
    operationId: string,
    retry = false,
    options: { signal?: AbortSignal } = {},
  ): Promise<SaveResult> {
    throwIfSaveAborted(options.signal);
    const stage = this.stagedSave;
    if (!stage || stage.operationId !== operationId) {
      throw new Error('The save you checked is no longer available. Check it again.');
    }
    if (!stage.semantic && stage.current.historySource !== stage.base.historySource) {
      throw new Error('KANBAN-HISTORY.md changed. Reload or compare before saving; history cannot be replaced.');
    }
    if (retry && (
      !this.stagedRecovery
      || this.stagedRecovery.ambiguous
      || !this.stagedRecovery.canRetry
    )) {
      throw new Error('This save cannot be retried safely. Compare or export before reloading.');
    }
    if (!retry && this.stagedRecovery) {
      throw new Error('Resolve the incomplete save before replacing the board files.');
    }
    try {
      await storageContract.commitReviewedBundle({
        adapterId: this.descriptor.adapterId,
        capabilities: this.descriptor.capabilities,
        operationId,
        eventTimestamp: stage.eventTimestamp,
        base: stage.base,
        reviewed: stage.current,
        next: stage.next,
        events: stage.events,
        changedFiles: stage.changedFiles,
        validate: (bundle) => this.validate(bundle),
        recovery: retry ? this.stagedRecovery : undefined,
        signal: options.signal,
        read: async () => {
          const document = await this.read();
          const disk = await this.readFromDisk();
          if (!bundlesMatch(document, disk)) {
            throw new storageContract.SaveConflictError(
              disk,
              document,
              stage.base,
              stage.next,
              null,
              { currentLabel: 'Stored files', expectedLabel: 'Open editor buffers' },
            );
          }
          return document;
        },
        writeFile: async (fileName, source) => {
          await this.applyChanges(new Map<BundleFileName, string>([[fileName, source]]));
        },
      });
    } catch (error) {
      const failure = storageContract.serializeError(error);
      if (failure.recovery && 'operationId' in failure.recovery) {
        this.stagedRecovery = failure.recovery;
      }
      throw error;
    }
    throwIfSaveAborted(options.signal);
    this.stagedSave = undefined;
    this.stagedRecovery = undefined;
    return { ...stage.next, events: stage.events, ...(stage.renames ? { renames: stage.renames } : {}) };
  }

  public discardStagedSave(): void {
    this.stagedSave = undefined;
    this.stagedRecovery = undefined;
  }

  public restoreReviewedSave(recovery: ReviewedSaveRecovery): void {
    this.stagedSave = {
      operationId: recovery.operationId,
      base: recovery.base,
      current: recovery.reviewed,
      next: recovery.next,
      events: recovery.events,
      changedFiles: [...changedBundleFiles(recovery.reviewed, recovery.next).keys()],
      eventTimestamp: recovery.eventTimestamp,
    };
    this.stagedRecovery = recovery;
  }

  public watch(onChange: (fileName: string) => void): vscode.Disposable {
    this.assertConnected('watch');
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
    for (const [fileName, content] of changes) {
      const change = new Map<BundleFileName, string>([[fileName, content]]);
      this.ownWriteTracker.remember(change);
      let completed = false;
      let committed = false;
      try {
        const edit = new vscode.WorkspaceEdit();
        const document = await vscode.workspace.openTextDocument(this.uri(fileName));
        const originalSource = document.getText();
        edit.replace(
          document.uri,
          new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
          content,
        );
        if (!await vscode.workspace.applyEdit(edit)) {
          throw new Error('VS Code rejected the Markdown workspace edit.');
        }
        try {
          if (!await document.save()) {
            throw new Error(`${fileName} could not be saved.`);
          }
          completed = true;
        } catch (error) {
          const persistedSource = decoder.decode(
            await vscode.workspace.fs.readFile(this.uri(fileName)),
          );
          committed = persistedSource === content;
          if (!committed && document.getText() !== originalSource) {
            const revert = new vscode.WorkspaceEdit();
            revert.replace(
              document.uri,
              new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
              originalSource,
            );
            if (!await vscode.workspace.applyEdit(revert)) {
              throw new Error(`The in-memory ${fileName} edit could not be restored after a failed save.`);
            }
          }
          throw error;
        }
      } finally {
        if (!completed && !committed) {
          this.ownWriteTracker.forget(fileName);
        }
      }
    }
  }

  private assertConnected(operation: string): void {
    if (!this.connected) {
      throw new storageContract.DisconnectedStorageError(this.descriptor.adapterId, operation);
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
