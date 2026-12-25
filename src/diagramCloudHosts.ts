import * as vscode from 'vscode';
import { type DiagramDriveHost } from './diagramDriveBridge';
import { type DiagramGithubHost } from './diagramGithubBridge';
import { type ConnectDiagramOneDrive, type DiagramOneDriveTransport } from './diagramOneDriveHost';

interface GoogleAuthModule {
  createDiagramDriveBroker(options: {
    origin: string;
    brokerUrl?: string;
    allowCustom?: boolean;
    open: () => { navigate(url: string): Promise<void> };
  }): unknown;
  DiagramDriveAuthError: new (code: string) => Error;
}

interface GoogleVersionModule {
  createDiagramDriveHost(broker: unknown): DiagramDriveHost;
}

interface OneDriveTransportModule {
  createOneDriveDiagramTransport(options: {
    getAccessToken: () => Promise<string>;
    disconnect: () => Promise<void>;
    signal: AbortSignal;
    mode: 'app-folder' | 'my-drive';
  }): DiagramOneDriveTransport;
}

interface GithubAuthModule {
  createDiagramGithubBroker(options: {
    origin: string;
    brokerUrl?: string;
    allowCustom?: boolean;
    open: () => { navigate(url: string): Promise<void> };
  }): unknown;
}

interface GithubVersionModule {
  createDiagramGithubHost(broker: unknown): DiagramGithubHost;
}

export function explicitGoogleDriveBroker(configuration: Pick<vscode.WorkspaceConfiguration, 'inspect'>): string | undefined {
  const inspected = configuration.inspect<string>('googleDriveBrokerUrl');
  const value = inspected?.workspaceFolderValue ?? inspected?.workspaceValue ?? inspected?.globalValue;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function createVsCodeDiagramDriveHost(): DiagramDriveHost {
  const auth = require('./webview/diagram-drive-auth.js') as GoogleAuthModule;
  const versions = require('./webview/diagram-drive-versions.mjs') as GoogleVersionModule;
  const brokerUrl = explicitGoogleDriveBroker(vscode.workspace.getConfiguration('ledgerBoard'));
  if (!brokerUrl) {
    return versions.createDiagramDriveHost(null);
  }
  const broker = auth.createDiagramDriveBroker({
    origin: 'vscode',
    brokerUrl,
    allowCustom: true,
    open: () => ({
      async navigate(url) {
        if (!await vscode.env.openExternal(vscode.Uri.parse(url))) {
          throw new auth.DiagramDriveAuthError('reconnect');
        }
      },
    }),
  });
  return versions.createDiagramDriveHost(broker);
}

export function createVsCodeDiagramOneDriveConnect(): ConnectDiagramOneDrive {
  return async ({ signal, mode = 'app-folder' }) => {
    const scope = mode === 'my-drive' ? 'Files.ReadWrite' : 'Files.ReadWrite.AppFolder';
    const scopes = [`https://graph.microsoft.com/${scope}`, 'VSCODE_TENANT:common'];
    const clientId = vscode.workspace.getConfiguration('ledgerBoard').get<string>('oneDriveClientId')?.trim();
    if (clientId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientId)) {
        throw Object.assign(new Error(), { code: 'configuration-error' });
      }

      scopes.push(`VSCODE_CLIENT_ID:${clientId}`);
    }
    const session = await vscode.authentication.getSession('microsoft', scopes, { createIfNone: true });
    if (!session) {throw Object.assign(new Error(), { code: 'consent-denied' });}
    const transport = require('./webview/diagram-onedrive-transport.js') as OneDriveTransportModule;
    return transport.createOneDriveDiagramTransport({
      mode, signal,
      getAccessToken: async () => {
        signal.throwIfAborted();
        const current = await vscode.authentication.getSession('microsoft', scopes, { silent: true });
        if (!current) {throw Object.assign(new Error(), { code: 'reconnect-required' });}
        return current.accessToken;
      },
      disconnect: async () => {},
    });
  };
}

export function createVsCodeDiagramGithubHost(): DiagramGithubHost {
  const auth = require('./webview/diagram-github-auth.js') as GithubAuthModule;
  const versions = require('./webview/diagram-github.mjs') as GithubVersionModule;
  const brokerUrl = vscode.workspace.getConfiguration('ledgerBoard').get<string>('githubBrokerUrl');
  const broker = auth.createDiagramGithubBroker({
    origin: 'vscode',
    brokerUrl,
    allowCustom: Boolean(brokerUrl),
    open: () => ({
      async navigate(url) {
        if (!await vscode.env.openExternal(vscode.Uri.parse(url))) {
          throw Object.assign(new Error(), { code: 'reconnect' });
        }
      },
    }),
  });
  return versions.createDiagramGithubHost(broker);
}
