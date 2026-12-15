export interface DiagramOneDriveItem {
  id: string;
  name: string;
  eTag: string;
  createdDateTime?: string;
}

export interface DiagramOneDriveTransport {
  find(name: string): Promise<DiagramOneDriveItem | null>;
  list(): Promise<DiagramOneDriveItem[]>;
  read(item: DiagramOneDriveItem): Promise<Uint8Array>;
  upload(name: string, bytes: Uint8Array): Promise<void>;
  disconnect(): Promise<void>;
}

export type ConnectDiagramOneDrive = (options: { signal: AbortSignal }) => Promise<DiagramOneDriveTransport>;

interface VersionMessage {
  type?: string;
  requestId?: string;
  source?: string;
  parent?: string;
  version?: string;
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
    const { type, requestId, source, parent, version } = message;
    const result = this.session
      ? await this.session.request({ type, source, parent, version })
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
