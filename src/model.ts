export type ColumnId = string;
export type Priority = 'P1' | 'P2' | 'P3' | 'P4';
export type HistoryEventType = 'baseline' | 'created' | 'moved' | 'updated' | 'deleted';
type BoardFileName = 'BOARD.md' | 'KANBAN-CONFIG.md' | 'KANBAN-HISTORY.md';

export interface Card {
  checked: boolean;
  id: string;
  title: string;
  priority: Priority;
  area: string;
  columnId: ColumnId;
  detailValues: { description: string; assignee: string };
  rawDetailLines: string[];
}

export interface BoardColumn {
  id: ColumnId;
  label: string;
  headingIndex: number;
  sectionEnd: number;
  zoneStart: number;
  zoneEnd: number;
  cards: Card[];
}

export interface ColumnDefinition {
  id: ColumnId;
  name: string;
}

export interface BoardDocument {
  source: string;
  newline: string;
  lines: string[];
  columns: BoardColumn[];
}

export interface Label {
  id: string;
  name: string;
  color: string;
}

export interface Person {
  id: string;
  name: string;
  color: string;
}

export interface KanbanConfig {
  version: number;
  workspace: {
    name: string;
    boardTitle?: string;
    timezone?: string;
  };
  appearance: {
    accent: string;
    density: 'comfortable' | 'compact';
  };
  entities: Label[];
  people: Person[];
  columns: ColumnDefinition[];
}

export interface HistoryEvent {
  at: string;
  card: string;
  event: HistoryEventType;
  duplicatedFrom?: string;
  from?: ColumnId;
  to?: ColumnId;
  area: string;
  priority: Priority;
  title: string;
  changes?: string[];
  assignee?: string | null;
  previousAssignee?: string | null;
  actor?: string;
}

export interface BundleMigration {
  code: 'declare-version' | 'rename-customers-to-entities' | 'materialize-v1-defaults';
  description: string;
  fromVersion: number | null;
  toVersion: number;
}

export interface BoardDiagnostic {
  code: string;
  repairCode?: string;
  severity: 'error' | 'warning';
  message: string;
  line: number | null;
  card?: string;
  cards?: string[];
  field?: string;
  found?: number;
  migration?: string;
}

export interface BoardSourceAnalysis {
  source: string;
  board: BoardDocument | null;
  canonicalSource: string | null;
  newline: string;
  diagnostics: BoardDiagnostic[];
  errors: BoardDiagnostic[];
  warnings: BoardDiagnostic[];
  isCanonical: boolean;
  canNormalize: boolean;
}

export interface BoardRepairStep {
  fileName: 'BOARD.md' | 'KANBAN-CONFIG.md' | 'KANBAN-HISTORY.md';
  line: number | null;
  diagnosis: string;
  proposedFix: string;
  code: string;
}

export interface BoardRepairPlan {
  boardSource: string;
  configSource: string;
  historySource: string;
  repairs: BoardRepairStep[];
  remainingIssues: BoardRepairStep[];
  canApply: boolean;
}

export interface BundleValidationResult {
  board: BoardDocument;
  config: KanbanConfig;
  historyEvents: HistoryEvent[];
  cardCount: number;
  bundleVersion: number;
  declaredBundleVersion: number | null;
  requiresMigration: boolean;
  migrations: BundleMigration[];
  diagnostics: BoardDiagnostic[];
  warnings: BoardDiagnostic[];
}

export interface BundleSavePlan {
  bundle: {
    boardSource: string;
    configSource: string;
    historySource: string;
  };
  events: HistoryEvent[];
  changedFiles: Array<'BOARD.md' | 'KANBAN-CONFIG.md' | 'KANBAN-HISTORY.md'>;
}

export type MergeResolution = string | { choice: 'combine'; value: string } | { choice: 'keep-both'; renamedId: string };

