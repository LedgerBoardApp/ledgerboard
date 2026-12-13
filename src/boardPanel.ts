import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { BoardRepository, readUtf8, type BoardBundle, type SaveRequest } from './boardRepository';
import { DrawNoteError, DrawNoteStore } from './drawNoteStore';
import {
  storageContract,
  type BundleSaveRecovery,
  type ReviewedSaveRecovery,
} from './storageAdapter';

export class BoardPanel implements vscode.Disposable {
  private static current: BoardPanel | undefined;
  private static readonly saveRecoveries = new Map<string, BundleSaveRecovery | ReviewedSaveRecovery>();

  private repository: BoardRepository;
  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private watcher: vscode.Disposable | undefined;
  private readonly drawNotes = new DrawNoteStore((token) => {
    void this.panel.webview.postMessage({ type: 'drawExternalChange', token });
  });
  private ready = false;
  private openNewCardWhenReady = false;
  private activeSaveOperation: {
    requestId: string;
    controller: AbortController;
  } | undefined;

  private constructor(
    private readonly context: vscode.ExtensionContext,
    repository: BoardRepository,
  ) {
    this.repository = repository;
    this.panel = vscode.window.createWebviewPanel(
      'ledgerBoard.board',
      `LedgerBoard · ${repository.name}`,
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
      },
    );

