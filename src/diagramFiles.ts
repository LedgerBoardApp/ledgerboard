import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

/** Matches the diagram format's 4 MiB source limit. */
export const DIAGRAM_BYTE_LIMIT = 4 * 1024 * 1024;

export interface DiagramFile {
  fileId: string;
  name: string;
  source: string;
}

export type DiagramFailureCode = 'stale' | 'invalid' | 'error';

export class DiagramFileError extends Error {
  constructor(message: string, public readonly code: DiagramFailureCode) {
    super(message);
    this.name = 'DiagramFileError';
  }
}

function baseName(uri: vscode.Uri): string {
  return uri.path.split('/').filter(Boolean).at(-1) ?? 'diagram.ledger.json';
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
 */
export class DiagramFileStore {
  private readonly files = new Map<string, vscode.Uri>();

  public register(uri: vscode.Uri): string {
    for (const [fileId, known] of this.files) {
      if (known.toString() === uri.toString()) {return fileId;}
    }
    const fileId = `f${randomBytes(9).toString('hex')}`;
    this.files.set(fileId, uri);
    return fileId;
  }

  public uri(fileId: string): vscode.Uri | undefined {
    return this.files.get(fileId);
  }

  public async open(uri: vscode.Uri): Promise<DiagramFile> {
    const source = await readDiagramSource(uri);
    return { fileId: this.register(uri), name: baseName(uri), source };
  }

  public async save(fileId: string, expectedSource: string, source: unknown): Promise<DiagramFile> {
    assertSource(source);
    const uri = this.files.get(fileId);
    if (!uri) {throw new DiagramFileError('This diagram is no longer linked to a file. Use Save as.', 'error');}
    let current: string;
    try {
      current = await readDiagramSource(uri);
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
        throw new DiagramFileError(`${baseName(uri)} was moved or deleted. Use Save as to keep your diagram.`, 'stale');
      }
      throw error;
    }
    if (current !== expectedSource) {
      throw new DiagramFileError(
        `${baseName(uri)} changed outside LedgerBoard. Nothing was overwritten. Use Save as, or reopen the file.`,
        'stale',
      );
    }
    return this.write(uri, source);
  }

  public async saveAs(uri: vscode.Uri, source: unknown): Promise<DiagramFile> {
    assertSource(source);
    return this.write(uri, source);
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
