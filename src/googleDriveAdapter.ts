import type { BundleValidationResult, HistoryEvent } from './model';
import {
  storageContract,
  type BoardBundle,
  type BundleExport,
  type BundleRevision,
  type BundleSaveRequest,
  type BundleSnapshot,
  type ReviewedBundleSave,
  type StorageAdapterContract,
  type StorageAdapterDescriptor,
  type StorageBundleFile,
  type StorageTarget,
} from './storageAdapter';

export interface GoogleDrivePublicConfig {
  brokerUrl?: string;
  create?: boolean;
}

export interface GoogleDriveBrokerSessionRequest {
  scope: 'https://www.googleapis.com/auth/drive.appdata';
  redirectOrigin: string;
}

export interface GoogleDriveBrokerSession {
  authorizationUrl: string;
  sessionId: string;
  state: string;
}

export interface GoogleDriveBrokerToken {
  accessToken: string;
  expiresIn: number;
}

export interface GoogleDriveOAuthCompletion {
  type: 'ledgerboard-google-drive-oauth';
  sessionId: string;
  state: string;
  error: string | null;
}

export interface GoogleDriveAuth {
  configure(config: GoogleDrivePublicConfig): void;
  connect(config: GoogleDrivePublicConfig): Promise<boolean>;
  accessToken(options?: { interactive?: boolean }): Promise<string>;
  revoke(): Promise<void>;
  disconnect(): Promise<void>;
  readonly configured: boolean;
}

export interface GoogleDriveItem {
  id: string;
  name: StorageBundleFile;
  version: string;
  headRevisionId?: string;
  modifiedTime?: string;
}

export interface GoogleDriveTransport {
  read(): Promise<BundleSnapshot>;
  readFile(fileName: StorageBundleFile, item?: GoogleDriveItem): Promise<string>;
  list(): Promise<Map<StorageBundleFile, GoogleDriveItem>>;
  createFile(fileName: StorageBundleFile, source: string): Promise<GoogleDriveItem>;
  replaceFile(
    fileName: StorageBundleFile,
    source: string,
    revision: BundleRevision,
  ): Promise<BundleRevision>;
  reset?(): void;
}

export interface GoogleDriveModel {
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
  computerTimeZone(): string;
  createDefaultConfig(timeZone?: string): unknown;
  serializeConfig(markdown: string, config: unknown): string;
}

export interface GoogleDriveAdapterOptions {
  auth: GoogleDriveAuth;
  graph: GoogleDriveTransport;
  model: GoogleDriveModel;
  initialBundle?: BoardBundle;
  archiveBundle?: (bundle: BundleSnapshot) => Uint8Array;
  operationPrefix?: string;
  storage?: typeof storageContract;
}

export interface GoogleDriveAdapter extends StorageAdapterContract {
  readonly descriptor: StorageAdapterDescriptor;
  connect(config: GoogleDrivePublicConfig): Promise<boolean>;
  create(): Promise<{ created: string[]; preserved: string[] }>;
  discover(): Promise<StorageTarget[]>;
  open(target?: StorageTarget): Promise<BundleSnapshot>;
  read(): Promise<BundleSnapshot>;
  validate(bundle: BoardBundle): BundleValidationResult;
  stageSave(request: BundleSaveRequest): Promise<ReviewedBundleSave>;
  saveReviewed(
    operationId: string,
    retry?: boolean,
  ): Promise<BundleSnapshot & { events: HistoryEvent[] }>;
  discardStagedSave(): void;
  reload(): Promise<BundleSnapshot>;
  disconnect(): Promise<void>;
  export(): Promise<BundleExport>;
}

interface GoogleDriveBrowserModule {
  readonly ADAPTER_ID: string;
  readonly DEFAULT_BROKER_ORIGIN: string;
  readonly DRIVE_SCOPE: string;
  readonly FILE_NAMES: readonly StorageBundleFile[];
  assertBrokerConfig(config: GoogleDrivePublicConfig): { brokerUrl: string };
  captureOAuthCallback(windowObject?: Window): boolean;
  createInitialBundle(model: GoogleDriveModel): BoardBundle;
  createAdapter(options: Omit<GoogleDriveAdapterOptions, 'storage'> & {
    storage: typeof storageContract;
  }): GoogleDriveAdapter;
  createDriveTransport(options: {
    auth: GoogleDriveAuth;
    fetchImpl?: typeof fetch;
    storage: typeof storageContract;
    driveRoot?: string;
    uploadRoot?: string;
    sleep?: (milliseconds: number) => Promise<void>;
    retryAttempts?: number;
    retryDelayMs?: number;
  }): GoogleDriveTransport;
  createBrokerAuth(options?: {
    fetchImpl?: typeof fetch;
    windowObject?: Window;
    storage?: typeof storageContract;
    now?: () => number;
  }): GoogleDriveAuth;
}

const browserModule = require('./webview/google-drive-storage.js') as GoogleDriveBrowserModule;

export const GOOGLE_DRIVE_ADAPTER_ID = browserModule.ADAPTER_ID;
export const GOOGLE_DRIVE_REQUIRED_SCOPE = browserModule.DRIVE_SCOPE;
export const GOOGLE_DRIVE_BUNDLE_FILES = browserModule.FILE_NAMES;

export function assertGoogleDriveBrokerConfig(
  config: GoogleDrivePublicConfig,
): { brokerUrl: string } {
  return browserModule.assertBrokerConfig(config);
}

export function createGoogleDriveAdapter(options: GoogleDriveAdapterOptions): GoogleDriveAdapter {
  return browserModule.createAdapter({
    ...options,
    storage: options.storage ?? storageContract,
  });
}

export function createGoogleDriveInitialBundle(model: GoogleDriveModel): BoardBundle {
  return browserModule.createInitialBundle(model);
}

export function createGoogleDriveTransport(
  options: Parameters<GoogleDriveBrowserModule['createDriveTransport']>[0],
): GoogleDriveTransport {
  return browserModule.createDriveTransport(options);
}

export function createGoogleDriveBrokerAuth(
  options: Parameters<GoogleDriveBrowserModule['createBrokerAuth']>[0] = {},
): GoogleDriveAuth {
  return browserModule.createBrokerAuth({
    ...options,
    storage: options.storage ?? storageContract,
  });
}