    this.panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
    this.panel.webview.onDidReceiveMessage((message) => this.handleMessage(message), undefined, this.disposables);
    void this.initializeHtml();
    this.startWatching();
  }

  public static show(context: vscode.ExtensionContext, repository: BoardRepository): BoardPanel {
    if (BoardPanel.current) {
      BoardPanel.current.panel.reveal(vscode.ViewColumn.One);
      void BoardPanel.current.setRepository(repository);
      return BoardPanel.current;
    }

    BoardPanel.current = new BoardPanel(context, repository);
    return BoardPanel.current;
  }

  public openNewCard(): void {
    if (this.ready) {
      void this.panel.webview.postMessage({ type: 'openNewCard' });
    } else {
      this.openNewCardWhenReady = true;
    }
  }

  public static async refreshAfterMaintenance(): Promise<void> {
    if (!BoardPanel.current) {return;}
    try {
      await BoardPanel.current.load();
    } catch (error) {
      await BoardPanel.current.panel.webview.postMessage({
        type: 'loadError',
        message: errorMessage(error),
        canNormalize: Boolean(error && typeof error === 'object' && 'canNormalize' in error && error.canNormalize),
      });
    }
  }

  public async setRepository(repository: BoardRepository): Promise<void> {
    const bundle = await repository.read();
    repository.validate(bundle);

    if (this.repository.root.toString() === repository.root.toString()) {
      if (this.ready) {await this.postBundle(repository, bundle);}
      return;
    }

    this.repository = repository;
    this.panel.title = `LedgerBoard · ${repository.name}`;
    this.startWatching();
    if (this.ready) {await this.postBundle(repository, bundle);}
  }

  public dispose(): void {
    if (BoardPanel.current === this) {BoardPanel.current = undefined;}
    this.activeSaveOperation?.controller.abort();
    void this.repository.disconnect();
    this.watcher?.dispose();
    this.drawNotes.dispose();
    while (this.disposables.length > 0) {this.disposables.pop()?.dispose();}
  }

  private async initializeHtml(): Promise<void> {
    try {
      this.panel.webview.html = await this.getHtml();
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
  }): Promise<void> {
    if (typeof message.type === 'string' && message.type.startsWith('draw')) {
      await this.handleDrawMessage(message as DrawMessage);
      return;
    }
    let saveOperation: BoardPanel['activeSaveOperation'];
    try {
      switch (message.type) {
        case 'ready':
          this.ready = true;
          await this.load();
          if (this.openNewCardWhenReady) {
            this.openNewCardWhenReady = false;
            await this.panel.webview.postMessage({ type: 'openNewCard' });
          }
          break;
        case 'reload':
          await this.repository.assertDocumentDiskSynchronized();
          if (message.discardRecovery) {
            BoardPanel.saveRecoveries.delete(this.repository.root.toString());
          }
          this.repository.discardStagedSave();
          await this.load();
          break;
        case 'stageSave':
          if (!message.request) {throw new Error('The webview sent an empty save request.');}
          saveOperation = this.beginSaveOperation(message.requestId);
          const review = await this.repository.stageSave(message.request, {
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
          throw new storageContract.UnsupportedStorageOperationError(this.repository.descriptor.adapterId, 'unreviewed save');
        case 'confirmSave':
        case 'retrySave':
          if (!message.operationId) {throw new Error('The reviewed save has no operation ID.');}
          saveOperation = this.beginSaveOperation(message.requestId);
          const result = await this.repository.saveReviewed(
            message.operationId,
            message.type === 'retrySave',
            { signal: saveOperation?.controller.signal },
          );
          if (!this.isCurrentSaveOperation(saveOperation)) {return;}
          BoardPanel.saveRecoveries.delete(this.repository.root.toString());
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
      const messageText = errorMessage(error);
      const isSaveMessage = ['save', 'stageSave', 'confirmSave', 'retrySave'].includes(message.type ?? '');
      const serialized = isSaveMessage || message.type === 'reload'
        ? storageContract.serializeError(error)
        : null;
      const blockedReload = message.type === 'reload'
        && serialized?.documentDiskDivergence === true;
      const messageType = isSaveMessage || blockedReload
        ? 'saveError'
        : 'loadError';
      const saveFailure = messageType === 'saveError'
        ? serialized
        : null;
      if (saveFailure?.recovery) {
        BoardPanel.saveRecoveries.set(
          this.repository.root.toString(),
          saveFailure.recovery,
        );
      }
      await this.panel.webview.postMessage(saveFailure
        ? {
          type: messageType,
          ...saveFailure,
          ...(message.requestId ? { requestId: message.requestId } : {}),
        }
        : {
          type: messageType,
          message: messageText,
          canNormalize: Boolean(error && typeof error === 'object' && 'canNormalize' in error && error.canNormalize),
        });
      if (messageType === 'loadError') {
        void vscode.window.showErrorMessage(`LedgerBoard could not load ${this.repository.name}: ${messageText}`);
      }
    }
  }

  private async handleDrawMessage(message: DrawMessage): Promise<void> {
    const reply = (payload: Record<string, unknown>) => this.panel.webview.postMessage({
      requestId: message.requestId,
      ...payload,
    });
    try {
      switch (message.type) {
        case 'drawOpenTicket':
          if (!message.ticket) {throw new DrawNoteError('failed', 'The webview did not name a ticket.');}
          await reply({
            type: 'drawOpened',
            session: await this.drawNotes.openTicket(this.repository.root, message.ticket),
          });
          break;
        case 'drawSave':
          if (!message.token || typeof message.source !== 'string') {
            throw new DrawNoteError('failed', 'The webview sent an incomplete note save.');
          }
          await reply({
            type: 'drawSaved',
            ...await this.drawNotes.save(message.token, message.base ?? null, message.source),
          });
          break;
        case 'drawRead':
          if (!message.token) {throw new DrawNoteError('unavailable', 'The note is no longer open.');}
          await reply({
            type: 'drawCurrent',
            token: message.token,
            current: await this.drawNotes.readCurrent(message.token),
          });
          break;
        case 'drawReveal':
          if (message.token) {await this.drawNotes.reveal(message.token);}
          break;
        case 'drawExport':
          if (typeof message.source !== 'string') {throw new DrawNoteError('failed', 'Nothing to export.');}
          await reply({
            type: 'drawExported',
            path: await this.drawNotes.exportCopy(
              message.source,
              message.fileName || 'decision-note.md',
              this.repository.root,
            ),
          });
          break;
        case 'drawClose':
          if (message.token) {this.drawNotes.close(message.token);}
          break;
      }
    } catch (error) {
      await reply({
        type: 'drawError',
        code: error instanceof DrawNoteError ? error.code : 'failed',
        reason: error instanceof DrawNoteError ? error.reason : null,
        message: error instanceof DrawNoteError
          ? error.message
          : `The decision note could not be read or written: ${errorMessage(error)}`,
      });
    }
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

  private async load(): Promise<void> {
    const bundle = await this.repository.read();
    this.repository.validate(bundle);
    await this.postBundle(this.repository, bundle);
  }

  private async postBundle(repository: BoardRepository, bundle: BoardBundle): Promise<void> {
    const recovery = BoardPanel.saveRecoveries.get(repository.root.toString());
    if (recovery && 'operationId' in recovery) {
      repository.restoreReviewedSave(recovery);
    }
    if (recovery && recovery.canRetry) {
      storageContract.assertSaveBase(bundle, recovery.base, recovery);
    }
    const displayedBundle = recovery ? { ...bundle, ...recovery.next } : bundle;
    const validation = repository.validate(displayedBundle);
    await this.panel.webview.postMessage({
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
      },
    });
  }

  private startWatching(): void {
    this.watcher?.dispose();
    this.watcher = this.repository.watch((fileName) => {
      void this.panel.webview.postMessage({ type: 'externalChange', fileName });
    });
  }

  private async getHtml(): Promise<string> {
    const webview = this.panel.webview;
    const mediaRoot = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const nonce = randomBytes(16).toString('base64');
    const html = await readUtf8(vscode.Uri.joinPath(mediaRoot, 'index.html'));
    return html.replaceAll('bGVkZ2VyYm9hcmQ', nonce);
  }
}

interface DrawMessage {
  type: string;
  requestId?: string;
  token?: string;
  base?: string | null;
  source?: string;
  fileName?: string;
  ticket?: { id: string; title?: string };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
