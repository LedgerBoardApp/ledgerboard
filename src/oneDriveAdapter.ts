import type { BundleValidationResult, HistoryEvent, KanbanConfig } from './model';
import {
  storageContract,
  type BoardBundle,
  type BundleExport,
  type BundleRevision,
  type BundleSaveRequest,
  type BundleSnapshot,
  type ReviewedBundleSave,
  type ReviewedSaveRecovery,
  type StorageAdapterContract,
  type StorageAdapterDescriptor,
  type StorageBundleFile,
  type StorageTarget,
} from './storageAdapter';

export interface OneDrivePublicConfig {
  clientId: string;
  tenant?: 'common' | 'organizations' | 'consumers' | string;
  authority?: string;
  create?: boolean;
}

export interface OneDriveAuth {
  configure(config: OneDrivePublicConfig): void;
  connect(config: OneDrivePublicConfig): Promise<boolean>;
  accessToken(options?: { interactive?: boolean }): Promise<string>;
  disconnect(): Promise<void>;
  readonly configured: boolean;
}

export interface OneDriveDriveItem {
  id: string;
  name: StorageBundleFile;
  eTag: string;
  '@microsoft.graph.downloadUrl'?: string;
}

export interface OneDriveGraph {
  read(): Promise<BundleSnapshot>;
  readFile(fileName: StorageBundleFile, item?: OneDriveDriveItem): Promise<string>;
  list(): Promise<Map<StorageBundleFile, OneDriveDriveItem>>;
  createFile(fileName: StorageBundleFile, source: string): Promise<unknown>;
  replaceFile(
    fileName: StorageBundleFile,
    source: string,
    revision: BundleRevision,
  ): Promise<BundleRevision>;
  reset?(): void;
}

export interface OneDriveModel {
  validateBundleSources(
    boardSource: string,
    configSource: string,
    historySource: string,
  ): BundleValidationResult;
  planBundleSave(request: Record<string, unknown>): {
    bundle: BoardBundle;
    events: HistoryEvent[];
    changedFiles: StorageBundleFile[];
  };
  createDefaultConfig(): KanbanConfig;
  serializeConfig(markdown: string, config: KanbanConfig): string;
}

export interface OneDriveAdapterOptions {
  auth: OneDriveAuth;
  graph: OneDriveGraph;
  initialBundle?: BoardBundle;
  archiveBundle?: (bundle: BundleSnapshot) => Uint8Array;
  operationPrefix?: string;
  storage?: typeof storageContract;
  model: OneDriveModel;
}

export interface OneDriveAdapter extends StorageAdapterContract {
  readonly descriptor: StorageAdapterDescriptor;
  connect(config: OneDrivePublicConfig): Promise<boolean>;
  create(): Promise<{ created: string[]; preserved: string[] }>;
  discover(): Promise<StorageTarget[]>;
  open(target?: StorageTarget): Promise<BundleSnapshot>;
  read(): Promise<BundleSnapshot>;
  validate(bundle: BoardBundle): BundleValidationResult;
  save(request: BundleSaveRequest): Promise<BundleSnapshot & { events: HistoryEvent[] }>;
  stageSave(request: BundleSaveRequest): Promise<ReviewedBundleSave>;
  saveReviewed(operationId: string, retry?: boolean): Promise<BundleSnapshot & { events: HistoryEvent[] }>;
  discardStagedSave(): void;
  reload(): Promise<BundleSnapshot>;
  disconnect(): Promise<void>;
  export(): Promise<BundleExport>;
  readonly stagedRecovery?: ReviewedSaveRecovery;
}

interface OneDriveBrowserModule {
  readonly ADAPTER_ID: string;
  readonly REQUIRED_SCOPE: string;
  readonly FILE_NAMES: readonly StorageBundleFile[];
  assertPublicConfig(config: OneDrivePublicConfig): OneDrivePublicConfig;
  createAdapter(options: Omit<OneDriveAdapterOptions, 'storage'> & {
    storage: typeof storageContract;
  }): OneDriveAdapter;
  createGraphTransport(options: {
    auth: OneDriveAuth;
    fetchImpl?: typeof fetch;
    storage: typeof storageContract;
    graphRoot?: string;
    sleep?: (milliseconds: number) => Promise<void>;
    retryAttempts?: number;
    retryDelayMs?: number;
    uploadFragmentBytes?: number;
  }): OneDriveGraph;
  createPublicClientAuth(options?: {
    windowObject?: Window;
    fetchImpl?: typeof fetch;
    storage?: typeof storageContract;
    now?: () => number;
  }): OneDriveAuth;
}

const browserModule = require('./webview/onedrive-storage.js') as OneDriveBrowserModule;

export const ONEDRIVE_ADAPTER_ID = browserModule.ADAPTER_ID;
export const ONEDRIVE_REQUIRED_SCOPE = browserModule.REQUIRED_SCOPE;
export const ONEDRIVE_BUNDLE_FILES = browserModule.FILE_NAMES;

export function assertOneDrivePublicConfig(config: OneDrivePublicConfig): OneDrivePublicConfig {
  return browserModule.assertPublicConfig(config);
}

export function createOneDriveAdapter(options: OneDriveAdapterOptions): OneDriveAdapter {
  return browserModule.createAdapter({
    ...options,
    storage: options.storage ?? storageContract,
  });
}

export function createOneDriveGraphTransport(
  options: Parameters<OneDriveBrowserModule['createGraphTransport']>[0],
): OneDriveGraph {
  return browserModule.createGraphTransport(options);
}

export function createOneDrivePublicClientAuth(
  options: Parameters<OneDriveBrowserModule['createPublicClientAuth']>[0] = {},
): OneDriveAuth {
  return browserModule.createPublicClientAuth({
    ...options,
    storage: options.storage ?? storageContract,
  });
}
