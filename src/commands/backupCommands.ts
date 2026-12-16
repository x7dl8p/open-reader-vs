import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { parseBackup, type Backup, type BackupNovel } from '../backupFormat';
import type { ProgressStore } from '../epub/progress';
import type { ReadStore } from '../epub/readStore';
import { DEFAULT_READER_PREFS, loadReaderPrefs, updateReaderPrefs, type ReaderPrefs } from '../epub/readerPrefs';
import type { NovelStore } from '../sources/novelStore';
import { errorMessage, type SourceManager } from '../sources/sourceManager';
import type { SourceItem } from '../sources/types';

export interface BackupDeps {
  sources: SourceManager;
  novels: NovelStore;
  progress: ProgressStore;
  readStore: ReadStore;
  /** Redraw the library after an import. */
  changed(): void;
}

type Part = 'repositories' | 'sources' | 'novels' | 'progress' | 'bookmarks' | 'settings';

const PART_LABELS: Record<Part, string> = {
  repositories: 'Source repositories',
  sources: 'Installed sources',
  novels: 'Novels',
  progress: 'Reading progress',
  bookmarks: 'Bookmarks',
  settings: 'Reader settings',
};
const FILE_FILTER = { 'Open Reader export': ['json'] };

export function registerBackupCommands(context: vscode.ExtensionContext, deps: BackupDeps): void {
  const run = (name: string, task: () => Promise<void>) => async () => {
    try {
      await task();
    } catch (err) {
      void vscode.window.showErrorMessage(`${name} failed: ${errorMessage(err)}`);
    }
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('openReader.exportLibrary', run('Export', () => exportLibrary(deps))),
    vscode.commands.registerCommand('openReader.importLibrary', run('Import', () => importLibrary(deps)))
  );
}

/** A checklist with everything ticked. Undefined when cancelled or nothing is left. */
async function choose<T>(title: string, options: Array<{ label: string; description?: string; value: T }>): Promise<T[] | undefined> {
  const picked = await vscode.window.showQuickPick(
    options.map((option) => ({ ...option, picked: true })),
    { title, canPickMany: true, ignoreFocusOut: true }
  );
  return picked && picked.length > 0 ? picked.map((item) => item.value) : undefined;
}

async function exportLibrary(deps: BackupDeps): Promise<void> {
  const parts = await choose<Part>(
    'Export: what should the file contain?',
    (Object.keys(PART_LABELS) as Part[]).map((value) => ({ label: PART_LABELS[value], value }))
  );
  if (!parts) {
    return;
  }
  const has = (part: Part) => parts.includes(part);
  const backup: Backup = { openReaderBackup: 1 };

  // Progress and bookmarks belong to novels, so any of the three asks which novels.
  if (has('novels') || has('progress') || has('bookmarks')) {
    const lastRead = deps.progress.getLastRead()?.filePath;
    const library = (await deps.novels.listLibrary()).sort((a, b) => Number(b.filePath === lastRead) - Number(a.filePath === lastRead));
    if (library.length > 0) {
      const chosen = await choose(
        'Export: which novels?',
        library.map((entry) => ({ label: entry.novel.name, description: entry.novel.sourceName, value: entry }))
      );
      if (!chosen) {
        return;
      }
      backup.novels = chosen.map(({ filePath, novel }): BackupNovel => {
        const state = deps.readStore.get(filePath);
        const paths = (indexes: Set<number>) => [...indexes].flatMap((i) => novel.chapters[i]?.path ?? []);
        const last = deps.progress.last(filePath);
        return {
          sourceId: novel.sourceId,
          path: novel.path,
          name: novel.name,
          ...(has('progress') && { read: paths(state.read), last: last === undefined ? undefined : novel.chapters[last]?.path }),
          ...(has('bookmarks') && { bookmarks: paths(state.bookmarks) }),
        };
      });
    }
  }

  if (has('repositories')) {
    backup.repositories = deps.sources.repositories();
  }
  // A novel is useless without its source, so those come along even if unticked.
  const needed = new Set(backup.novels?.map((novel) => novel.sourceId));
  backup.sources = deps.sources.installed().filter((source) => has('sources') || needed.has(source.id));
  if (has('settings')) {
    backup.settings = { main: { ...loadReaderPrefs('main') }, side: { ...loadReaderPrefs('side') } };
  }

  const target = await vscode.window.showSaveDialog({
    title: 'Export Library',
    defaultUri: vscode.Uri.file(path.join(os.homedir(), 'open-reader-export.json')),
    filters: FILE_FILTER,
  });
  if (!target) {
    return;
  }
  await vscode.workspace.fs.writeFile(target, Buffer.from(JSON.stringify(backup, null, 2)));
  void vscode.window.showInformationMessage(
    `Exported ${backup.novels?.length ?? 0} novels and ${backup.sources.length} sources. Books stored as files are not included.`
  );
}

