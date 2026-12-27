import * as vscode from 'vscode';

// Keep in sync with the webview's exact-payload review limit.
const byteLimit = 32 * 1024;
type Provider = {
  selectChatModels(selector: vscode.LanguageModelChatSelector):
    Thenable<readonly Pick<vscode.LanguageModelChat, 'sendRequest'>[]>;
};
type Result = { ok: true; source: string } |
  { ok: false; code: 'invalid' | 'unavailable' | 'quota' | 'error'; message: string };
const unavailable: Result = {
  ok: false, code: 'unavailable',
  message: 'No VS Code Copilot model is available. Check model access in VS Code, retry, or use Paste changes (JSON).',
};

function failure(error: unknown): Result {
  if (error instanceof vscode.LanguageModelError) {
    if (error.code === 'NotFound' || error.code === 'NoPermissions') {return unavailable;}
    if (error.code === 'Blocked') {
      return {
        ok: false, code: 'quota',
        message: 'VS Code blocked this model request. Check your quota or access, retry later, or use Paste changes (JSON).',
      };
    }
  }
  // Provider errors can contain request data; never log or forward them.
  return { ok: false, code: 'error', message: 'The VS Code model request failed. Retry or use Paste changes (JSON).' };
}

export class DiagramModelRequests implements vscode.Disposable {
  private active?: { id: string; cancellation: vscode.CancellationTokenSource };

  constructor(private readonly provider: Provider | undefined = vscode.lm) {}

  public cancel(id: string | undefined): void {
    if (this.active?.id === id) {this.dispose();}
  }

  public dispose(): void {
    const active = this.active;
    this.active = undefined;
    active?.cancellation.cancel();
  }

  public async propose(id: string | undefined, payload: unknown): Promise<Result | undefined> {
    if (typeof id !== 'string' || !/^diagram-\d+$/.test(id) || typeof payload !== 'string'
      || !payload.trim() || Buffer.byteLength(payload, 'utf8') > byteLimit) {
      return { ok: false, code: 'invalid', message: 'The approved model payload is missing or too large.' };
    }
    if (this.active) {
      return { ok: false, code: 'error', message: 'Cancel the current model request before starting another.' };
    }
    if (!this.provider) {return unavailable;}
    const request = { id, cancellation: new vscode.CancellationTokenSource() };
    this.active = request;
    const { token } = request.cancellation;
    try {
      const [model] = await this.provider.selectChatModels({ vendor: 'copilot' });
      if (this.active !== request) {return;}
      if (!model) {return unavailable;}
      const response = await model.sendRequest([vscode.LanguageModelChatMessage.User(payload)], undefined, token);
      if (this.active !== request) {return;}
      let source = '';
      for await (const chunk of response.text) {
        if (this.active !== request) {return;}
        source += chunk;
        if (Buffer.byteLength(source, 'utf8') > byteLimit) {
          request.cancellation.cancel();
          return { ok: false, code: 'invalid', message: 'The model response is too large to review.' };
        }
      }
      if (this.active !== request) {return;}
      return { ok: true, source };
    } catch (error) {
      if (this.active === request) {return failure(error);}
    } finally {
      if (this.active === request) {this.active = undefined;}
      request.cancellation.dispose();
    }
  }
}
