export interface DiagramGithubRequest {
  type?: string;
  requestId?: string;
  source?: string;
  repository?: string;
  path?: string;
  branch?: string;
  name?: string;
  expectedSha?: string;
  bundle?: { boardSource: string; configSource: string; historySource: string };
  expected?: Record<string, string>;
}

export interface DiagramGithubHost {
  handle(message: DiagramGithubRequest): Promise<Record<string, unknown>>;
  dispose(): Promise<void>;
}

export async function diagramGithubReply(message: DiagramGithubRequest, host?: DiagramGithubHost): Promise<Record<string, unknown>> {
  const { type, requestId, source, repository, path, branch, name, expectedSha, bundle, expected } = message;
  const result = host
    ? await host.handle({ type, source, repository, path, branch, name, expectedSha,
      ...(bundle ? { bundle } : {}), ...(expected ? { expected } : {}) })
    : { ok: type === 'diagramGithubStatus', available: false };
  return { ...result, type: 'diagramResult', requestId };
}
