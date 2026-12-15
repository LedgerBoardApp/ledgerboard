import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

/** Matches the diagram format's 4 MiB source limit. */
export const DIAGRAM_BYTE_LIMIT = 4 * 1024 * 1024;
const PNG_BYTE_LIMIT = 34 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const diagramExportTypes = {
  json: { title: 'Download a copy of the diagram', label: 'Save copy', filter: 'LedgerBoard diagram', extension: 'json' },
  svg: { title: 'Export the diagram as SVG', label: 'Export SVG', filter: 'SVG image', extension: 'svg' },
  mermaid: { title: 'Export the diagram as Mermaid', label: 'Export Mermaid', filter: 'Mermaid flowchart', extension: 'mmd' },
  png: { title: 'Export the diagram as PNG', label: 'Export PNG', filter: 'PNG image', extension: 'png' },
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

  public async exportCopy(uri: vscode.Uri, format: DiagramExportFormat, source: unknown): Promise<{ name: string }> {
    const name = baseName(uri);
    if (!name.toLowerCase().endsWith(`.${diagramExportTypes[format].extension}`)) {
      throw new DiagramFileError(`Choose a .${diagramExportTypes[format].extension} file for this export. Nothing was written.`, 'invalid');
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

  private async write(uri: vscode.Uri, source: string): Promise<DiagramFile> {
    await vscode.workspace.fs.writeFile(uri, Buffer.from(source, 'utf8'));
    const written = await readDiagramSource(uri);
    if (written !== source) {
      throw new DiagramFileError(`${baseName(uri)} did not read back as written. Check the file before editing further.`, 'error');
    }
    return { fileId: this.register(uri), name: baseName(uri), source };
  }
}
