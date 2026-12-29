import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { BoardRepository, EDITOR_DIRTY_MESSAGE, readUtf8, type BoardBundle, type BundleValidation, type SaveRequest } from './boardRepository';
import { stampExtensionBuildInfo } from './buildInfo';
import { createVsCodeDiagramDriveHost, createVsCodeDiagramOneDriveConnect } from './diagramCloudHosts';
import { diagramDriveReply, type DiagramDriveHost } from './diagramDriveBridge';
import { diagramExportTypes, DiagramFileError, DiagramFileStore, diagramTreeRules, isDiagramExportFormat, type DiagramFile } from './diagramFiles';
import { DiagramModelRequests } from './diagramModel';
import { DiagramOneDriveHost, type ConnectDiagramOneDrive, type DiagramOneDriveSession } from './diagramOneDriveHost';
import { startupProfile } from './startupProfile';
import { BUNDLE_FILES } from './templates';
import {
  storageContract,
  type BundleSaveRecovery,
  type ExternalChangeMonitor,
  type ReviewedSaveRecovery,
  type StorageBundleFile,
} from './storageAdapter';

const projectFiles = require('../src/webview/project-files.js') as {
  ICON_ENTRIES: number; ICON_FILE: number; ICON_TOTAL: number; iconArchive(file: { name: string; size: number; slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> } }): Promise<{
    entries: { path: string }[]; provider: string | null; skipped?: number; read(entry: { path: string }): Promise<string>;
  }>; iconPath(path: string): boolean; iconProvider(path: string): string | null;
};

const iconProviders = ['azure', 'aws', 'google'];

function missingIconFile(error: unknown): boolean {
  return error instanceof vscode.FileSystemError && error.code === 'FileNotFound';
}

export class BoardPanel implements vscode.Disposable {
  private static current: BoardPanel | undefined;
  private static readonly saveRecoveries = new Map<string, BundleSaveRecovery | ReviewedSaveRecovery>();
  private static readonly boardQuestions = new Map<string, unknown[]>();

  private repository: BoardRepository | undefined;
  private requestedRepository: BoardRepository | undefined;
  private readonly diagrams = new DiagramFileStore();
  private readonly diagramModels = new DiagramModelRequests();
  private readonly diagramOneDrive: DiagramOneDriveHost;
  private diagramWatcher: vscode.Disposable | undefined;
  private diagramTreeWatcher: { root: string; watcher: vscode.Disposable } | undefined;
  private pendingDiagramMessage: Record<string, unknown> | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private watcher: vscode.Disposable | undefined;
  private externalChanges: ExternalChangeMonitor | undefined;
  private editorWait = false;
  private ready = false;
  private boardLoaded = false;
  private openNewCardWhenReady = false;
  private loadGeneration = 0;
  private activeSaveOperation: {
    requestId: string;
    controller: AbortController;
  } | undefined;

  private constructor(
    private readonly context: vscode.ExtensionContext,
    repository: BoardRepository | undefined,
    connectDiagramOneDrive?: ConnectDiagramOneDrive,
    private readonly diagramDriveHost: DiagramDriveHost = createVsCodeDiagramDriveHost(),
    private readonly pickDiagramIcons: (options: vscode.OpenDialogOptions) => Thenable<vscode.Uri[] | undefined> = options => vscode.window.showOpenDialog(options),
  ) {
    this.repository = repository;
    this.diagramOneDrive = new DiagramOneDriveHost(createDiagramOneDriveSession(connectDiagramOneDrive ?? createVsCodeDiagramOneDriveConnect()));
    this.panel = vscode.window.createWebviewPanel(
      'ledgerBoard.board',
      panelTitle(repository),
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
      },
    );
    startupProfile.mark('panel-created');

