import { performance } from 'node:perf_hooks';
import * as vscode from 'vscode';

interface StartupProfileOptions {
  enabled?: boolean;
  now?: () => number;
  write?: (line: string) => void;
}

export class StartupProfile {
  private readonly enabled: boolean;
  private readonly now: () => number;
  private readonly write: (line: string) => void;
  private channel: vscode.OutputChannel | undefined;
  private origin: number | undefined;

  public constructor(options: StartupProfileOptions = {}) {
    this.enabled = options.enabled ?? process.env.LEDGERBOARD_STARTUP_PROFILE === '1';
    this.now = options.now ?? (() => performance.timeOrigin + performance.now());
    this.write = options.write ?? ((line) => this.channel?.appendLine(line));
  }

  public get active(): boolean {
    return this.enabled;
  }

  public activate(context: vscode.ExtensionContext): void {
    if (!this.enabled) {return;}
    this.channel = vscode.window.createOutputChannel('LedgerBoard Startup');
    context.subscriptions.push(this.channel);
    this.begin('activation');
  }

  public begin(name: string): void {
    if (!this.enabled) {return;}
    this.origin = this.now();
    this.mark(name, this.origin);
  }

  public mark(name: string, at?: number): void {
    if (!this.enabled) {return;}
    at ??= this.now();
    if (!Number.isFinite(at)) {return;}
    this.origin ??= at;
    this.write(`${name}: ${(at - this.origin).toFixed(1)}ms`);
  }

  public stamp(html: string): string {
    return this.enabled ? html.replace('<body ', '<body data-ledgerboard-profile="true" ') : html;
  }
}

export const startupProfile = new StartupProfile();
