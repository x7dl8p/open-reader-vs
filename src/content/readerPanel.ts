import * as vscode from 'vscode';
import type { Library } from '../epub/library';
import type { ProgressStore } from '../epub/progress';
import type { ScrollStore } from '../epub/scrollStore';
import { loadReaderPrefs, type ReaderPrefs } from '../epub/readerPrefs';
import { prefsToCssVars } from './readerTheme';
import { renderChapterHtml, renderErrorHtml, renderLoadingHtml } from './readerTemplate';

type WebviewMessage = { type: 'prev' | 'next' } | { type: 'scroll'; ratio: number };

/**
 * The editor-area reader. Chapters render in a webview panel so the main reading
 * surface honours the same openReader.* prefs as the Now Reading side panel, a
 * plain text document could only follow the editor's own font settings, not the
 * margins, colours, alignment or column layout.
 */
export class ReaderPanel {
  static readonly viewType = 'openReaderReader';

  private panel?: vscode.WebviewPanel;
  private current?: { filePath: string; index: number };
  private prefs: ReaderPrefs = loadReaderPrefs('main');
  private showingChapter = false;
  /** Bumped per render, so a slow chapter never replaces one asked for later. */
  private renderSeq = 0;

  constructor(
    private library: Library,
    private progress: ProgressStore,
    private scroll: ScrollStore,
    private imagesRoot: vscode.Uri,
    private iconPath: vscode.Uri,
    /** A chapter was shown: moves the reading marker and marks the chapter read. */
    private onDidRead: (filePath: string, index: number) => void
  ) {}

  get isOpen(): boolean {
    return this.panel !== undefined;
  }

  async show(filePath: string, index: number): Promise<void> {
    // The panel comes first: reading a book's details can itself take seconds.
    const panel = this.ensurePanel();
    panel.reveal(panel.viewColumn, false);
    this.showBusy();

    const meta = await this.library.getMeta(filePath);
    const clampedIndex = Math.max(0, Math.min(index, meta.totalChapters - 1));
    this.current = { filePath, index: clampedIndex };
    await this.render();
  }

  applyPrefs(prefs: ReaderPrefs): void {
    this.prefs = prefs;
    void this.panel?.webview.postMessage({ type: 'prefs', vars: prefsToCssVars(prefs) });
  }

  async step(delta: number): Promise<void> {
    if (!this.current) {
      return;
    }
    await this.show(this.current.filePath, this.current.index + delta);
  }

  async backToToc(): Promise<void> {
    if (!this.current) {
      return;
    }
    await vscode.commands.executeCommand('openReader.openToc', this.current.filePath);
  }

  private ensurePanel(): vscode.WebviewPanel {
    if (this.panel) {
      return this.panel;
    }

    const panel = vscode.window.createWebviewPanel(ReaderPanel.viewType, 'Reader', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [this.imagesRoot],
    });
    panel.iconPath = this.iconPath;
    panel.webview.html = renderLoadingHtml();
    this.showingChapter = false;
    panel.webview.onDidReceiveMessage((msg: WebviewMessage) => this.handleMessage(msg));
    panel.onDidDispose(() => {
      this.panel = undefined;
      this.current = undefined;
    });

    this.panel = panel;
    return panel;
  }

  private async handleMessage(msg: WebviewMessage): Promise<void> {
    if (msg.type === 'prev') {
      await this.step(-1);
    }
    if (msg.type === 'next') {
      await this.step(1);
    }
    if (msg.type === 'scroll' && this.current) {
      this.scroll.set(this.current.filePath, this.current.index, msg.ratio);
    }
  }

  /** Spinner over the chapter on screen, or a spinner page when there is none. */
  private showBusy(): void {
    if (!this.panel) {
      return;
    }
    if (this.showingChapter) {
      void this.panel.webview.postMessage({ type: 'busy' });
    } else {
      this.panel.webview.html = renderLoadingHtml();
    }
  }

  private async render(): Promise<void> {
    if (!this.panel || !this.current) {
      return;
    }
    const { filePath, index } = this.current;
    const seq = ++this.renderSeq;
    let meta;
    let chapter;
    try {
      [meta, chapter] = await Promise.all([this.library.getMeta(filePath), this.library.getChapter(filePath, index)]);
    } catch (err) {
      if (seq === this.renderSeq && this.panel) {
        this.showingChapter = false;
        this.panel.webview.html = renderErrorHtml(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    if (seq !== this.renderSeq || !this.panel) {
      return;
    }

    this.showingChapter = true;
    this.panel.title = chapter.title || meta.title;
    this.panel.webview.html = renderChapterHtml(
      this.panel.webview,
      meta,
      chapter,
      index,
      this.prefs,
      this.scroll.get(filePath, index)
    );

    await this.progress.set(filePath, index);
    this.onDidRead(filePath, index);
  }
}