    this.panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
    this.panel.webview.onDidReceiveMessage((message) => this.handleMessage(message), undefined, this.disposables);
    void this.initializeHtml();
    this.startWatching();
  }

  public static show(context: vscode.ExtensionContext, repository: BoardRepository): BoardPanel {
    if (BoardPanel.current) {
      const current = BoardPanel.current;
      current.panel.reveal(vscode.ViewColumn.One);
      void current.setRepository(repository).catch((error) => {
        if (BoardPanel.current === current) {void current.postLoadError(error);}
      });
      return current;
    }

    BoardPanel.current = new BoardPanel(context, repository);
    return BoardPanel.current;
  }

  /**
   * Opens the Diagrams view, reusing the board panel when one is open. It
   * never initializes or opens a board. With a URI, that diagram is opened.
   */
  public static async showDiagrams(
    context: vscode.ExtensionContext,
    uri?: vscode.Uri,
    connectDiagramOneDrive?: ConnectDiagramOneDrive,
    diagramDriveHost?: DiagramDriveHost,
  ): Promise<DiagramFile | undefined> {
    if (BoardPanel.current) {
      BoardPanel.current.panel.reveal(vscode.ViewColumn.One);
    } else {
      BoardPanel.current = new BoardPanel(context, undefined, connectDiagramOneDrive, diagramDriveHost);
    }
    const panel = BoardPanel.current;
    const file = uri ? await panel.diagrams.open(uri) : undefined;
    await panel.postWhenReady(file ? { type: 'showDiagrams', file } : { type: 'showDiagrams' });
    return file;
  }

  private async postWhenReady(message: Record<string, unknown>): Promise<void> {
    if (this.ready) {
      await this.panel.webview.postMessage(message);
    } else {
      this.pendingDiagramMessage = message;
    }
  }

  public openNewCard(): void {
    startupProfile.mark('new-card-requested');
    if (this.ready && this.boardLoaded) {
      void this.postBoardMessage({ type: 'openNewCard' });
      startupProfile.mark('new-card-posted');
    } else {
      this.openNewCardWhenReady = true;
    }
  }

  public static async refreshAfterMaintenance(): Promise<void> {
    const current = BoardPanel.current;
    if (!current || (!current.repository && !current.requestedRepository)) {return;}
    try {
      await current.load();
    } catch (error) {
      if (BoardPanel.current === current) {await current.postLoadError(error);}
    }
  }

  public async setRepository(repository: BoardRepository): Promise<void> {
    const generation = this.beginLoad();
    this.requestedRepository = repository;
    let bundle: BoardBundle | undefined;
    try {
      const read = await this.readForDisplay(repository);
      bundle = read.bundle;
      if (!this.isLatestLoad(generation)) {return;}
      const validation = repository.validate(bundle);
      if (!await this.selectRepository(repository, generation)) {return;}
      if (this.ready) {
        await this.postBundle(repository, bundle, validation, generation);
        if (read.dirty) {await this.postLoadError(new Error(EDITOR_DIRTY_MESSAGE));}
      }
    } catch (error) {
      if (!this.isLatestLoad(generation)) {return;}
      if (this.repository?.root.toString() !== repository.root.toString()) {
        this.openNewCardWhenReady = false;
      }
      if (bundle && error && typeof error === 'object') {Object.assign(error, bundle);}
      throw error;
    }
  }

  public dispose(): void {
    if (BoardPanel.current === this) {BoardPanel.current = undefined;}
    this.loadGeneration += 1;
    this.boardLoaded = false;
    this.openNewCardWhenReady = false;
    this.requestedRepository = undefined;
    this.activeSaveOperation?.controller.abort();
    this.diagramModels.dispose();
    void this.repository?.disconnect();
    if (this.diagramDriveHost) {
      void this.diagramDriveHost.dispose().then(({ ok }) => {
        if (!ok) {void vscode.window.showWarningMessage('LedgerBoard disconnected locally but could not confirm Google Drive broker revocation.');}
      });
    }
    this.watcher?.dispose();
    this.diagramWatcher?.dispose();
    this.diagramTreeWatcher?.watcher.dispose();
    this.diagramTreeWatcher = undefined;
    void this.diagramOneDrive.dispose().catch(() => {
      void vscode.window.showWarningMessage('LedgerBoard could not close the OneDrive diagram session cleanly.');
    });
    while (this.disposables.length > 0) {this.disposables.pop()?.dispose();}
  }

  private requireRepository(): BoardRepository {
    if (!this.repository) {throw new Error('Open a board folder first. Diagrams do not need one.');}
    return this.repository;
  }

  private async initializeHtml(): Promise<void> {
    try {
      this.panel.webview.html = await this.getHtml();
      startupProfile.mark('html-assigned');
    } catch (error) {
      void vscode.window.showErrorMessage(`LedgerBoard could not open: ${errorMessage(error)}`);
      this.panel.dispose();
    }
  }

  private async handleMessage(message: {
    type?: string;
    request?: SaveRequest;
    operationId?: string;
    discardRecovery?: boolean;
    requestId?: string;
    external?: boolean;
    fileNames?: StorageBundleFile[];
    fileName?: string;
    line?: number;
    fileId?: string;
    expectedSource?: string;
    source?: string;
    suggestedName?: string;
    format?: string;
    id?: string;
    otherId?: string;
    parent?: string;
    version?: string;
    path?: string;
    name?: string;
    create?: boolean;
    mode?: 'app-folder' | 'my-drive';
    config?: { clientId?: string; tenant?: string };
    repository?: string;
    branch?: string;
    expectedSha?: string;
    bundle?: { boardSource: string; configSource: string; historySource: string };
    expected?: Record<string, string>;
    board?: boolean;
    payload?: unknown;
    folder?: string;
    unique?: boolean;
    at?: number;
    questions?: unknown[];
  }): Promise<void> {
    if (message.type === 'startupTiming') {
      if (typeof message.name === 'string' && typeof message.at === 'number') {
        startupProfile.mark(`webview:${message.name}`, message.at);
      }
      return;
    }
    if (message.type?.startsWith('diagramDrive')) {
      await this.panel.webview.postMessage(await diagramDriveReply(message, this.diagramDriveHost));
      return;
    }
    if (message.type?.startsWith('diagram')) {
      if (await this.diagramOneDrive.handle(message, (reply) => this.panel.webview.postMessage(reply))) {return;}
      await this.handleDiagramMessage(message);
      return;
    }
    let saveOperation: BoardPanel['activeSaveOperation'];
    try {
      switch (message.type) {
        case 'boardQuestions': {
          const repository = this.repository;
          if (!repository) {break;}
          const key = repository.root.toString();
          const value = message.questions ?? [];
          if (value.length) {
            BoardPanel.boardQuestions.set(key, value);
            await this.context.workspaceState?.update(`ledgerboard.questions:${key}`, value);
          } else {
            BoardPanel.boardQuestions.delete(key);
            await this.context.workspaceState?.update(`ledgerboard.questions:${key}`, undefined);
          }
          break;
        }
        case 'ready':
          this.ready = true;
          startupProfile.mark('webview-ready');
          if (this.repository || this.requestedRepository) {await this.load();}
          else {
            const root = this.diagramRoot();
            if (root) {await this.panel.webview.postMessage({ type: 'diagramWorkspace', name: root.path.split('/').at(-1) });}
          }
          if (this.pendingDiagramMessage) {
            await this.panel.webview.postMessage(this.pendingDiagramMessage);
            this.pendingDiagramMessage = undefined;
          }
          break;
        case 'initializeDiagramBoard':
          if (!this.repository) {
            const root = this.requireDiagramRoot();
            const repository = new BoardRepository(root);
            await repository.initialize();
            await this.setRepository(repository);
          }
          break;
        case 'reload':
          if (message.external) {
            await this.reloadAfterExternalChange(message.fileNames ?? []);
            break;
          }
          await this.requireRepository().assertDocumentDiskSynchronized();
          if (message.discardRecovery) {
            BoardPanel.saveRecoveries.delete(this.requireRepository().root.toString());
          }
          this.requireRepository().discardStagedSave();
          await this.load();
          break;
        case 'stageSave':
          if (!message.request) {throw new Error('The webview sent an empty save request.');}
          saveOperation = this.beginSaveOperation(message.requestId);
          const review = await this.requireRepository().stageSave(message.request, {
            signal: saveOperation?.controller.signal,
          });
          if (!this.isCurrentSaveOperation(saveOperation)) {return;}
          await this.panel.webview.postMessage({
            type: 'saveReview',
            review,
            ...(message.requestId ? { requestId: message.requestId } : {}),
          });
          this.finishSaveOperation(saveOperation);
          break;
        case 'save':
          throw new storageContract.UnsupportedStorageOperationError(this.requireRepository().descriptor.adapterId, 'unreviewed save');
        case 'confirmSave':
        case 'retrySave':
          if (!message.operationId) {throw new Error('The save you checked has no operation ID.');}
          saveOperation = this.beginSaveOperation(message.requestId);
          const result = await this.saveWithoutExternalReports(() => this.requireRepository().saveReviewed(
            message.operationId!,
            message.type === 'retrySave',
            { signal: saveOperation?.controller.signal },
          ));
          if (!this.isCurrentSaveOperation(saveOperation)) {return;}
          BoardPanel.saveRecoveries.delete(this.requireRepository().root.toString());
          await this.panel.webview.postMessage({
            type: 'saveResult',
            result,
            ...(message.requestId ? { requestId: message.requestId } : {}),
          });
          this.finishSaveOperation(saveOperation);
          break;
        case 'cancelSave':
          if (message.requestId === this.activeSaveOperation?.requestId) {
            this.activeSaveOperation?.controller.abort();
            this.activeSaveOperation = undefined;
          }
          break;
        case 'selectBoard':
          await vscode.commands.executeCommand('ledgerBoard.openBoard');
          break;
        case 'openBoardFile': {
          const repository = this.repository || this.requestedRepository;
          if (!repository) {await vscode.commands.executeCommand('ledgerBoard.openBoard'); break;}
          const name = ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md'].includes(String(message.fileName)) ? String(message.fileName) : 'BOARD.md';
          const editor = await vscode.window.showTextDocument(vscode.Uri.joinPath(repository.root, name));
          if (typeof message.line === 'number' && Number.isInteger(message.line) && message.line > 0) {
            const position = new vscode.Position(Math.min(message.line - 1, editor.document.lineCount - 1), 0);
            editor.selection = new vscode.Selection(position, position);
            editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
          }
          break;
        }
        case 'normalize':
          await vscode.commands.executeCommand('ledgerBoard.normalizeBoard');
          break;
        case 'repair':
          await vscode.commands.executeCommand('ledgerBoard.repairBoard');
          break;
      }
    } catch (error) {
      if (saveOperation && !this.isCurrentSaveOperation(saveOperation)) {return;}
      this.finishSaveOperation(saveOperation);
      const isSaveMessage = ['save', 'stageSave', 'confirmSave', 'retrySave'].includes(message.type ?? '');
      const serialized = isSaveMessage || message.type === 'reload'
        ? storageContract.serializeError(error)
        : null;
      const editorDirty = serialized?.documentDiskDivergence && error instanceof Error && error.message === EDITOR_DIRTY_MESSAGE;
      if (editorDirty) {this.editorWait = true;}
      const blockedReload = message.type === 'reload'
        && serialized?.documentDiskDivergence === true;
      const messageType = isSaveMessage || blockedReload
        ? 'saveError'
        : 'loadError';
      const saveFailure = messageType === 'saveError'
        ? serialized
        : null;
      if (saveFailure?.recovery && !storageContract.canReconcileSave(saveFailure) && this.repository) {
        BoardPanel.saveRecoveries.set(
          this.repository.root.toString(),
          saveFailure.recovery,
        );
      }
      if (messageType === 'loadError') {
        await this.postLoadError(error);
      } else {
        await this.panel.webview.postMessage({
          type: messageType,
          ...saveFailure,
          ...(editorDirty ? { editorDirty: true } : {}),
          ...(message.requestId ? { requestId: message.requestId } : {}),
        });
      }
    }
  }

  private iconProvider(value: string | undefined): string {
    if (!value || !iconProviders.includes(value)) { throw new Error('Choose Azure, AWS or Google Cloud icons.'); }
    return value;
  }

  private iconStorageRoot(): vscode.Uri {
    if (!this.context.globalStorageUri) { throw new Error('VS Code icon storage is unavailable.'); }
    return this.context.globalStorageUri;
  }

  private async listIconSets(): Promise<string[]> {
    const found = new Set<string>();
    try {
      for (const [name, type] of await vscode.workspace.fs.readDirectory(this.iconStorageRoot())) {
        if (type === vscode.FileType.File && name.endsWith('.json')) {
          const provider = name.slice(0, -5);
          if (iconProviders.includes(provider)) { found.add(provider); }
        }
      }
    } catch (error) { if (!missingIconFile(error)) { throw error; } }
    return iconProviders.filter(provider => found.has(provider));
  }

  private async readIconSet(provider: string): Promise<unknown> {
    const target = vscode.Uri.joinPath(this.iconStorageRoot(), `${provider}.json`);
    let bytes: Uint8Array;
    try { bytes = await vscode.workspace.fs.readFile(target); }
    catch (error) {
      if (!missingIconFile(error)) { throw error; }
      return null;
    }
    try {
      const pack = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
      if (pack?.format !== 1 || pack.id !== `${provider}-icons` || pack.iconSet?.provider !== provider || !Array.isArray(pack.shapes)) { throw new Error('Invalid icon set'); }
      return pack;
    } catch {
      throw new Error(`The ${provider === 'google' ? 'Google Cloud' : provider === 'azure' ? 'Azure' : 'AWS'} icons stored on this device are unreadable. Remove them and add the ZIP again.`);
    }
  }

  private async writeIconSet(provider: string, pack: unknown): Promise<void> {
    const root = this.iconStorageRoot();
    await vscode.workspace.fs.createDirectory(root);
    const target = vscode.Uri.joinPath(root, `${provider}.json`);
    const temporary = vscode.Uri.joinPath(root, `.${provider}-${randomBytes(8).toString('hex')}.tmp`);
    try {
      const source = JSON.stringify(pack);
      if (typeof source !== 'string') { throw new Error('The icon set could not be stored.'); }
      await vscode.workspace.fs.writeFile(temporary, Buffer.from(source));
      await vscode.workspace.fs.rename(temporary, target, { overwrite: true });
    } catch (error) {
      try { await vscode.workspace.fs.delete(temporary, { recursive: false, useTrash: false }); }
      catch (cleanup) { if (!missingIconFile(cleanup)) { console.warn('Could not remove temporary icon data.', cleanup); } }
      throw error;
    }
  }

  private async deleteIconSet(provider: string): Promise<void> {
    try { await vscode.workspace.fs.delete(vscode.Uri.joinPath(this.iconStorageRoot(), `${provider}.json`), { recursive: false, useTrash: false }); }
    catch (error) { if (!missingIconFile(error)) { throw error; } }
  }

  /**
   * Diagram files never touch the board bundle. Each request is answered once
   * with `diagramResult`, carrying the same request ID.
   */
  private async handleDiagramMessage(message: {
    type?: string;
    requestId?: string;
    fileId?: string;
    expectedSource?: string;
    source?: string;
    suggestedName?: string;
    format?: string;
    payload?: unknown;
    path?: string;
    name?: string;
    folder?: string | boolean;
    unique?: boolean;
    provider?: string;
    pack?: unknown;
  }): Promise<void> {
    const requestId = message.requestId;
    const reply = (result: Record<string, unknown>) => this.panel.webview.postMessage({
      type: 'diagramResult', requestId, ...result,
    });
    try {
      switch (message.type) {
        case 'diagramIconList':
          await reply({ ok: true, providers: await this.listIconSets() });
          break;
        case 'diagramIconRead': {
          await reply({ ok: true, pack: await this.readIconSet(this.iconProvider(message.provider)) });
          break;
        }
        case 'diagramIconWrite': {
          const provider = this.iconProvider(message.provider);
          const pack = message.pack as { id?: string; iconSet?: { provider?: string } } | undefined;
          if (pack?.iconSet?.provider !== provider || pack?.id !== `${provider}-icons`) { throw new Error('Choose a valid Azure, AWS or Google Cloud icon set.'); }
          await this.writeIconSet(provider, pack);
          await reply({ ok: true });
          break;
        }
        case 'diagramIconDelete': {
          await this.deleteIconSet(this.iconProvider(message.provider));
          await reply({ ok: true });
          break;
        }
        case 'diagramIconOpen': {
          const folderPicker = message.folder === true;
          const uris = await this.pickDiagramIcons({ canSelectFiles: !folderPicker, canSelectFolders: folderPicker, canSelectMany: true,
            title: 'Add cloud icons', openLabel: 'Add icons', ...(folderPicker ? {} : { filters: { 'Icon ZIP': ['zip'] } }) }) ?? [];
          if (!uris.length) { await reply({ ok: false, cancelled: true }); break; }
          const inputs = [];
          for (const uri of uris) {
            const stat = await vscode.workspace.fs.stat(uri);
            if (folderPicker && stat.type !== vscode.FileType.Directory || !folderPicker && stat.type !== vscode.FileType.File) {
              throw new Error(folderPicker ? 'Choose an unpacked icon folder.' : 'Choose an icon ZIP.');
            }
            if (stat.type === vscode.FileType.Directory) {
              const pictures: { path: string; source: string }[] = [];
              let total = 0;
              let count = 0;
              let skipped = 0;
              const visit = async (folder: vscode.Uri, prefix: string, depth: number) => {
                if (depth > 16) { throw new Error('This icon folder is too deeply nested.'); }
                for (const [name, type] of await vscode.workspace.fs.readDirectory(folder)) {
                  if (++count > projectFiles.ICON_ENTRIES) { throw new Error('This icon folder has too many files.'); }
                  if (name.startsWith('._') || name === '__MACOSX') { continue; }
                  const path = prefix ? `${prefix}/${name}` : name;
                  if (type === vscode.FileType.Directory) { await visit(vscode.Uri.joinPath(folder, name), path, depth + 1); }
                  else if (type === vscode.FileType.File && projectFiles.iconPath(path)) {
                    const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder, name));
                    if (bytes.length > projectFiles.ICON_FILE) { skipped++; continue; }
                    total += bytes.length;
                    if (total > projectFiles.ICON_TOTAL) { throw new Error('This icon folder is too large.'); }
                    try { pictures.push({ path, source: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }); }
                    catch (error) { if (error instanceof TypeError) { skipped++; continue; } throw error; }
                  }
                }
              };
              await visit(uri, uri.path.split('/').at(-1) ?? '', 0);
              inputs.push({ provider: message.provider ?? projectFiles.iconProvider(uri.path), files: pictures, ...(skipped ? { skipped } : {}) });
            } else if (stat.type === vscode.FileType.File && uri.path.toLowerCase().endsWith('.zip')) {
              const bytes = await vscode.workspace.fs.readFile(uri);
              const data = Buffer.from(bytes);
              const file = { name: uri.path.split('/').at(-1) ?? '', size: data.length, slice(start: number, end: number) {
                return { arrayBuffer: async () => Uint8Array.from(data.subarray(start, end)).buffer };
              } };
              const archive = await projectFiles.iconArchive(file);
              const pictures = [];
              let skipped = archive.skipped ?? 0;
              for (const entry of archive.entries) {
                try { pictures.push({ path: entry.path, source: await archive.read(entry) }); }
                catch (error) {
                  if (error instanceof Error && 'code' in error && error.code === 'file-encoding') { skipped++; continue; }
                  throw error;
                }
              }
              inputs.push({ provider: message.provider ?? archive.provider, files: pictures, ...(skipped ? { skipped } : {}) });
            } else { throw new Error('Choose an icon ZIP or an unpacked folder.'); }
          }
          await reply({ ok: true, inputs });
          break;
        }
        case 'diagramList': {
          const root = this.diagramRoot();
          await reply(root
            ? { ok: true, ...(await this.diagrams.list(root)) }
            : { ok: false, message: 'Open a workspace folder to browse its diagrams.' });
          break;
        }
        case 'diagramLinks':
        case 'diagramTree': {
          const root = this.diagramRoot();
          if (!root) {
            await reply({ ok: true, entries: [], truncated: false, rootAvailable: false, rootLabel: '' });
            break;
          }
          this.watchDiagramTree(root);
          await reply({ ok: true, ...(await this.diagrams.tree(root, message.type === 'diagramLinks')) });
          break;
        }
        case 'diagramPackList': {
          const root = this.diagramRoot();
          if (!root) {
            await reply({ ok: true, entries: [], count: 0, total: 0, truncated: false, rootAvailable: false });
            break;
          }
          this.watchDiagramTree(root);
          await reply({ ok: true, rootAvailable: true, ...(await this.diagrams.listPacks(root)) });
          break;
        }
        case 'diagramPackRead':
          await reply({ ok: true, file: await this.diagrams.readPack(this.requireDiagramRoot(), message.name) });
          break;
        case 'diagramPackWrite':
          await reply({ ok: true, file: await this.diagrams.writePack(this.requireDiagramRoot(), message.name, message.source) });
          break;
        case 'diagramPackDelete':
          await reply({ ok: true, ...(await this.diagrams.deletePack(this.requireDiagramRoot(), message.name)) });
          break;
        case 'diagramPackOpen': {
          const [uri] = await vscode.window.showOpenDialog({
            canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
            title: 'Add a shape pack', openLabel: 'Choose pack',
            filters: { 'LedgerBoard shape pack': ['ledgerpack.json'] },
          }) ?? [];
          await reply(uri ? { ok: true, file: await this.diagrams.openPack(uri) } : { ok: false, cancelled: true });
          break;
        }
        case 'diagramRead':
          await reply({ ok: true, file: await this.diagrams.read(message.fileId ?? '') });
          break;
        case 'diagramWatch':
          this.watchDiagram(message.fileId);
          await reply({ ok: true });
          break;
        case 'diagramCreate': {
          const root = this.requireDiagramRoot();
          await reply({
            ok: true,
            file: message.path === undefined
              ? await this.diagrams.create(root, message.source)
              : await this.diagrams.createAt(root, message.path, message.source, message.unique === true),
          });
          break;
        }
        case 'diagramNewFolder':
          await reply({ ok: true, ...(await this.diagrams.newFolder(this.requireDiagramRoot(), message.path)) });
          break;
        case 'diagramRename':
          await reply({ ok: true, ...(await this.diagrams.rename(this.requireDiagramRoot(), message.path, message.name)) });
          break;
        case 'diagramMove':
          await reply({ ok: true, ...(await this.diagrams.move(this.requireDiagramRoot(), message.path, typeof message.folder === 'string' ? message.folder : undefined)) });
          break;
        case 'diagramDelete':
          await reply({ ok: true, ...(await this.diagrams.delete(this.requireDiagramRoot(), message.path)) });
          break;
        case 'diagramModelPropose': {
          const result = await this.diagramModels.propose(requestId, message.payload);
          if (result) {await reply(result);}
          break;
        }
        case 'diagramModelCancel':
          this.diagramModels.cancel(requestId);
          break;
        case 'diagramOpen': {
          const [uri] = await vscode.window.showOpenDialog({
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            title: 'Open a LedgerBoard diagram',
            openLabel: 'Open diagram',
            filters: { 'LedgerBoard diagram': ['ledgerdraw', 'json'] },
          }) ?? [];
          await reply(uri ? { ok: true, file: await this.diagrams.open(uri) } : { ok: false, cancelled: true });
          break;
        }
        case 'diagramSave':
          await reply({
            ok: true,
            file: await this.diagrams.save(message.fileId ?? '', message.expectedSource ?? '', message.source),
          });
          break;
        case 'diagramSaveAs': {
          const uri = await vscode.window.showSaveDialog({
            defaultUri: this.defaultDiagramUri(message.suggestedName),
            title: 'Save the diagram as',
            saveLabel: 'Save diagram',
            filters: { 'LedgerBoard diagram': ['ledgerdraw'], 'Legacy LedgerBoard diagram': ['json'] },
          });
          await reply(uri ? { ok: true, file: await this.diagrams.saveAs(uri, message.source, message.fileId) }
            : { ok: false, cancelled: true });
          break;
        }
        case 'diagramExport': {
          if (!isDiagramExportFormat(message.format)) {
            throw new DiagramFileError('Unsupported diagram export format.', 'invalid');
          }
          const type = diagramExportTypes[message.format];
          const uri = await vscode.window.showSaveDialog({
            defaultUri: this.defaultDiagramUri(message.suggestedName),
            title: type.title,
            saveLabel: type.label,
            filters: { [type.filter]: [...type.extensions] },
          });
          await reply(uri ? { ok: true, file: await this.diagrams.exportCopy(uri, message.format, message.source, message.fileId) }
            : { ok: false, cancelled: true });
          break;
        }
        default:
          await reply({ ok: false, code: 'error', message: 'Unknown diagram request.' });
      }
    } catch (error) {
      await reply({
        ok: false,
        code: error instanceof DiagramFileError ? error.code : 'error',
        message: errorMessage(error),
      });
    }
  }

  private defaultDiagramUri(suggestedName: string | undefined): vscode.Uri | undefined {
    const name = typeof suggestedName === 'string' && diagramTreeRules.nameProblem(suggestedName) === null
      ? suggestedName
      : `diagram${diagramTreeRules.DIAGRAM_EXTENSION}`;
    const folder = this.diagramRoot();
    return folder ? vscode.Uri.joinPath(folder, name) : undefined;
  }

  private diagramRoot(): vscode.Uri | undefined {
    return this.repository?.root ?? vscode.workspace.workspaceFolders?.[0]?.uri;
  }

  private requireDiagramRoot(): vscode.Uri {
    const root = this.diagramRoot();
    if (!root) {throw new DiagramFileError('Open a board or workspace folder to keep diagrams in it.', 'permission');}
    return root;
  }

  /** Watches the diagrams folder of the current root while the panel is open, replacing a watcher on another root. */
  private watchDiagramTree(root: vscode.Uri): void {
    const key = root.toString();
    if (this.diagramTreeWatcher?.root === key) {return;}
    this.diagramTreeWatcher?.watcher.dispose();
    this.diagramTreeWatcher = {
      root: key,
      watcher: this.diagrams.watchTree(root, () => {
        void this.panel.webview.postMessage({ type: 'diagramTreeChanged' });
      }),
    };
  }

  private watchDiagram(fileId: string | undefined): void {
    this.diagramWatcher?.dispose();
    this.diagramWatcher = undefined;
    if (!fileId) {return;}
    this.diagramWatcher = this.diagrams.watch(fileId, () => {
      void this.panel.webview.postMessage({ type: 'diagramChanged', fileId });
    });
  }

  private beginSaveOperation(requestId: string | undefined): BoardPanel['activeSaveOperation'] {
    this.activeSaveOperation?.controller.abort();
    this.activeSaveOperation = undefined;
    if (!requestId) {return undefined;}
    const operation = {
      requestId,
      controller: new AbortController(),
    };
    this.activeSaveOperation = operation;
    return operation;
  }

  private isCurrentSaveOperation(operation: BoardPanel['activeSaveOperation']): boolean {
    return !operation || this.activeSaveOperation === operation;
  }

  private finishSaveOperation(operation: BoardPanel['activeSaveOperation']): void {
    if (operation && this.activeSaveOperation === operation) {
      this.activeSaveOperation = undefined;
    }
  }

  private beginLoad(): number {
    // A selection and a ready/refresh read can overlap; only the latest may publish data or release actions.
    this.boardLoaded = false;
    return ++this.loadGeneration;
  }

  private isLatestLoad(generation: number): boolean {
    return generation === this.loadGeneration;
  }

  private async selectRepository(repository: BoardRepository, generation: number): Promise<boolean> {
    if (!this.isLatestLoad(generation)) {return false;}
    if (this.repository?.root.toString() === repository.root.toString()) {
      if (this.requestedRepository === repository) {this.requestedRepository = undefined;}
      return true;
    }

    this.repository = repository;
    if (this.requestedRepository === repository) {this.requestedRepository = undefined;}
    this.panel.title = panelTitle(repository);
    this.startWatching();
    if (this.diagramTreeWatcher) {
      // The diagrams folder follows the board, so a listed tree is now out of date.
      this.diagramTreeWatcher.watcher.dispose();
      this.diagramTreeWatcher = undefined;
      if (this.ready) {await this.panel.webview.postMessage({ type: 'diagramTreeChanged' });}
    }
    return this.isLatestLoad(generation);
  }

  private async load(): Promise<void> {
    const repository = this.requestedRepository ?? this.requireRepository();
    const generation = this.beginLoad();
    let bundle: BoardBundle | undefined;
    try {
      startupProfile.mark('data-read-start');
      const read = await this.readForDisplay(repository);
      bundle = read.bundle;
      if (!this.isLatestLoad(generation)) {return;}
      startupProfile.mark('data-read');
      const validation = repository.validate(bundle);
      startupProfile.mark('data-validated');
      if (!await this.selectRepository(repository, generation)) {return;}
      await this.postBundle(repository, bundle, validation, generation);
      if (read.dirty) {await this.postLoadError(new Error(EDITOR_DIRTY_MESSAGE));}
    } catch (error) {
      if (this.isLatestLoad(generation)) {
        if (bundle && error && typeof error === 'object') {Object.assign(error, bundle);}
        throw error;
      }
    }
  }

  private async readForDisplay(repository: BoardRepository): Promise<{ bundle: BoardBundle; dirty: boolean }> {
    try { return { bundle: await repository.read(), dirty: false }; }
    catch (error) {
      const failure = storageContract.serializeError(error);
      if (!failure.documentDiskDivergence || !failure.current) {throw error;}
      this.editorWait = true;
      return { bundle: failure.current, dirty: true };
    }
  }

  private async postBundle(
    repository: BoardRepository,
    bundle: BoardBundle,
    validated: BundleValidation,
    generation: number,
  ): Promise<void> {
    if (!this.isLatestLoad(generation)) {return;}
    const recovery = BoardPanel.saveRecoveries.get(repository.root.toString());
    if (recovery && 'operationId' in recovery) {
      repository.restoreReviewedSave(recovery);
    }
    if (recovery && recovery.canRetry) {
      storageContract.assertSaveBase(bundle, recovery.base, recovery);
    }
    if (repository.root.toString() === this.repository?.root.toString()) {
      this.externalChanges?.acknowledge(bundle);
    }
    const displayedBundle = recovery ? { ...bundle, ...recovery.next } : bundle;
    const validation = displayedBundle.boardSource === bundle.boardSource
      && displayedBundle.configSource === bundle.configSource
      && displayedBundle.historySource === bundle.historySource
      ? validated
      : repository.validate(displayedBundle);
    const key = repository.root.toString();
    const questions = BoardPanel.boardQuestions.get(key)
      ?? this.context.workspaceState?.get<unknown[]>(`ledgerboard.questions:${key}`);
    if (!this.isLatestLoad(generation)) {return;}
    await this.postBoardMessage({
      type: 'load',
      bundle: {
        rootName: repository.name,
        ...displayedBundle,
        bundleVersion: validation.bundleVersion,
        declaredBundleVersion: validation.declaredBundleVersion,
        requiresMigration: validation.requiresMigration,
        warnings: validation.warnings,
        storage: repository.descriptor,
        recovery,
        ...(questions?.length ? { questions } : {}),
      },
    });
    if (!this.isLatestLoad(generation)) {return;}
    this.boardLoaded = true;
    startupProfile.mark('load-posted');
    if (this.openNewCardWhenReady) {
      this.openNewCardWhenReady = false;
      await this.postBoardMessage({ type: 'openNewCard' });
      startupProfile.mark('new-card-posted');
    }
  }

  private postBoardMessage(message: Record<string, unknown>): Thenable<boolean> {
    return this.panel.webview.postMessage(message);
  }

  private notifyLoadError(error: unknown): void {
    void vscode.window.showErrorMessage(`LedgerBoard could not load ${this.repository?.name ?? 'the board'}: ${errorMessage(error)}`);
  }

  private async postLoadError(error: unknown): Promise<void> {
    const editorDirty = error instanceof Error && error.message === EDITOR_DIRTY_MESSAGE;
    if (editorDirty) {this.editorWait = true;}
    const posted = await this.postBoardMessage({
      type: 'loadError',
      message: errorMessage(error),
      code: !editorDirty && error && typeof error === 'object' && 'code' in error ? error.code : null,
      ...(editorDirty ? { editorDirty: true } : {}),
      fileName: error && typeof error === 'object' && 'fileName' in error ? error.fileName : null,
      folderName: this.requestedRepository?.name || this.repository?.name || null,
      line: errorLine(error),
      ticketId: error && typeof error === 'object' && 'ticketId' in error ? error.ticketId : null,
      reference: error && typeof error === 'object' && 'reference' in error ? error.reference : null,
      field: error && typeof error === 'object' && 'field' in error ? error.field : null,
      boardSource: error && typeof error === 'object' && 'boardSource' in error ? error.boardSource : null,
      configSource: error && typeof error === 'object' && 'configSource' in error ? error.configSource : null,
      historySource: error && typeof error === 'object' && 'historySource' in error ? error.historySource : null,
      canNormalize: Boolean(error && typeof error === 'object' && 'canNormalize' in error && error.canNormalize),
    });
    if (!posted) {this.notifyLoadError(error);}
  }

  /**
   * Watcher events are coalesced by the shared external-change monitor, so the
   * webview hears about each stable external edit once, after it has been
   * validated, instead of once per raw file-system notification.
   */
  private startWatching(): void {
    this.watcher?.dispose();
    const repository = this.repository;
    if (!repository) {return;}
    const monitor = storageContract.createExternalChangeMonitor({
      read: () => repository.readFromDisk(),
      onChange: ({ bundle, fileNames }) => {
        if (repository !== this.repository) {return;}
        if (repository.dirtyFiles().length) {
          void this.postExternalChangeFailure(new Error(EDITOR_DIRTY_MESSAGE), fileNames);
          return;
        }
        try {
          repository.validate(bundle);
        } catch (error) {
          void this.postExternalChangeFailure(error, fileNames, bundle);
          return;
        }
        void this.panel.webview.postMessage({ type: 'externalChange', status: 'valid', fileName: fileNames[0],
          fileNames, bundle, changed: Date.now() });
      },
      onError: ({ error, fileNames }) => {
        if (repository !== this.repository) {return;}
        void this.postExternalChangeFailure(error, fileNames);
      },
    });
    const subscription = repository.watch((fileName) => monitor.notify(fileName as StorageBundleFile));
    this.externalChanges = monitor;
    const changed = vscode.workspace.onDidChangeTextDocument((event) => this.editorReady(event.document));
    const saved = vscode.workspace.onDidSaveTextDocument((document) => this.editorReady(document));
    this.watcher = new vscode.Disposable(() => {
      subscription.dispose();
      changed.dispose();
      saved.dispose();
      monitor.dispose();
      if (this.externalChanges === monitor) {this.externalChanges = undefined;}
    });
  }

  private editorReady(document: vscode.TextDocument): void {
    const repository = this.repository;
    const fileName = BUNDLE_FILES.find((name) => document.uri.toString() === repository?.uri(name).toString());
    if (!repository || !this.editorWait || document.isDirty || !fileName) {return;}
    this.editorWait = false;
    void repository.assertDocumentDiskSynchronized().then(() => repository.readFromDisk()).then((bundle) => {
      if (repository === this.repository) {void this.panel.webview.postMessage({ type: 'externalChange', status: 'valid',
        fileName, fileNames: [fileName], bundle, changed: Date.now() });}
    }).catch((error) => {
      if (repository === this.repository) {void this.postExternalChangeFailure(error, [fileName]);}
    });
  }

  private async saveWithoutExternalReports<T extends BoardBundle>(save: () => Promise<T>): Promise<T> {
    const release = this.externalChanges?.hold();
    try {
      const result = await save();
      this.externalChanges?.acknowledge(result);
      return result;
    } finally {
      release?.();
    }
  }

  private async reloadAfterExternalChange(fileNames: StorageBundleFile[]): Promise<void> {
    try {
      await this.requireRepository().assertDocumentDiskSynchronized();
      this.requireRepository().discardStagedSave();
      await this.load();
    } catch (error) {
      await this.postExternalChangeFailure(error, fileNames);
    }
  }

  private async postExternalChangeFailure(error: unknown, fileNames: StorageBundleFile[], bundle?: BoardBundle): Promise<void> {
    const serialized = storageContract.serializeError(error);
    const fileName = fileNames[0] ?? serialized.fileName;
    const editorDirty = error instanceof Error && error.message === EDITOR_DIRTY_MESSAGE;
    if (editorDirty) {this.editorWait = true;}
    const message = editorDirty
      ? EDITOR_DIRTY_MESSAGE
      : errorMessage(error);
    await this.panel.webview.postMessage({
      type: 'externalChange',
      status: 'invalid',
      fileName,
      fileNames: fileName && fileNames.length === 0 ? [fileName] : fileNames,
      message,
      ...(editorDirty ? { editorDirty: true } : {}),
      line: errorLine(error),
      canNormalize: Boolean(error && typeof error === 'object' && 'canNormalize' in error && error.canNormalize),
      ...(bundle ? { bundle } : {}),
    });
  }

  private async getHtml(): Promise<string> {
    const webview = this.panel.webview;
    const mediaRoot = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const nonce = randomBytes(16).toString('base64');
    startupProfile.mark('html-read-start');
    const html = await readUtf8(vscode.Uri.joinPath(mediaRoot, 'index.html'));
    startupProfile.mark('html-read');
    return startupProfile.stamp(stampExtensionBuildInfo(
      html.replaceAll('bGVkZ2VyYm9hcmQ', nonce).replace(/(<body[^>]*data-ledgerboard-host=")site(")/, '$1vscode$2'),
      this.context,
    ));
  }
}

function createDiagramOneDriveSession(connect: ConnectDiagramOneDrive): DiagramOneDriveSession {
  const { readDiagram } = require('./webview/diagram-codec.mjs') as {
    readDiagram(source: string): unknown;
  };
  const { createOneDriveDiagramSession } = require('./webview/diagram-onedrive-versions.js') as {
    createOneDriveDiagramSession(options: { readDiagram: typeof readDiagram; connect: ConnectDiagramOneDrive }): DiagramOneDriveSession;
  };
  return createOneDriveDiagramSession({ readDiagram, connect });
}

function panelTitle(repository: BoardRepository | undefined): string {
  return repository ? `LedgerBoard · ${repository.name}` : 'LedgerBoard · Diagrams';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorLine(error: unknown): number | null {
  if (!error || typeof error !== 'object' || !('line' in error)) {return null;}
  return typeof error.line === 'number' ? error.line : null;
}