export interface BundleMergeConflict {
  id: string;
  scope: 'ticket' | 'config' | 'history' | 'bundle';
  kind: 'field' | 'delete-edit' | 'id-collision' | 'bundle-invalid' | 'reference';
  field: string;
  ticketId?: string;
  title?: string;
  column?: string | null;
  base?: unknown;
  local?: unknown;
  external?: unknown;
  message?: string;
}

export interface BundleMergeChange {
  id: string;
  kind: string;
  ticketId?: string;
  title?: string;
  column?: string;
  field?: string;
  message: string;
}

export interface BundleMergePlan extends BundleSavePlan {
  conflicts: BundleMergeConflict[];
  changes: BundleMergeChange[];
  safeChanges: boolean;
  semantic: true;
  renames?: Record<string, string>;
}

interface BoardModelApi {
  BUNDLE_FORMAT_VERSION: number;
  COLUMNS: Array<{ id: ColumnId; label: string }>;
  MIN_COLUMNS: number;
  MAX_COLUMNS: number;
  MAX_COLUMN_NAME_LENGTH: number;
  MAX_TITLE_LENGTH: number;
  MAX_DESCRIPTION_LENGTH: number;
  SUPPORTED_BUNDLE_VERSIONS: readonly number[];
  analyzeBoardSource(markdown: string): BoardSourceAnalysis;
  boardTrouble(failure: unknown, sources?: { boardSource?: string; configSource?: string; historySource?: string }): {
    title: string; copy: string; file: BoardFileName; line: number | null; text: string | null; help: boolean; technical: string; canNormalize: boolean; canRepair: boolean; ticket?: string;
  };
  bundleFile(value: unknown): BoardFileName | null;
  normalizeBoardSource(markdown: string): { source: string; diagnostics: BoardDiagnostic[]; changed: boolean };
  normalizeText(value: string, field?: 'title' | 'description' | 'name'): string;
  ticketTextIssue(error: unknown): { ticketId: string; field: 'title' | 'description' | 'assignee' | 'priority' | 'area' | 'column' } | null;
  planBundleRepair(boardSource: string, configSource: string, historySource: string): BoardRepairPlan;
  repairStepCodes(): string[];
  repairStepAction(code: string, ticket?: string): { copy?: string; action?: string };
  appendHistory(markdown: string, events: HistoryEvent[]): string;
  createCard(document: BoardDocument, values?: Partial<Card> & { historyEvents?: HistoryEvent[] }): Card;
  createBaselineEvents(document: BoardDocument, at: string): HistoryEvent[];
  computerTimeZone(): string;
  createDefaultConfig(timeZone?: string): KanbanConfig;
  createDraftBundle(options?: { timeZone?: string }): { boardSource: string; configSource: string; historySource: string };
  diffBoardEvents(
    before: BoardDocument,
    after: BoardDocument,
    at: string,
    duplicateSources?: Record<string, string>,
    sourceCards?: Map<string, { card: Card; columnId: ColumnId }>,
    reorderedCardIds?: string[],
  ): HistoryEvent[];
  describeBundleChanges(base: { boardSource: string; configSource: string; historySource: string },
    external: { boardSource: string; configSource: string; historySource: string }): BundleMergeChange[];
  duplicateCard(document: BoardDocument, cardId: string, historyEvents?: HistoryEvent[]): Card;
  findCard(document: BoardDocument, cardId: string): { column: BoardColumn; card: Card; cardIndex: number } | null;
  moveCard(document: BoardDocument, cardId: string, targetColumnId: ColumnId, targetIndex?: number): Card;
  mergeBoardBundles(request: {
    base: { boardSource: string; configSource: string; historySource: string };
    local: { boardSource: string; configSource: string; historySource: string };
    external: { boardSource: string; configSource: string; historySource: string };
    resolutions?: Record<string, MergeResolution>;
    pending?: Record<string, BundleMergeConflict>;
  }): { bundle: { boardSource: string; configSource: string; historySource: string };
    conflicts: BundleMergeConflict[]; changes: BundleMergeChange[] };
  parseBoard(markdown: string): BoardDocument;
  parseConfig(markdown: string): KanbanConfig;
  parseHistory(markdown: string): {
    source: string;
    newline: string;
    events: HistoryEvent[];
    warnings: BoardDiagnostic[];
  };
  resolveAnalyticsTimeZone(timeZone?: string): string;
  planBundleSave(request: {
    current: { boardSource: string; configSource: string; historySource: string };
    base: {
      boardSource: string;
      configSource: string;
      historySource: string;
      revision?: { aggregate?: string; files?: Partial<Record<
        'BOARD.md' | 'KANBAN-CONFIG.md' | 'KANBAN-HISTORY.md',
        string
      >> };
    };
    nextBoardSource: string;
    nextConfigSource: string;
    saveBoard: boolean;
    saveConfig: boolean;
    duplicateSources?: Record<string, string>;
    reorderedCardIds?: string[];
    recovery?: {
      adapterId: string;
      base: {
        boardSource: string;
        configSource: string;
        historySource: string;
        revision?: { aggregate?: string; files?: Partial<Record<
          'BOARD.md' | 'KANBAN-CONFIG.md' | 'KANBAN-HISTORY.md',
          string
        >> };
      };
      next: { boardSource: string; configSource: string; historySource: string };
      persistedFiles: Array<'BOARD.md' | 'KANBAN-CONFIG.md' | 'KANBAN-HISTORY.md'>;
      failedFile: 'BOARD.md' | 'KANBAN-CONFIG.md' | 'KANBAN-HISTORY.md';
      eventTimestamp: string;
      expected: {
        boardSource: string;
        configSource: string;
        historySource: string;
        revision?: { aggregate?: string; files?: Partial<Record<
          'BOARD.md' | 'KANBAN-CONFIG.md' | 'KANBAN-HISTORY.md',
          string
        >> };
      };
      observed?: {
        boardSource: string;
        configSource: string;
        historySource: string;
        revision?: { aggregate?: string; files?: Partial<Record<
          'BOARD.md' | 'KANBAN-CONFIG.md' | 'KANBAN-HISTORY.md',
          string
        >> };
      } | null;
      ambiguous: boolean;
      observationUnavailable?: boolean;
      canRetry: boolean;
    };
    at: string;
  }): BundleSavePlan;
  planBundleMergeSave(options: {
    request: {
      base: { boardSource: string; configSource: string; historySource: string };
      nextBoardSource: string;
      nextConfigSource: string;
      saveBoard: boolean;
      saveConfig: boolean;
      duplicateSources?: Record<string, string>;
      reorderedCardIds?: string[];
      resolutions?: Record<string, MergeResolution>;
      questions?: Record<string, BundleMergeConflict>;
    };
    current: { boardSource: string; configSource: string; historySource: string };
    at: string;
  }): BundleMergePlan;
  planBundleMigration(
    boardSource: string,
    configSource: string,
    historySource: string,
  ): {
    boardSource: string;
    configSource: string;
    historySource: string;
    sourceVersion: number | null;
    targetVersion: number;
    migrations: BundleMigration[];
    changed: boolean;
    warnings: BoardDiagnostic[];
  };
  reconfigureColumns(document: BoardDocument, columns: ColumnDefinition[]): BoardDocument;
  serializeBoard(document: BoardDocument): string;
  serializeConfig(markdown: string, config: KanbanConfig): string;
  validateBundleSources(boardSource: string, configSource: string, historySource: string): BundleValidationResult;
  validateBoard(document: BoardDocument): true;
  validateConfig(config: KanbanConfig): true;
}

// Keep this path valid from both src/model.ts and the compiled out/model.js integration build.

export const boardModel = require('../src/webview/board-model.js') as BoardModelApi;
