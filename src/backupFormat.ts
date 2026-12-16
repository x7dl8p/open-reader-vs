/**
 * The export file: what another computer needs to rebuild a library. A novel is
 * identified by its source and link, and chapters by their path, never by a file
 * location or position, since both differ between machines.
 */
import { REPOSITORY_PATTERN, type SourceItem } from './sources/types';

export interface BackupNovel {
  sourceId: string;
  path: string;
  name: string;
  /** Chapter paths. */
  read?: string[];
  last?: string;
  bookmarks?: string[];
}

export interface Backup {
  openReaderBackup: 1;
  repositories?: string[];
  sources?: SourceItem[];
  novels?: BackupNovel[];
  settings?: { main?: Record<string, unknown>; side?: Record<string, unknown> };
}

/** Parse an export file. It comes from outside, so every field is checked. */
export function parseBackup(text: string): Backup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  if (!isRecord(data) || data.openReaderBackup !== 1) {
    throw new Error('This is not an Open Reader export.');
  }
  const settings = isRecord(data.settings) ? data.settings : undefined;
  return {
    openReaderBackup: 1,
    repositories: list(data.repositories).filter((url): url is string => typeof url === 'string' && REPOSITORY_PATTERN.test(url)),
    sources: list(data.sources).filter(isSource),
    novels: list(data.novels).filter(isNovel),
    settings: settings && {
      main: isRecord(settings.main) ? settings.main : undefined,
      side: isRecord(settings.side) ? settings.side : undefined,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function isStrings(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every((item) => typeof item === 'string'));
}

function isSource(value: unknown): value is SourceItem {
  return (
    isRecord(value) &&
    // The id names a folder on disk, so nothing that could climb out of it.
    typeof value.id === 'string' && /^(?!\.+$)[\w.-]+$/.test(value.id) &&
    typeof value.url === 'string' && /^https?:\/\//.test(value.url) &&
    ['name', 'site', 'lang', 'version', 'iconUrl'].every((key) => typeof value[key] === 'string')
  );
}

function isNovel(value: unknown): value is BackupNovel {
  return (
    isRecord(value) &&
    ['sourceId', 'path', 'name'].every((key) => typeof value[key] === 'string') &&
    (value.last === undefined || typeof value.last === 'string') &&
    isStrings(value.read) &&
    isStrings(value.bookmarks)
  );
}
