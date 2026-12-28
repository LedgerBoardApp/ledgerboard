import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

const { parsePackSource } = require('../src/webview/diagram-packs.mjs') as {
  parsePackSource(source: unknown): { ok: boolean; errors: string[]; totalErrors: number; id?: string; pack?: unknown };
};

type DiagramTreeEntryType = 'file' | 'folder';

interface DiagramTreeRules {
  readonly DIAGRAMS_FOLDER: string;
  readonly DIAGRAM_EXTENSION: string;
  readonly LEGACY_DIAGRAM_EXTENSION: string;
  readonly TREE_DEPTH_LIMIT: number;
  readonly TREE_ENTRY_LIMIT: number;
  readonly PACK_SCAN_LIMIT: number;
  nameProblem(name: unknown): string | null;
  packFileNameProblem(name: unknown): string | null;
  isPackFolderName(name: unknown): boolean;
  isPackFileName(name: unknown): boolean;
  packFolderVisible(name: string, children: { name: string }[]): boolean;
  packInput(name: unknown, source: unknown, parse: typeof parsePackSource): ReturnType<typeof parsePackSource>;
  listPackFiles(folder: vscode.Uri | null, adapter: DiagramPackAdapter): Promise<DiagramPackListing>;
  readPackFile(folder: vscode.Uri | null, name: unknown, adapter: DiagramPackAdapter): Promise<{ name: string; source: string }>;
  writePackFile(folder: vscode.Uri, name: unknown, source: unknown, adapter: DiagramPackAdapter, parse: typeof parsePackSource): Promise<{ name: string }>;
  deletePackFile(folder: vscode.Uri | null, name: unknown, adapter: DiagramPackAdapter): Promise<Record<string, never>>;
  diagramNameProblem(name: unknown): string | null;
  isValidDiagramName(name: unknown): boolean;
  isValidFolderName(name: unknown): boolean;
  nameKey(name: string): string;
  parseTreePath(path: unknown, options?: { allowRoot?: boolean }): { segments: string[] | null; problem: string | null };
  joinTreePath(folder: string, name: string): string;
  isWithinTreePath(path: string, ancestor: string): boolean;
  sortTreeEntries<T extends { path: string; type: DiagramTreeEntryType; name: string }>(entries: T[]): T[];
  uniqueTreeName(name: string, takenKeys: Set<string>): string | null;
  renamedEntryName(currentName: string, requested: unknown, type: DiagramTreeEntryType): { name: string; problem: string | null };
  surveyTreeFolder<R>(path: string, ref: R, listChildren: (ref: R) => Promise<DiagramFolderChild<R>[]>): Promise<DiagramFolderSurvey<R>>;
  folderDeleteProblem(path: string, survey: DiagramFolderSurvey<unknown>): string | null;
}

interface DiagramFolderChild<R> {
  name: string;
  kind: 'file' | 'directory' | 'other';
  ref: R;
}

interface DiagramFolderSurvey<R> {
  folders: { path: string; ref: R }[];
  files: { path: string; ref: R }[];
  unmanaged: number;
  incomplete: boolean;
  /** Lists every diagram and folder found, so two surveys can be compared. */
  signature: string;
}

interface DiagramPackEntry {
  name: string;
  kind: 'file' | 'directory' | 'link' | 'other';
  ref: vscode.Uri;
}

interface DiagramPackListing {
  entries: { name: string; size?: number; error?: string; ref: vscode.Uri }[];
  count: number;
  total: number;
  truncated: boolean;
  error?: string;
}

interface DiagramPackAdapter {
  entries(folder: vscode.Uri): AsyncIterable<DiagramPackEntry>;
  stat(ref: vscode.Uri): Promise<{ kind: DiagramPackEntry['kind']; size: number; modified?: number }>;
  read(ref: vscode.Uri): Promise<string>;
  write(folder: vscode.Uri, name: string, source: string): Promise<void>;
  remove(folder: vscode.Uri, entry: DiagramPackEntry): Promise<void>;
}

/** The diagram folder naming and path rules, shared with the webview and the web app host. */
export const diagramTreeRules = require('../src/webview/diagram-tree-rules.js') as DiagramTreeRules;

/** Matches the diagram format's 4 MiB source limit. */
export const DIAGRAM_BYTE_LIMIT = 4 * 1024 * 1024;
/** Coalesces a burst of file events, such as a folder move, into one tree refresh. */
export const DIAGRAM_TREE_DEBOUNCE_MS = 200;
const STAT_BATCH_SIZE = 32;
const PNG_BYTE_LIMIT = 34 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const diagramExportTypes = {
  json: { title: 'Download a copy of the diagram', label: 'Save copy', filter: 'LedgerBoard diagram', extensions: ['ledgerdraw', 'json'] },
  svg: { title: 'Export the diagram as SVG', label: 'Export SVG', filter: 'SVG image', extensions: ['svg'] },
  mermaid: { title: 'Export the diagram as Mermaid', label: 'Export Mermaid', filter: 'Mermaid flowchart', extensions: ['mmd'] },
  png: { title: 'Export the diagram as PNG', label: 'Export PNG', filter: 'PNG image', extensions: ['png'] },
} as const;
export type DiagramExportFormat = keyof typeof diagramExportTypes;

export function isDiagramExportFormat(value: unknown): value is DiagramExportFormat {
  return typeof value === 'string' && Object.hasOwn(diagramExportTypes, value);
}

export interface DiagramFile {
  fileId: string;
  name: string;
  source: string;
}

export interface DiagramTreeFile extends DiagramFile {
  /** The file's relative POSIX path under the diagrams folder. */
  path: string;
}

