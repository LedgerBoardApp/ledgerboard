import * as vscode from 'vscode';

interface DrawAssociation {
  status: string;
  associated?: boolean;
  message: string;
}

interface DrawLinkApi {
  NOTE_DIRECTORY: string;
  noteFileNameForTicket(id: string): string;
  notePathForTicket(id: string): string;
  classifyTicketNote(source: string, ticketId: string): DrawAssociation;
  planNoteSave(input: { base: string | null; current: string | null; proposed: string }):
    { action: 'write' | 'create' | 'unchanged' | 'conflict'; reason?: string };
  describeConflict(reason: string | undefined, path: string): string;
}

export const drawLink = require('../src/webview/draw-link.js') as DrawLinkApi;

export type DrawNoteErrorCode = 'conflict' | 'dirty-buffer' | 'denied' | 'uncertain' | 'failed' | 'unavailable' | 'cancelled';

export class DrawNoteError extends Error {
  public constructor(
    public readonly code: DrawNoteErrorCode,
    message: string,
    public readonly reason: string | null = null,
  ) {
    super(message);
    this.name = 'DrawNoteError';
  }
}

export interface OpenedDrawNote {
  token: string;
  persistence: 'vscode';
  path: string;
  title: string;
  source: string | null;
  association: DrawAssociation | null;
}

export interface SavedDrawNote {
  token: string;
  source: string;
  path: string;
}

interface DrawNoteEntry {
  uri: vscode.Uri;
  path: string;
  expected: string | null;
  watcher: vscode.Disposable;
}

const encoder = new TextEncoder();
// Keep a byte-order mark as text so an opened base compares exactly with the file.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * Reads and writes a board ticket's optional decision note in the workspace.
 * Every save rereads the file and writes only over the exact base the user
 * opened; this is a reread, not an atomic conditional write. Notes are never
 * part of the board bundle.
 */
export class DrawNoteStore implements vscode.Disposable {
  private readonly entries = new Map<string, DrawNoteEntry>();
  private sequence = 0;

  public constructor(private readonly onExternalChange: (token: string) => void = () => undefined) {}

  public async openTicket(boardRoot: vscode.Uri, ticket: { id: string; title?: string }): Promise<OpenedDrawNote> {
    const relative = drawLink.notePathForTicket(ticket.id);
    const uri = vscode.Uri.joinPath(boardRoot, drawLink.NOTE_DIRECTORY, drawLink.noteFileNameForTicket(ticket.id));
    const path = displayPath(uri, relative);
    const source = await readOptional(uri, path);
    const token = `note-${++this.sequence}`;
    const entry: DrawNoteEntry = { uri, path, expected: null, watcher: this.watch(uri, token) };
    this.entries.set(token, entry);
    let association = source === null ? null : drawLink.classifyTicketNote(source, ticket.id);
    if (this.dirtyDocument(uri)) {
      const dirty = `${path} has unsaved changes in an editor. This view shows the file on disk, and Save note waits until that editor is saved or reverted.`;
      association = { status: association?.status ?? 'dirty-buffer', message: [association?.message, dirty].filter(Boolean).join(' ') };
    }
    return { token, persistence: 'vscode', path, title: ticket.title ?? '', source, association };
  }

  public async readCurrent(token: string): Promise<string | null> {
    const entry = this.entry(token);
    return readOptional(entry.uri, entry.path);
  }