async function importLibrary(deps: BackupDeps): Promise<void> {
  const [file] = (await vscode.window.showOpenDialog({ title: 'Import Library', filters: FILE_FILTER, canSelectMany: false })) ?? [];
  if (!file) {
    return;
  }
  const backup = parseBackup(Buffer.from(await vscode.workspace.fs.readFile(file)).toString('utf8'));

  const novels = backup.novels ?? [];
  const counts: Array<[Part, number]> = [
    ['repositories', backup.repositories?.length ?? 0],
    ['sources', backup.sources?.length ?? 0],
    ['novels', novels.length],
    ['progress', novels.filter((n) => n.read?.length || n.last).length],
    ['bookmarks', novels.filter((n) => n.bookmarks?.length).length],
    ['settings', backup.settings ? 1 : 0],
  ];
  const present = counts.filter(([, count]) => count > 0);
  if (present.length === 0) {
    throw new Error('The file has nothing to import.');
  }
  const parts = await choose<Part>(
    'Import: what should be added?',
    present.map(([value, count]) => ({ label: PART_LABELS[value], description: value === 'settings' ? '' : String(count), value }))
  );
  if (!parts) {
    return;
  }
  const has = (part: Part) => parts.includes(part);
  const wanted = has('novels') || has('progress') || has('bookmarks') ? novels : [];
  const needed = new Set(wanted.map((novel) => novel.sourceId));
  const sources = (backup.sources ?? []).filter(
    (source) => (has('sources') || needed.has(source.id)) && !deps.sources.isInstalled(source.id)
  );
  const repositories = has('repositories') ? (backup.repositories ?? []) : [];

  if (sources.length + repositories.length > 0) {
    const detail = [
      ...repositories.map((url) => `Repository: ${url}`),
      ...sources.map((source) => `Source: ${source.name} (${source.url})`),
    ].join('\n');
    const ok = await vscode.window.showWarningMessage(
      'Sources are third-party code that runs inside your editor. Continue only if you trust this file.',
      { modal: true, detail },
      'Import'
    );
    if (!ok) {
      return;
    }
  }

  const failures: string[] = [];
  const attempt = async (name: string, task: () => Promise<void>) => {
    try {
      await task();
    } catch (err) {
      failures.push(`${name}: ${errorMessage(err)}`);
    }
  };

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Importing library' },
    async (status) => {
      if (repositories.length > 0) {
        await deps.sources.addRepositories(repositories);
      }
      for (const source of sources) {
        status.report({ message: source.name });
        await attempt(source.name, () => installSource(deps.sources, source));
      }
      for (const novel of wanted) {
        status.report({ message: novel.name });
        await attempt(novel.name, () => restoreNovel(deps, novel, has));
      }
      if (has('settings')) {
        for (const surface of ['main', 'side'] as const) {
          await updateReaderPrefs(surface, knownPrefs(backup.settings?.[surface]));
        }
      }
    }
  );
  deps.changed();

  if (failures.length > 0) {
    void vscode.window.showWarningMessage(`Import finished, but ${failures.length} failed. ${failures.join(' | ')}`);
  } else {
    void vscode.window.showInformationMessage('Import finished.');
  }
}

/** Prefer the repository's current copy; fall back to the address in the file. */
async function installSource(sources: SourceManager, source: SourceItem): Promise<void> {
  const listed = (await sources.listAvailable().catch(() => [])).find((item) => item.id === source.id);
  await sources.install(listed ?? source);
}

/** Add one novel and merge its state. Only ever adds: nothing already here is removed. */
async function restoreNovel(deps: BackupDeps, saved: BackupNovel, has: (part: Part) => boolean): Promise<void> {
  const existing = await deps.novels.find(saved.sourceId, saved.path);
  // Progress or bookmarks alone never add a novel to the library.
  if (!existing && !has('novels')) {
    return;
  }
  const { filePath, novel } =
    existing?.novel.inLibrary || !has('novels')
      ? existing!
      : await deps.novels.fetchAndSave(saved.sourceId, saved.path, true);

  const position = new Map(novel.chapters.map((chapter, index) => [chapter.path, index]));
  const indexes = (paths: string[] = []) => paths.flatMap((path) => position.get(path) ?? []);
  if (has('progress')) {
    await deps.readStore.setRead(filePath, indexes(saved.read), true);
    const [last] = indexes(saved.last ? [saved.last] : []);
    if (last !== undefined && last > (deps.progress.last(filePath) ?? -1)) {
      await deps.progress.restore(filePath, last);
    }
  }
  if (has('bookmarks')) {
    await deps.readStore.setBookmarked(filePath, indexes(saved.bookmarks), true);
  }
}

/** Only settings this version knows, with the right type. */
function knownPrefs(stored: Record<string, unknown> = {}): Partial<ReaderPrefs> {
  return Object.fromEntries(
    Object.entries(DEFAULT_READER_PREFS)
      .filter(([key, fallback]) => typeof stored[key] === typeof fallback)
      .map(([key]) => [key, stored[key]])
  );
}