export interface DiagramGalleryEntry {
  fileId: string;
  name: string;
}

export interface DiagramTreeEntry {
  path: string;
  type: DiagramTreeEntryType;
  name: string;
  fileId?: string;
  size?: number;
  modified?: number;
}

export interface DiagramTree {
  entries: DiagramTreeEntry[];
  truncated: boolean;
  rootAvailable: boolean;
  folderExists?: boolean;
  rootLabel: string;
}

export type DiagramFailureCode = 'stale' | 'invalid' | 'unsupported' | 'exists' | 'permission' | 'unmanaged' | 'error';

export class DiagramFileError extends Error {
  constructor(message: string, public readonly code: DiagramFailureCode) {
    super(message);
    this.name = 'DiagramFileError';
  }
}

interface LocatedEntry {
  uri: vscode.Uri;
  path: string;
  name: string;
  type: DiagramTreeEntryType;
  parent: vscode.Uri;
  parentPath: string;
}

interface DiagramWatch {
  readonly fileId: string;
  readonly onChange: () => void;
  uri: vscode.Uri;
  subscription?: vscode.Disposable;
}

function baseName(uri: vscode.Uri): string {
  return uri.path.split('/').filter(Boolean).at(-1) ?? 'diagram.ledger.json';
}

function isFileNotFound(error: unknown): boolean {
  return error instanceof vscode.FileSystemError && error.code === 'FileNotFound';
}

function treeSegments(path: unknown, allowRoot = false): string[] {
  const { segments, problem } = diagramTreeRules.parseTreePath(path, { allowRoot });
  if (!segments) {throw new DiagramFileError(problem ?? 'The diagram path is not valid.', 'invalid');}
  return segments;
}

/**
 * Explains why an existing entry cannot be used as a folder. Links are never
 * followed. Creating a folder over a file is a name collision; walking through
 * a file is an invalid path.
 */
function notAFolder(path: string, type: vscode.FileType, creating: boolean): DiagramFileError {
  if (type & vscode.FileType.SymbolicLink) {
    return new DiagramFileError(`${path} is a link. LedgerBoard does not follow links in the diagrams folder.`, 'invalid');
  }
  return creating
    ? new DiagramFileError(`${path} already exists and is not a folder.`, 'exists')
    : new DiagramFileError(`${path} is not a folder.`, 'invalid');
}

function isUnder(uri: vscode.Uri, ancestor: vscode.Uri): boolean {
  const key = uri.toString();
  const prefix = ancestor.toString();
  return key === prefix || key.startsWith(`${prefix}/`);
}

function assertSource(source: unknown): asserts source is string {
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > DIAGRAM_BYTE_LIMIT) {
    throw new DiagramFileError('The diagram is not text or exceeds the 4 MiB limit.', 'invalid');
  }
}

/**
 * Reads diagram bytes as strict UTF-8. A byte-order mark is kept so the shared
 * reader rejects it, as the format requires.
 */
export async function readDiagramSource(uri: vscode.Uri): Promise<string> {
  if ((await vscode.workspace.fs.stat(uri)).size > DIAGRAM_BYTE_LIMIT) {
    throw new DiagramFileError(`${baseName(uri)} exceeds the 4 MiB diagram limit.`, 'invalid');
  }
  const bytes = await vscode.workspace.fs.readFile(uri);
  if (bytes.byteLength > DIAGRAM_BYTE_LIMIT) {
    throw new DiagramFileError(`${baseName(uri)} exceeds the 4 MiB diagram limit.`, 'invalid');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new DiagramFileError(`${baseName(uri)} is not valid UTF-8 text.`, 'invalid');
  }
}

/**
 * Tracks the diagram files this panel opened or created. A save names a file
 * by an opaque ID and carries the text the editor last read or wrote, so a
 * file changed by anything else is never overwritten.
 *
 * Folder tree changes (create, rename, move, delete) run one at a time, after
 * every save already in flight, and saves wait for them. A rename or move
 * remaps the IDs of the files it carries, so an open diagram keeps saving to
 * its new location.
 */
export class DiagramFileStore {
  private readonly files = new Map<string, vscode.Uri>();
  private readonly fileIds = new Map<string, string>();
  private readonly retired = new Map<string, string>();
  /** The diagrams folder a file was listed or created in, which a read must still find it inside. */
  private readonly containers = new Map<string, vscode.Uri>();
  private readonly writes = new Map<string, Promise<DiagramFile>>();
  private readonly watches = new Set<DiagramWatch>();
  private mutations: Promise<unknown> = Promise.resolve();
  private pendingMutations = 0;

  public register(uri: vscode.Uri): string {
    const key = uri.toString();
    const known = this.fileIds.get(key);
    if (known) {return known;}
    const fileId = `f${randomBytes(9).toString('hex')}`;
    this.files.set(fileId, uri);
    this.fileIds.set(key, fileId);
    return fileId;
  }

  public uri(fileId: string): vscode.Uri | undefined {
    return this.files.get(fileId);
  }

  /** Reports external changes to one diagram, following it when LedgerBoard renames or moves it. */
  public watch(fileId: string, onChange: () => void): vscode.Disposable {
    const watch: DiagramWatch = { fileId, onChange, uri: this.requireUri(fileId) };
    this.watches.add(watch);
    this.attachWatcher(watch);
    return new vscode.Disposable(() => {
      this.watches.delete(watch);
      watch.subscription?.dispose();
    });
  }