  public async save(token: string, base: string | null, source: string): Promise<SavedDrawNote> {
    const entry = this.entry(token);
    if (this.dirtyDocument(entry.uri)) {
      throw new DrawNoteError(
        'dirty-buffer',
        `${entry.path} has unsaved changes in an editor. Save or revert that editor, then retry. Your version is kept here.`,
      );
    }
    const current = await readOptional(entry.uri, entry.path);
    const plan = drawLink.planNoteSave({ base, current, proposed: source });
    if (plan.action === 'conflict') {
      throw new DrawNoteError('conflict', drawLink.describeConflict(plan.reason, entry.path), plan.reason ?? null);
    }
    if (plan.action !== 'unchanged') {
      if (plan.action === 'create') {
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(entry.uri, '..'));
      }
      entry.expected = source;
      try {
        await vscode.workspace.fs.writeFile(entry.uri, encoder.encode(source));
      } catch (error) {
        const observed = await readOptional(entry.uri, entry.path).catch(() => null);
        if (observed !== source) {
          if (error instanceof vscode.FileSystemError && error.code === 'NoPermissions') {
            throw new DrawNoteError('denied', `Permission to write ${entry.path} was denied. Your version is kept here.`);
          }
          throw new DrawNoteError(
            'uncertain',
            `Writing ${entry.path} failed (${errorMessage(error)}), and LedgerBoard cannot confirm what the file contains now. Your version is kept here; Retry save rechecks the file before writing.`,
          );
        }
      }
      const readback = await readOptional(entry.uri, entry.path).catch(() => null);
      if (readback !== source) {
        throw new DrawNoteError(
          'uncertain',
          `${entry.path} was written, but reading it back did not return your version. Your version is kept here; Retry save rechecks the file before writing.`,
        );
      }
    }
    return { token, source, path: entry.path };
  }

  public async reveal(token: string): Promise<void> {
    const entry = this.entry(token);
    const document = await vscode.workspace.openTextDocument(entry.uri);
    await vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.Beside });
  }

  public async exportCopy(source: string, fileName: string, defaultFolder: vscode.Uri | undefined): Promise<string> {
    const target = await vscode.window.showSaveDialog({
      defaultUri: defaultFolder ? vscode.Uri.joinPath(defaultFolder, fileName) : undefined,
      filters: { Markdown: ['md'] },
      saveLabel: 'Export copy',
      title: 'Export a separate copy of the decision note',
    });
    if (!target) {
      throw new DrawNoteError('cancelled', 'No export location was chosen.');
    }
    await vscode.workspace.fs.writeFile(target, encoder.encode(source));
    return vscode.workspace.asRelativePath(target, false);
  }

  public close(token: string): void {
    this.entries.get(token)?.watcher.dispose();
    this.entries.delete(token);
  }

  public dispose(): void {
    for (const token of [...this.entries.keys()]) {
      this.close(token);
    }
  }

  private entry(token: string): DrawNoteEntry {
    const entry = this.entries.get(token);
    if (!entry) {
      throw new DrawNoteError('unavailable', 'This note is no longer connected to a file. Export your version to keep it.');
    }
    return entry;
  }

  private dirtyDocument(uri: vscode.Uri): boolean {
    return vscode.workspace.textDocuments.some((document) => document.uri.toString() === uri.toString() && document.isDirty);
  }

  private watch(uri: vscode.Uri, token: string): vscode.Disposable {
    const folder = vscode.Uri.joinPath(uri, '..');
    const name = uri.path.split('/').pop() ?? '';
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, name));
    const report = async (): Promise<void> => {
      const entry = this.entries.get(token);
      if (!entry) {return;}
      const current = await readOptional(entry.uri, entry.path).catch(() => undefined);
      if (current !== undefined && current === entry.expected) {return;}
      this.onExternalChange(token);
    };
    const subscriptions = [
      watcher.onDidChange(() => void report()),
      watcher.onDidCreate(() => void report()),
      watcher.onDidDelete(() => void report()),
    ];
    return vscode.Disposable.from(watcher, ...subscriptions);
  }
}

function displayPath(uri: vscode.Uri, fallback: string): string {
  const relative = vscode.workspace.asRelativePath(uri, false);
  return relative && relative !== uri.fsPath ? relative : fallback;
}

async function readOptional(uri: vscode.Uri, path: string): Promise<string | null> {
  try {
    return decoder.decode(await vscode.workspace.fs.readFile(uri));
  } catch (error) {
    if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
      return null;
    }
    if (error instanceof vscode.FileSystemError && error.code === 'FileIsADirectory') {
      throw new DrawNoteError('failed', `${path} is a folder, not a note file. It is left unchanged.`);
    }
    throw error;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
