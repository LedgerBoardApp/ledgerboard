type DriveRequest = {
  type?: string;
  requestId?: string;
  source?: string;
  id?: string;
  otherId?: string;
};

export interface DiagramDriveHost {
  handle(request: DriveRequest): Promise<Record<string, unknown>>;
  dispose(): Promise<{ ok: boolean }>;
}

export async function diagramDriveReply(message: DriveRequest, host?: DiagramDriveHost): Promise<Record<string, unknown>> {
  const { type, requestId, source, id, otherId } = message;
  const result = host
    ? await host.handle({ type, source, id, otherId })
    : { ok: false, available: false, code: 'unavailable', message: 'Google Drive diagram versions are unavailable in this build.' };
  return { ...result, type: 'diagramResult', requestId };
}
