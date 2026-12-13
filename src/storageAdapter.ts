import type { BundleValidationResult, HistoryEvent } from './model';

export const STORAGE_ADAPTER_CONTRACT_VERSION = 1;

export const STORAGE_BUNDLE_FILES = ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md'] as const;
export type StorageBundleFile = typeof STORAGE_BUNDLE_FILES[number];

export interface BoardBundle {
  boardSource: string;
  configSource: string;
  historySource: string;
}

export interface BundleRevision {
  aggregate?: string;
  files?: Partial<Record<StorageBundleFile, string>>;
}

export interface BundleSnapshot extends BoardBundle {
  revision?: BundleRevision;
}

export interface StorageAdapterCapabilities {
  directoryPersistence: boolean;
  externalChangeDetection: boolean;
  revisions: boolean;
  offlineQueueing: boolean;
  deletion: boolean;
  multiFileTransactions: boolean;
  conditionalWrite: boolean;
}

export interface StorageAdapterDescriptor {
  adapterId: string;
  capabilities: StorageAdapterCapabilities;
}

export interface StorageTarget {
  id: string;
  name: string;
}

export interface BundleSaveRecovery {
  adapterId: string;
  base: BundleSnapshot;
  next: BoardBundle;
  persistedFiles: StorageBundleFile[];
  failedFile: StorageBundleFile;
  eventTimestamp: string;
  expected: BundleSnapshot;
  observed?: BundleSnapshot | null;
  ambiguous: boolean;
  observationUnavailable?: boolean;
  canRetry: boolean;
}

export interface BundleSaveRequest {
  base: BundleSnapshot;
  nextBoardSource: string;
  nextConfigSource: string;
  saveBoard: boolean;
  saveConfig: boolean;
  duplicateSources?: Record<string, string>;
  recovery?: BundleSaveRecovery;
}

export interface ReviewedBundleSave {
  operationId: string;
  base: BundleSnapshot;
  current: BundleSnapshot;
  next: BoardBundle;
  events: HistoryEvent[];
  changedFiles: StorageBundleFile[];
  eventTimestamp: string;
}

export interface ReviewedSaveRecovery {
  adapterId: string;
  operationId: string;
  eventTimestamp: string;
  base: BundleSnapshot;
  reviewed: BundleSnapshot;
  next: BundleSnapshot;
  events: HistoryEvent[];
  persistedFiles: StorageBundleFile[];
  failedFile: StorageBundleFile;
  expected: BundleSnapshot;
  observed?: BundleSnapshot | null;
  ambiguous: boolean;
  observationUnavailable?: boolean;
  canRetry: boolean;
}

export interface BundleSaveResult extends BundleSnapshot {
  events: HistoryEvent[];
}

export interface BundleExport {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface StorageAdapterContract {
  readonly descriptor: StorageAdapterDescriptor;
  create(): Promise<{ created: string[]; preserved: string[] }>;
  discover(): Promise<StorageTarget[]>;
  open(target?: StorageTarget): Promise<BundleSnapshot>;
  read(): Promise<BundleSnapshot>;
  validate(bundle: BoardBundle): BundleValidationResult;
  save(request: BundleSaveRequest): Promise<BundleSaveResult>;
  stageSave(
    request: BundleSaveRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ReviewedBundleSave>;
  saveReviewed(
    operationId: string,
    retry?: boolean,
    options?: { signal?: AbortSignal },
  ): Promise<BundleSaveResult>;
  discardStagedSave(): void;
  reload(): Promise<BundleSnapshot>;
  disconnect(): Promise<void>;
  export(): Promise<BundleExport>;
}

interface StorageContractRuntime {
  AmbiguousSaveError: new (options: BundleSaveRecovery) => Error;
  PartialSaveError: new (options: BundleSaveRecovery) => Error;
  BundleStorageError: new (
    message: string,
    code: string,
    options?: { canRetry?: boolean; recovery?: BundleSaveRecovery | null },
  ) => Error;
  DisconnectedStorageError: new (
    adapterId: string,
    operation: string,
  ) => Error;
  MissingBundleFileError: new (fileName: StorageBundleFile) => Error;
  SaveConflictError: new (
    current: BundleSnapshot,
    expected: BundleSnapshot,
    base: BundleSnapshot,
    next: BoardBundle,
    recovery?: ReviewedSaveRecovery | null,
    labels?: { currentLabel?: string; expectedLabel?: string },
  ) => Error;
  UnsupportedStorageOperationError: new (
    adapterId: string,
    operation: string,
  ) => Error;
  persistBundleChanges(options: {
    adapterId: string;
    base: BoardBundle;
    next: BoardBundle;
    changedFiles: StorageBundleFile[];
    eventTimestamp: string;
    recovery?: BundleSaveRecovery;
    read(): Promise<BundleSnapshot>;
    writeFile(fileName: StorageBundleFile, source: string): Promise<void>;
  }): Promise<StorageBundleFile[]>;
  assertSaveBase(
    current: BoardBundle,
    base: BundleSnapshot,
    recovery?: BundleSaveRecovery,
  ): void;
  commitReviewedBundle(options: {
    adapterId: string;
    capabilities: StorageAdapterCapabilities;
    operationId: string;
    eventTimestamp: string;
    base: BundleSnapshot;
    reviewed?: BundleSnapshot;
    next: BoardBundle;
    events: HistoryEvent[];
    changedFiles: StorageBundleFile[];
    validate(bundle: BoardBundle): unknown;
    read(): Promise<BundleSnapshot>;
    writeFile(fileName: StorageBundleFile, source: string, revision?: BundleRevision): Promise<BundleRevision | void>;
    recovery?: ReviewedSaveRecovery;
    signal?: AbortSignal;
  }): Promise<{ snapshot: BundleSnapshot; persistedFiles: StorageBundleFile[] }>;
  serializeError(error: unknown): {
    message: string;
    code: string;
    canRetry: boolean;
    recovery: BundleSaveRecovery | ReviewedSaveRecovery | null;
    changedFiles?: StorageBundleFile[];
    current?: BundleSnapshot;
    expected?: BundleSnapshot;
    currentLabel?: string;
    expectedLabel?: string;
    documentDiskDivergence?: boolean;
    base?: BundleSnapshot;
    next?: BoardBundle;
    fileName?: StorageBundleFile;
  };
  createDescriptor(
    adapterId: string,
    capabilities: StorageAdapterCapabilities,
  ): StorageAdapterDescriptor;
}

export const storageContract = require('../src/webview/storage-contract.js') as StorageContractRuntime;
