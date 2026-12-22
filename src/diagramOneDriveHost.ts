export interface DiagramOneDriveItem {
  id: string;
  name: string;
  eTag: string;
  createdDateTime?: string;
}

export interface DiagramOneDriveTransport {
  find(name: string, folder?: string): Promise<DiagramOneDriveItem | null>;
  list(folder?: string): Promise<DiagramOneDriveItem[]>;
  folders?(folder?: string): Promise<{ id: string; name: string }[]>;
  boardRead?(folder?: string): Promise<{ bundle: Record<string, string>; revisions: Record<string, string> }>;
  boardSave?(folder: string, bundle: Record<string, string>, expected?: Record<string, string>): Promise<{ persisted: string[]; revisions: Record<string, string> }>;
  read(item: DiagramOneDriveItem): Promise<Uint8Array>;
  upload(name: string, bytes: Uint8Array, folder?: string): Promise<void>;
  folder?(path: string, create?: boolean): Promise<{ id: string; name: string } | null>;
  disconnect(): Promise<void>;
}

export type ConnectDiagramOneDrive = (options: {
  signal: AbortSignal;
  mode?: 'app-folder' | 'my-drive';
  config?: { clientId?: string; tenant?: string };
}) => Promise<DiagramOneDriveTransport>;

interface VersionMessage {
  type?: string;
  requestId?: string;
  source?: string;
  parent?: string;
  version?: string;
  path?: string;
  name?: string;
  create?: boolean;
  mode?: 'app-folder' | 'my-drive';
  config?: { clientId?: string; tenant?: string };
  bundle?: { boardSource: string; configSource: string; historySource: string };
  expected?: Record<string, string>;
  board?: boolean;
}

export interface DiagramOneDriveSession {
  request(message: VersionMessage): Promise<Record<string, unknown>>;
  dispose(): Promise<void>;
}

export class DiagramOneDriveHost {
  private closed = false;

  constructor(private readonly session?: DiagramOneDriveSession) {}

  async handle(message: VersionMessage, post: (reply: Record<string, unknown>) => Thenable<boolean>): Promise<boolean> {
    if (!message.type?.startsWith('diagramOneDrive')) {return false;}
    if (this.closed || typeof message.requestId !== 'string') {return true;}
    const { type, requestId, source, parent, version, path, name, create, mode, config, bundle, expected, board } = message;
    const result = this.session
      ? await this.session.request({ type, source, parent, version, path, name, create, mode, config, bundle, expected, board })
      : { ok: type === 'diagramOneDriveStatus', available: false, connected: false, pending: false,
        message: 'OneDrive diagram versions are unavailable in this build.' };
    if (!this.closed) {await post({ ...result, type: 'diagramResult', requestId });}
    return true;
  }

  async dispose(): Promise<void> {
    this.closed = true;
    await this.session?.dispose();
  }
}
