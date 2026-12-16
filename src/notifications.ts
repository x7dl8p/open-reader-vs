import * as vscode from 'vscode';
import { errorMessage, type SourceManager } from './sources/sourceManager';
import type { SourceItem } from './sources/types';

const SEEN_ANNOUNCEMENT = 'openReader.seenAnnouncement';
const IGNORED_VERSIONS = 'openReader.ignoredSourceVersions';
/** Change this id to announce something new; each id is shown once. */
const ANNOUNCEMENT = {
  id: 'sources',
  message: 'Open Reader now supports extension sources: add a repository to browse and read web novels.',
};
const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;
const ASKED_AT = 'openReader.feedbackAskedAt';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const SPONSOR_URL = 'https://github.com/sponsors/x7dl8p';
const CONTACT_URL = 'https://mohammad.is-a.dev/contact';

const settings = () => vscode.workspace.getConfiguration('openReader');

/** The one-time "what's new" notice, the source update check and the weekly check-in. */
export function startNotifications(context: vscode.ExtensionContext, sources: SourceManager): void {
  void announce(context);

  const asked = new Set<string>();
  const check = () => {
    void offerSourceUpdates(context, sources, asked);
    void askForFeedback(context);
  };
  check();
  const timer = setInterval(check, CHECK_EVERY_MS);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
}

async function announce(context: vscode.ExtensionContext): Promise<void> {
  const seen = context.globalState.get<string>(SEEN_ANNOUNCEMENT);
  if (seen === ANNOUNCEMENT.id || !settings().get<boolean>('notifications.whatsNew', true)) {
    return;
  }
  await context.globalState.update(SEEN_ANNOUNCEMENT, ANNOUNCEMENT.id);
  const choice = await vscode.window.showInformationMessage(ANNOUNCEMENT.message, 'Browse Sources', 'Never Show News');
  if (choice === 'Browse Sources') {
    await vscode.commands.executeCommand('openReader.browseSources');
  } else if (choice === 'Never Show News') {
    await settings().update('notifications.whatsNew', false, vscode.ConfigurationTarget.Global);
  }
}

/** Once a week, starting a week after the first run. */
async function askForFeedback(context: vscode.ExtensionContext): Promise<void> {
  if (!settings().get<boolean>('notifications.feedback', true)) {
    return;
  }
  const askedAt = context.globalState.get<number>(ASKED_AT);
  if (askedAt !== undefined && Date.now() - askedAt < WEEK_MS) {
    return;
  }
  await context.globalState.update(ASKED_AT, Date.now());
  if (askedAt === undefined) {
    return;
  }
  const choice = await vscode.window.showInformationMessage(
    'Are you enjoying Open Reader? Please let me know.',
    'Yes, Sponsor',
    'Not Really, Tell Me',
    'Never Ask Again'
  );
  if (choice === 'Never Ask Again') {
    await settings().update('notifications.feedback', false, vscode.ConfigurationTarget.Global);
  } else if (choice) {
    await vscode.env.openExternal(vscode.Uri.parse(choice === 'Yes, Sponsor' ? SPONSOR_URL : CONTACT_URL));
  }
}

/** Offers each outdated source once per session, unless it is muted or that version was ignored. */
async function offerSourceUpdates(
  context: vscode.ExtensionContext,
  sources: SourceManager,
  asked: Set<string>
): Promise<void> {
  if (!settings().get<boolean>('notifications.sourceUpdates', true) || sources.installed().length === 0) {
    return;
  }
  // Offline or an unreachable repository is not worth interrupting anyone over.
  const updates = await sources.updatesAvailable().catch(() => []);
  const muted = settings().get<string[]>('notifications.mutedSources', []);
  const ignored = context.globalState.get<Record<string, string>>(IGNORED_VERSIONS, {});
  for (const update of updates) {
    const key = `${update.id}@${update.version}`;
    if (!asked.has(key) && !muted.includes(update.id) && ignored[update.id] !== update.version) {
      asked.add(key);
      void offerUpdate(context, sources, update);
    }
  }
}

async function offerUpdate(context: vscode.ExtensionContext, sources: SourceManager, update: SourceItem): Promise<void> {
  const choice = await vscode.window.showInformationMessage(
    `An update for the ${update.name} extension is available (version ${update.version}).`,
    'Update',
    'Ignore',
    'Never for This Extension'
  );
  if (choice === 'Update') {
    try {
      await sources.install(update);
    } catch (err) {
      void vscode.window.showErrorMessage(`Could not update ${update.name}. ${errorMessage(err)}`);
    }
  } else if (choice === 'Ignore') {
    const ignored = context.globalState.get<Record<string, string>>(IGNORED_VERSIONS, {});
    await context.globalState.update(IGNORED_VERSIONS, { ...ignored, [update.id]: update.version });
  } else if (choice === 'Never for This Extension') {
    const muted = settings().get<string[]>('notifications.mutedSources', []);
    await settings().update('notifications.mutedSources', [...muted, update.id], vscode.ConfigurationTarget.Global);
  }
}
