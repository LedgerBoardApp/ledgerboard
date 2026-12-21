import { boardModel, type KanbanConfig } from './model';

export const BOARD_FILE = 'BOARD.md';
export const CONFIG_FILE = 'KANBAN-CONFIG.md';
export const HISTORY_FILE = 'KANBAN-HISTORY.md';
export const BUNDLE_FILES = [BOARD_FILE, CONFIG_FILE, HISTORY_FILE] as const;

const initialBundle = boardModel.createDraftBundle();
export const BOARD_TEMPLATE = initialBundle.boardSource;
export const HISTORY_TEMPLATE = initialBundle.historySource;

export function createConfigTemplate(workspaceName: string, timezone: string): string {
  const config: KanbanConfig = boardModel.createDefaultConfig();
  config.workspace.name = workspaceName;
  config.workspace.boardTitle = 'LedgerBoard';
  config.workspace.timezone = timezone;
  return boardModel.serializeConfig('', config).replace(
    'Managed by the local Kanban page.',
    'Authoritative people directory, label palette, and appearance settings for LedgerBoard.',
  );
}

export function localIsoTimestamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absoluteOffset = Math.abs(offsetMinutes);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    + `${sign}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`;
}