  /**
   * Reports entries appearing or disappearing anywhere under `<root>/diagrams`,
   * including the folder itself. Content changes are not reported, so an
   * autosave does not trigger a tree refresh.
   */
  public watchTree(root: vscode.Uri, onChange: () => void, delay = DIAGRAM_TREE_DEBOUNCE_MS): vscode.Disposable {
    const folder = diagramTreeRules.DIAGRAMS_FOLDER;
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(root, `{${folder},${folder}/**}`), false, false, false,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        onChange();
      }, delay);
    };
    const contentChanged = (uri: vscode.Uri) => {
      const segments = uri.path.split('/');
      if (segments.length >= 3 && segments.at(-3)?.toLowerCase() === folder && diagramTreeRules.isPackFolderName(segments.at(-2))
        && diagramTreeRules.isPackFileName(segments.at(-1))) {changed();}
    };
    return vscode.Disposable.from(watcher, watcher.onDidCreate(changed), watcher.onDidDelete(changed),
      watcher.onDidChange(contentChanged),
      new vscode.Disposable(() => clearTimeout(timer)));
  }

  public async open(uri: vscode.Uri): Promise<DiagramFile> {
    const source = await readDiagramSource(uri);
    return { fileId: this.register(uri), name: baseName(uri), source };
  }

  public async list(root: vscode.Uri): Promise<{ entries: DiagramGalleryEntry[]; truncated: boolean }> {
    const directory = vscode.Uri.joinPath(root, 'diagrams');
    let names: [string, vscode.FileType][];
    try {
      if ((await vscode.workspace.fs.stat(directory)).type !== vscode.FileType.Directory) {
        return { entries: [], truncated: false };
      }
      names = await vscode.workspace.fs.readDirectory(directory);
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
        return { entries: [], truncated: false };
      }
      throw error;
    }
    const entries: DiagramGalleryEntry[] = [];
    for (const [name, type] of names.slice(0, 2000)) {
      if (type !== vscode.FileType.File || !/^[^/\\]+\.ledger\.json$/.test(name)
          || [...name].some((character) => character.charCodeAt(0) < 32)) {continue;}
      if (entries.length === 200) {return { entries, truncated: true };}
      const fileId = this.register(vscode.Uri.joinPath(directory, name));
      this.containers.set(fileId, directory);
      entries.push({ fileId, name });
    }
    return { entries, truncated: names.length > 2000 };
  }

  /**
   * Lists every diagram and folder under `<root>/diagrams`, breadth first so a
   * capped listing keeps the shallow entries, and in tree order. Links and
   * names a host could not address are skipped.
   */
  public async tree(root: vscode.Uri, boardOnly = false): Promise<DiagramTree> {
    await this.idle();
    const rootLabel = `${baseName(root)}/${diagramTreeRules.DIAGRAMS_FOLDER}`;
    const directory = await this.diagramsFolder(root, false);
    if (!directory) {
      const tree: DiagramTree = { entries: [], truncated: false, rootAvailable: true, rootLabel };
      if (boardOnly) {tree.folderExists = false;}
      return tree;
    }
    const entries: DiagramTreeEntry[] = [];
    const files: { entry: DiagramTreeEntry; uri: vscode.Uri }[] = [];
    const folders = [{ uri: directory, path: '', depth: 0 }];
    let truncated = false;
    for (let index = 0; index < folders.length && !truncated; index += 1) {
      const folder = folders[index];
      let children: [string, vscode.FileType][];
      try {
        children = await vscode.workspace.fs.readDirectory(folder.uri);
      } catch (error) {
        if (isFileNotFound(error)) {continue;}
        throw error;
      }
      for (const [name, type] of children) {
        const isFolder = type === vscode.FileType.Directory && diagramTreeRules.isValidFolderName(name);
        if (!isFolder && !(type === vscode.FileType.File && diagramTreeRules.isValidDiagramName(name))) {continue;}
        if (folder.path === '' && isFolder && diagramTreeRules.isPackFolderName(name)) {
          const children = (await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(folder.uri, name))).map(([child]) => ({ name: child }));
          if (!diagramTreeRules.packFolderVisible(name, children)) {continue;}
        }
        if (folder.depth >= diagramTreeRules.TREE_DEPTH_LIMIT || entries.length >= diagramTreeRules.TREE_ENTRY_LIMIT) {
          truncated = true;
          break;
        }
        const path = diagramTreeRules.joinTreePath(folder.path, name);
        const uri = vscode.Uri.joinPath(folder.uri, name);
        if (isFolder) {
          entries.push({ path, type: 'folder', name });
          folders.push({ uri, path, depth: folder.depth + 1 });
        } else {
          const entry: DiagramTreeEntry = { path, type: 'file', name, fileId: this.register(uri) };
          this.containers.set(entry.fileId as string, directory);
          entries.push(entry);
          files.push({ entry, uri });
        }
      }
    }
    for (let start = 0; start < files.length; start += STAT_BATCH_SIZE) {
      await Promise.all(files.slice(start, start + STAT_BATCH_SIZE).map(async ({ entry, uri }) => {
        try {
          const stat = await vscode.workspace.fs.stat(uri);
          entry.size = stat.size;
          entry.modified = stat.mtime;
        } catch {
          // A file removed during the listing keeps its entry; the next refresh drops it.
        }
      }));
    }
    const tree: DiagramTree = { entries: diagramTreeRules.sortTreeEntries(entries), truncated, rootAvailable: true, rootLabel };
    if (boardOnly) {tree.folderExists = true;}
    return tree;
  }

  public async listPacks(root: vscode.Uri): Promise<Omit<DiagramPackListing, 'entries'> & { entries: Omit<DiagramPackListing['entries'][number], 'ref'>[] }> {
    await this.idle();
    return this.packOperation(async () => {
      const folder = await this.packFolder(root, false);
      const listing = await diagramTreeRules.listPackFiles(folder, this.packAdapter());
      return { ...listing, entries: listing.entries.map(({ ref: _ref, ...entry }) => entry) };
    });
  }

  public async readPack(root: vscode.Uri, name: unknown): Promise<{ name: string; source: string }> {
    await this.idle();
    return this.packOperation(async () => diagramTreeRules.readPackFile(await this.packFolder(root, false), name, this.packAdapter()));
  }

  public async writePack(root: vscode.Uri, name: unknown, source: unknown): Promise<{ name: string }> {
    return this.packOperation(async () => {
      diagramTreeRules.packInput(name, source, parsePackSource);
      return this.mutate(() => this.packOperation(async () => {
        const folder = await this.packFolder(root, true);
        if (!folder) {throw new DiagramFileError('The packs folder could not be created.', 'error');}
        return diagramTreeRules.writePackFile(folder, name, source, this.packAdapter(), parsePackSource);
      }));
    });
  }

  public async deletePack(root: vscode.Uri, name: unknown): Promise<Record<string, never>> {
    return this.mutate(() => this.packOperation(async () =>
      diagramTreeRules.deletePackFile(await this.packFolder(root, false), name, this.packAdapter())));
  }

  /** The picker explicitly authorizes a file outside diagrams; it is read but never registered or copied here. */
  public async openPack(uri: vscode.Uri): Promise<{ name: string; source: string }> {
    const name = baseName(uri);
    const problem = diagramTreeRules.packFileNameProblem(name);
    if (problem) {throw new DiagramFileError(problem, 'invalid');}
    const stat = await this.packStat(uri);
    if (stat.kind === 'link') {throw new DiagramFileError(`${name} is a link. LedgerBoard does not follow links.`, 'invalid');}
    if (stat.kind !== 'file') {throw new DiagramFileError(`${name} is not a regular shape pack file.`, 'invalid');}
    if (stat.size > DIAGRAM_BYTE_LIMIT) {throw new DiagramFileError(`${name} exceeds the 4 MiB pack limit.`, 'invalid');}
    const source = await readDiagramSource(uri);
    if (source.charCodeAt(0) === 0xfeff) {throw new DiagramFileError(`${name} has a byte-order mark. Use UTF-8 without a byte-order mark.`, 'invalid');}
    return { name, source };
  }

  private async packFolder(root: vscode.Uri, create: boolean): Promise<vscode.Uri | null> {
    const directory = await this.diagramsFolder(root, create);
    if (!directory) {return null;}
    const existing = await this.findChild(directory, 'packs');
    if (!existing) {
      if (!create) {return null;}
      const uri = vscode.Uri.joinPath(directory, 'packs');
      await vscode.workspace.fs.createDirectory(uri);
      return uri;
    }
    if (existing[1] & vscode.FileType.SymbolicLink) {
      throw new DiagramFileError('The packs folder is a link. LedgerBoard does not follow links.', 'invalid');
    }
    if (existing[1] !== vscode.FileType.Directory) {
      throw new DiagramFileError('packs is not a regular folder. LedgerBoard cannot use it for shape packs.', 'invalid');
    }
    return vscode.Uri.joinPath(directory, existing[0]);
  }

  private packKind(type: vscode.FileType): DiagramPackEntry['kind'] {
    if (type & vscode.FileType.SymbolicLink) {return 'link';}
    return type === vscode.FileType.File ? 'file' : type === vscode.FileType.Directory ? 'directory' : 'other';
  }

  private async packStat(uri: vscode.Uri): Promise<{ kind: DiagramPackEntry['kind']; size: number; modified: number }> {
    const stat = await vscode.workspace.fs.stat(uri);
    return { kind: this.packKind(stat.type), size: stat.size, modified: stat.mtime };
  }

  private packAdapter(): DiagramPackAdapter {
    const store = this;
    return {
      async *entries(folder) {
        for (const [name, type] of await vscode.workspace.fs.readDirectory(folder)) {
          yield { name, kind: store.packKind(type), ref: vscode.Uri.joinPath(folder, name) };
        }
      },
      stat: (uri) => this.packStat(uri),
      read: (uri) => readDiagramSource(uri),
      async write(folder, name, source) {
        const uri = vscode.Uri.joinPath(folder, name);
        const edit = new vscode.WorkspaceEdit();
        edit.createFile(uri, { overwrite: false, contents: Buffer.from(source, 'utf8') });
        if (!await vscode.workspace.applyEdit(edit)) {
          throw new DiagramFileError(`${name} could not be created. Nothing was overwritten.`, 'error');
        }
      },
      async remove(_folder, entry) {await vscode.workspace.fs.delete(entry.ref, { recursive: false, useTrash: true });},
    };
  }

  private async packOperation<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof vscode.FileSystemError) {
        if (error.code === 'FileExists') {throw new DiagramFileError('The pack already exists. Nothing was overwritten.', 'exists');}
        if (error.code === 'FileNotFound') {throw new DiagramFileError('The pack was moved or deleted. Refresh the pack list.', 'stale');}
        if (error.code === 'NoPermissions') {throw new DiagramFileError(error.message, 'permission');}
      }
      if (error instanceof DiagramFileError && error.code === 'error' && /does not follow links/.test(error.message)) {
        throw new DiagramFileError(error.message, 'invalid');
      }
      if (error instanceof Error && 'code' in error && typeof error.code === 'string'
        && ['invalid', 'exists', 'stale', 'permission', 'unmanaged', 'error', 'unsupported'].includes(error.code)) {
        throw new DiagramFileError(error.message, error.code as DiagramFailureCode);
      }
      throw error;
    }
  }

  private async protectPackFolder(directory: vscode.Uri, entry: LocatedEntry): Promise<void> {
    if (entry.type !== 'folder' || !diagramTreeRules.isPackFolderName(entry.name) || entry.parent.toString() !== directory.toString()) {return;}
    const children = await vscode.workspace.fs.readDirectory(entry.uri);
    if (children.some(([name]) => diagramTreeRules.isPackFileName(name))) {
      throw new DiagramFileError('packs holds shape packs. Use Shapes and icons to remove them before changing this folder.', 'unmanaged');
    }
  }

  public async read(fileId: string): Promise<DiagramFile> {
    await this.idle();
    return this.readCurrent(fileId);
  }

  private async readCurrent(fileId: string): Promise<DiagramFile> {
    const uri = this.requireUri(fileId);
    const container = this.containers.get(fileId);
    try {
      if (container && !await this.isContainedFile(container, uri)) {
        throw new DiagramFileError(`${baseName(uri)} is no longer a regular diagram file.`, 'stale');
      }
      return { fileId, name: baseName(uri), source: await readDiagramSource(uri) };
    } catch (error) {
      if (isFileNotFound(error)) {
        throw new DiagramFileError(`${baseName(uri)} was moved or deleted. Use Save as to keep your diagram.`, 'stale');
      }
      throw error;
    }
  }

  /** Whether every step from the diagrams folder to the file is a real folder and the file a real file. */
  private async isContainedFile(container: vscode.Uri, uri: vscode.Uri): Promise<boolean> {
    if (!uri.path.startsWith(`${container.path}/`)
      || (await vscode.workspace.fs.stat(container)).type !== vscode.FileType.Directory) {return false;}
    const segments = uri.path.slice(container.path.length + 1).split('/');
    let current = container;
    for (const [index, segment] of segments.entries()) {
      current = vscode.Uri.joinPath(current, segment);
      const expected = index === segments.length - 1 ? vscode.FileType.File : vscode.FileType.Directory;
      if ((await vscode.workspace.fs.stat(current)).type !== expected) {return false;}
    }
    return true;
  }

  public async save(fileId: string, expectedSource: string, source: unknown): Promise<DiagramFile> {
    assertSource(source);
    // Checked and registered without an intervening await, so a tree change
    // either finishes first or waits for this write.
    while (this.pendingMutations > 0) {await this.mutations;}
    const uri = this.requireUri(fileId);
    const key = uri.toString();
    const write = async () => {
      const current = await this.readCurrent(fileId);
      if (current.source !== expectedSource || vscode.workspace.textDocuments.some((document) =>
        document.isDirty && document.uri.toString() === key)) {
        throw new DiagramFileError(`${baseName(uri)} changed outside LedgerBoard. Nothing was overwritten.`, 'stale');
      }
      return this.write(uri, source);
    };
    const last = this.writes.get(key);
    const next = last ? last.then(write, write) : write();
    this.writes.set(key, next);
    try {
      return await next;
    } finally {
      if (this.writes.get(key) === next) {this.writes.delete(key);}
    }
  }

  private requireUri(fileId: string): vscode.Uri {
    const uri = this.files.get(fileId);
    if (uri) {return uri;}
    const retired = this.retired.get(fileId);
    if (retired !== undefined) {
      throw new DiagramFileError(`${retired} was moved or deleted. Use Save as to keep your diagram.`, 'stale');
    }
    throw new DiagramFileError('This diagram is no longer linked to a file. Use Save as.', 'error');
  }

  private requireCopyTarget(uri: vscode.Uri, fileId: string | undefined): void {
    if (fileId && this.uri(fileId)?.toString() === uri.toString()) {
      throw new DiagramFileError('Choose a new file to save a copy. To update the open file, use Save.', 'stale');
    }
  }

  public async saveAs(uri: vscode.Uri, source: unknown, fileId?: string): Promise<DiagramFile> {
    this.requireCopyTarget(uri, fileId);
    assertSource(source);
    return this.write(uri, source);
  }

  public async exportCopy(uri: vscode.Uri, format: DiagramExportFormat, source: unknown, fileId?: string): Promise<{ name: string }> {
    this.requireCopyTarget(uri, fileId);
    const name = baseName(uri);
    const { extensions } = diagramExportTypes[format];
    if (!extensions.some((extension) => name.toLowerCase().endsWith(`.${extension}`))) {
      throw new DiagramFileError(`Choose a .${extensions[0]} file for this export. Nothing was written.`, 'invalid');
    }
    let bytes: Buffer;
    if (format === 'png') {
      if (typeof source !== 'string' || source.length > 4 * Math.ceil(PNG_BYTE_LIMIT / 3)) {
        throw new DiagramFileError('The PNG exceeds the export size limit or is not encoded correctly.', 'invalid');
      }
      bytes = Buffer.from(source, 'base64');
      if (bytes.length > PNG_BYTE_LIMIT || bytes.toString('base64') !== source
        || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
        throw new DiagramFileError('The export is not a valid PNG payload.', 'invalid');
      }
    } else {
      assertSource(source);
      bytes = Buffer.from(source, 'utf8');
    }
    await vscode.workspace.fs.writeFile(uri, bytes);
    if (!bytes.equals(await vscode.workspace.fs.readFile(uri))) {
      throw new DiagramFileError(`${name} did not read back as written. Check the exported copy.`, 'error');
    }
    return { name };
  }

  /** Creates a legacy gallery diagram with a generated name directly in the diagrams folder. */
  public async create(root: vscode.Uri, source: unknown): Promise<DiagramFile> {
    assertSource(source);
    return this.mutate(async () => {
      const directory = await this.requireDiagramsFolder(root);
      const uri = vscode.Uri.joinPath(directory, `diagram-${randomBytes(12).toString('hex')}.ledger.json`);
      return this.createNew(uri, source, directory);
    });
  }

  /**
   * Creates a diagram at a tree path, creating its parent folders. A taken name
   * fails with `exists`, or with `unique` becomes the first free "name 2",
   * "name 3"…. An existing file is never overwritten.
   */
  public async createAt(root: vscode.Uri, path: unknown, source: unknown, unique = false): Promise<DiagramTreeFile> {
    assertSource(source);
    const segments = treeSegments(path);
    const requested = segments[segments.length - 1];
    const problem = diagramTreeRules.diagramNameProblem(requested);
    if (problem) {throw new DiagramFileError(problem, 'invalid');}
    return this.mutate(async () => {
      const directory = await this.requireDiagramsFolder(root);
      const parent = await this.ensureFolder(directory, segments.slice(0, -1));
      const taken = new Set((await vscode.workspace.fs.readDirectory(parent.uri)).map(([name]) => diagramTreeRules.nameKey(name)));
      const name = unique
        ? diagramTreeRules.uniqueTreeName(requested, taken)
        : taken.has(diagramTreeRules.nameKey(requested)) ? null : requested;
      if (!name) {
        throw new DiagramFileError(unique
          ? `No free name is left for ${requested}. Nothing was created.`
          : `${diagramTreeRules.joinTreePath(parent.path, requested)} already exists. Nothing was overwritten.`, 'exists');
      }
      const file = await this.createNew(vscode.Uri.joinPath(parent.uri, name), source, directory);
      return { ...file, path: diagramTreeRules.joinTreePath(parent.path, name) };
    });
  }

  /** Creates a folder and any missing parents. An existing folder is reused. */
  public async newFolder(root: vscode.Uri, path: unknown): Promise<{ path: string }> {
    const segments = treeSegments(path);
    return this.mutate(async () => {
      const folder = await this.ensureFolder(await this.requireDiagramsFolder(root), segments);
      return { path: folder.path };
    });
  }

  /** Renames a diagram or folder in place. A file keeps its extension when the new name has none. */
  public async rename(root: vscode.Uri, path: unknown, requestedName: unknown): Promise<{ path: string; fileId?: string }> {
    const segments = treeSegments(path);
    return this.mutate(async () => {
      const directory = await this.existingDiagramsFolder(root);
      const entry = await this.locate(directory, segments);
      await this.protectPackFolder(directory, entry);
      const { name, problem } = diagramTreeRules.renamedEntryName(entry.name, requestedName, entry.type);
      if (problem) {throw new DiagramFileError(problem, 'invalid');}
      const target = vscode.Uri.joinPath(entry.parent, name);
      if (name !== entry.name) {
        if (diagramTreeRules.nameKey(name) !== diagramTreeRules.nameKey(entry.name)) {
          await this.requireFreeName(entry.parent, entry.parentPath, name);
        }
        await this.relocate(entry.uri, target);
      }
      return this.relocated(directory, entry.type, target, diagramTreeRules.joinTreePath(entry.parentPath, name));
    });
  }

  /** Moves a diagram or folder into another folder; `""` is the diagrams folder itself. */
  public async move(root: vscode.Uri, path: unknown, folder: unknown): Promise<{ path: string; fileId?: string }> {
    const segments = treeSegments(path);
    const folderSegments = treeSegments(folder, true);
    return this.mutate(async () => {
      const directory = await this.existingDiagramsFolder(root);
      const entry = await this.locate(directory, segments);
      await this.protectPackFolder(directory, entry);
      const target = folderSegments.length > 0
        ? await this.locate(directory, folderSegments)
        : { uri: directory, path: '', type: 'folder' as const };
      if (target.type !== 'folder') {throw new DiagramFileError(`${target.path} is not a folder.`, 'invalid');}
      if (entry.type === 'folder' && diagramTreeRules.isWithinTreePath(target.path, entry.path)) {
        throw new DiagramFileError(`${entry.name} cannot move into itself.`, 'invalid');
      }
      if (diagramTreeRules.nameKey(target.path) === diagramTreeRules.nameKey(entry.parentPath)) {
        return this.relocated(directory, entry.type, entry.uri, entry.path);
      }
      const height = entry.type === 'folder' ? await this.subtreeHeight(entry.uri) : 0;
      if (folderSegments.length + 1 + height > diagramTreeRules.TREE_DEPTH_LIMIT) {
        throw new DiagramFileError(
          `Moving ${entry.name} there would nest diagrams more than ${diagramTreeRules.TREE_DEPTH_LIMIT} levels deep.`, 'invalid');
      }
      await this.requireFreeName(target.uri, target.path, entry.name);
      const destination = vscode.Uri.joinPath(target.uri, entry.name);
      await this.relocate(entry.uri, destination);
      return this.relocated(directory, entry.type, destination, diagramTreeRules.joinTreePath(target.path, entry.name));
    });
  }

  /**
   * Moves a diagram or folder to the operating system trash, so it can be
   * restored. Where the trash is unavailable nothing is deleted. A folder is
   * deleted only when everything inside it is a diagram or a folder, checked
   * twice so a change made during the check is noticed.
   */
  public async delete(root: vscode.Uri, path: unknown): Promise<Record<string, never>> {
    const segments = treeSegments(path);
    return this.mutate(async () => {
      const directory = await this.existingDiagramsFolder(root);
      const entry = await this.locate(directory, segments);
      await this.protectPackFolder(directory, entry);
      let recursive = false;
      if (entry.type === 'folder') {
        const checked = await this.surveyForDelete(entry);
        const rechecked = await this.surveyForDelete(entry);
        if (rechecked.signature !== checked.signature) {
          throw new DiagramFileError(
            `${entry.path} changed while it was being deleted, so nothing was deleted. Refresh the list and try again.`, 'stale');
        }
        recursive = rechecked.folders.length + rechecked.files.length > 0;
      }
      try {
        // The trash takes a folder whole, so restoring it brings back everything that was checked.
        await vscode.workspace.fs.delete(entry.uri, { recursive, useTrash: true });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new DiagramFileError(`${entry.path} could not be moved to the trash, so nothing was deleted. ${reason}`, 'error');
      }
      this.retire(entry.uri);
      return {};
    });
  }

  /** Lists a folder while checking it before a delete; tests override it to change the folder between checks. */
  protected readFolder(uri: vscode.Uri): Thenable<[string, vscode.FileType][]> {
    return vscode.workspace.fs.readDirectory(uri);
  }

  /** Walks everything below a folder, refusing a delete that would remove anything LedgerBoard does not manage. */
  private async surveyForDelete(entry: LocatedEntry): Promise<DiagramFolderSurvey<vscode.Uri>> {
    let survey: DiagramFolderSurvey<vscode.Uri>;
    try {
      survey = await diagramTreeRules.surveyTreeFolder(entry.path, entry.uri, async (folder: vscode.Uri) =>
        (await this.readFolder(folder)).map(([name, type]): DiagramFolderChild<vscode.Uri> => ({
          name,
          kind: type === vscode.FileType.Directory ? 'directory' : type === vscode.FileType.File ? 'file' : 'other',
          ref: vscode.Uri.joinPath(folder, name),
        })));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const code = isFileNotFound(error) ? 'stale'
        : error instanceof vscode.FileSystemError && error.code === 'NoPermissions' ? 'permission' : 'error';
      throw new DiagramFileError(`LedgerBoard could not check everything in ${entry.path}, so nothing was deleted. ${reason}`, code);
    }
    const problem = diagramTreeRules.folderDeleteProblem(entry.path, survey);
    if (problem) {throw new DiagramFileError(problem, 'unmanaged');}
    return survey;
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    this.pendingMutations += 1;
    const run = async () => {
      await Promise.allSettled([...this.writes.values()]);
      return operation();
    };
    const next = this.mutations.then(run).finally(() => { this.pendingMutations -= 1; });
    this.mutations = next.catch(() => undefined);
    return next;
  }

  private async idle(): Promise<void> {
    while (this.pendingMutations > 0) {await this.mutations;}
  }

  /** The diagrams folder, or undefined when it does not exist yet. It must be a real folder, not a link. */
  private async diagramsFolder(root: vscode.Uri, create: boolean): Promise<vscode.Uri | undefined> {
    const directory = vscode.Uri.joinPath(root, diagramTreeRules.DIAGRAMS_FOLDER);
    let type: vscode.FileType | undefined;
    try {
      type = (await vscode.workspace.fs.stat(directory)).type;
    } catch (error) {
      if (!isFileNotFound(error)) {throw error;}
    }
    if (type === undefined) {
      if (!create) {return undefined;}
      await vscode.workspace.fs.createDirectory(directory);
      type = (await vscode.workspace.fs.stat(directory)).type;
    }
    if (type !== vscode.FileType.Directory) {
      throw new DiagramFileError('The diagrams folder is not a regular folder. LedgerBoard does not follow links.', 'error');
    }
    return directory;
  }

  private async requireDiagramsFolder(root: vscode.Uri): Promise<vscode.Uri> {
    return await this.diagramsFolder(root, true) as vscode.Uri;
  }

  private async existingDiagramsFolder(root: vscode.Uri): Promise<vscode.Uri> {
    const directory = await this.diagramsFolder(root, false);
    if (!directory) {throw new DiagramFileError('The diagrams folder was moved or deleted. Refresh the list.', 'stale');}
    return directory;
  }

  /** Finds a child by exact name, or by the name the file system would treat as the same. */
  private async findChild(folder: vscode.Uri, name: string): Promise<[string, vscode.FileType] | undefined> {
    const children = await vscode.workspace.fs.readDirectory(folder);
    const key = diagramTreeRules.nameKey(name);
    return children.find(([child]) => child === name) ?? children.find(([child]) => diagramTreeRules.nameKey(child) === key);
  }

  private async requireFreeName(folder: vscode.Uri, folderPath: string, name: string): Promise<void> {
    const conflict = await this.findChild(folder, name);
    if (conflict) {
      throw new DiagramFileError(
        `${diagramTreeRules.joinTreePath(folderPath, conflict[0])} already exists. Nothing was overwritten.`, 'exists');
    }
  }

  /** Resolves a tree path to an existing diagram or folder, using the names as stored on disk. */
  private async locate(directory: vscode.Uri, segments: string[]): Promise<LocatedEntry> {
    let uri = directory;
    let path = '';
    for (const [index, segment] of segments.entries()) {
      const child = await this.findChild(uri, segment);
      const requested = diagramTreeRules.joinTreePath(path, segment);
      if (!child) {throw new DiagramFileError(`${requested} was moved or deleted. Refresh the list.`, 'stale');}
      const [name, type] = child;
      const parent = uri;
      const parentPath = path;
      uri = vscode.Uri.joinPath(uri, name);
      path = diagramTreeRules.joinTreePath(path, name);
      if (index < segments.length - 1) {
        if (type !== vscode.FileType.Directory) {throw notAFolder(path, type, false);}
        continue;
      }
      if (type === vscode.FileType.Directory) {return { uri, path, name, type: 'folder', parent, parentPath };}
      if (type === vscode.FileType.File && diagramTreeRules.isValidDiagramName(name)) {
        return { uri, path, name, type: 'file', parent, parentPath };
      }
      throw new DiagramFileError(`${path} is not a diagram or a folder LedgerBoard manages.`, 'invalid');
    }
    throw new DiagramFileError('Choose a diagram or folder.', 'invalid');
  }

  /** Walks or creates each folder below the diagrams folder, reusing an existing folder of the same name. */
  private async ensureFolder(directory: vscode.Uri, segments: string[]): Promise<{ uri: vscode.Uri; path: string }> {
    let uri = directory;
    let path = '';
    for (const segment of segments) {
      const child = await this.findChild(uri, segment);
      const name = child?.[0] ?? segment;
      uri = vscode.Uri.joinPath(uri, name);
      path = diagramTreeRules.joinTreePath(path, name);
      if (child) {
        if (child[1] !== vscode.FileType.Directory) {throw notAFolder(path, child[1], true);}
        continue;
      }
      await vscode.workspace.fs.createDirectory(uri);
      const type = (await vscode.workspace.fs.stat(uri)).type;
      if (type !== vscode.FileType.Directory) {throw notAFolder(path, type, true);}
    }
    return { uri, path };
  }

  /** Counts how many levels of diagrams and folders lie below a folder, stopping past the depth limit. */
  private async subtreeHeight(folder: vscode.Uri): Promise<number> {
    let level = [folder];
    let height = 0;
    while (level.length > 0 && height <= diagramTreeRules.TREE_DEPTH_LIMIT) {
      const next: vscode.Uri[] = [];
      let found = false;
      for (const current of level) {
        for (const [name, type] of await vscode.workspace.fs.readDirectory(current)) {
          if (type === vscode.FileType.Directory && diagramTreeRules.isValidFolderName(name)) {
            found = true;
            next.push(vscode.Uri.joinPath(current, name));
          } else if (type === vscode.FileType.File && diagramTreeRules.isValidDiagramName(name)) {
            found = true;
          }
        }
      }
      if (!found) {break;}
      height += 1;
      level = next;
    }
    return height;
  }

  private async createNew(uri: vscode.Uri, source: string, directory: vscode.Uri): Promise<DiagramFile> {
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(uri, { overwrite: false, contents: Buffer.from(source, 'utf8') });
    if (!await vscode.workspace.applyEdit(edit)) {
      throw new DiagramFileError('The diagram file could not be created. Nothing was overwritten.', 'error');
    }
    // An ID left from an earlier file at this path must not reach the new one.
    this.retire(uri);
    const file = await this.open(uri);
    if (file.source !== source) {
      throw new DiagramFileError(`${file.name} did not read back as written.`, 'error');
    }
    this.containers.set(file.fileId, directory);
    return file;
  }

  private async relocate(from: vscode.Uri, to: vscode.Uri): Promise<void> {
    try {
      await vscode.workspace.fs.rename(from, to, { overwrite: false });
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileExists') {
        throw new DiagramFileError(`${baseName(to)} already exists. Nothing was overwritten.`, 'exists');
      }
      throw error;
    }
    this.remap(from, to);
  }

  private relocated(directory: vscode.Uri, type: DiagramTreeEntryType, uri: vscode.Uri, path: string): { path: string; fileId?: string } {
    if (type === 'folder') {return { path };}
    const fileId = this.register(uri);
    this.containers.set(fileId, directory);
    return { path, fileId };
  }

  /** Points every registered file at or below `from` at its new location and moves its watcher. */
  private remap(from: vscode.Uri, to: vscode.Uri): void {
    this.retire(to);
    const moved = new Map<string, vscode.Uri>();
    for (const [fileId, uri] of this.files) {
      if (isUnder(uri, from)) {moved.set(fileId, to.with({ path: `${to.path}${uri.path.slice(from.path.length)}` }));}
    }
    for (const fileId of moved.keys()) {this.fileIds.delete((this.files.get(fileId) as vscode.Uri).toString());}
    for (const [fileId, uri] of moved) {
      this.files.set(fileId, uri);
      this.fileIds.set(uri.toString(), fileId);
    }
    for (const watch of this.watches) {
      if (moved.has(watch.fileId)) {this.attachWatcher(watch);}
    }
  }

  /** Unlinks registrations at or below a removed path; a later save reports the file as moved or deleted. */
  private retire(target: vscode.Uri): void {
    for (const [fileId, uri] of this.files) {
      if (!isUnder(uri, target)) {continue;}
      this.files.delete(fileId);
      this.fileIds.delete(uri.toString());
      this.containers.delete(fileId);
      this.retired.set(fileId, baseName(uri));
    }
  }

  private attachWatcher(watch: DiagramWatch): void {
    watch.subscription?.dispose();
    watch.uri = this.files.get(watch.fileId) ?? watch.uri;
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.joinPath(watch.uri, '..'), '*'),
    );
    const notify = (changed: vscode.Uri) => {
      if (changed.toString() === watch.uri.toString()) {watch.onChange();}
    };
    watch.subscription = vscode.Disposable.from(watcher,
      watcher.onDidChange(notify), watcher.onDidCreate(notify), watcher.onDidDelete(notify));
  }

  private async write(uri: vscode.Uri, source: string): Promise<DiagramFile> {
    await vscode.workspace.fs.writeFile(uri, Buffer.from(source, 'utf8'));
    const written = await readDiagramSource(uri);
    if (written !== source) {
      throw new DiagramFileError(`${baseName(uri)} did not read back as written. Check the file before editing further.`, 'error');
    }
    return { fileId: this.register(uri), name: baseName(uri), source };
  }
}
