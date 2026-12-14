import * as vscode from 'vscode';

export interface BuildInfo {
  readonly schema: number;
  readonly channel: 'release' | 'preview' | 'development';
  readonly version: string | null;
  readonly revision: string | null;
  readonly releaseUrl: string | null;
}

interface BuildInfoModule {
  createDevelopmentBuildInfo(input: { version?: string | null; revision?: string | null }): BuildInfo;
  createReleaseBuildInfo(input: { tag?: string; version: string; revision?: string | null }): BuildInfo;
  readBuildInfoDocument(html: string): BuildInfo | null;
  stampBuildInfoDocument(html: string, info: BuildInfo): string;
}

export const buildInfoContract = require('../src/webview/build-info.js') as BuildInfoModule;

/**
 * Describes the installed extension. A Marketplace or VSIX installation runs in
 * production mode and reports its own package version and release notes; a
 * development or test host reports the same version without claiming a release.
 */
export function extensionBuildInfo(version: string, mode: vscode.ExtensionMode): BuildInfo {
  return mode === vscode.ExtensionMode.Production
    ? buildInfoContract.createReleaseBuildInfo({ version })
    : buildInfoContract.createDevelopmentBuildInfo({ version });
}

export function stampExtensionBuildInfo(html: string, context: vscode.ExtensionContext): string {
  const version = String(context.extension.packageJSON.version);
  return buildInfoContract.stampBuildInfoDocument(html, extensionBuildInfo(version, context.extensionMode));
}
