import { Injectable, signal } from '@angular/core';
import { createHighlighterCore, type HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

/**
 * Shared Shiki highlighter, used by `app-markdown` and `app-code-block`.
 * It uses Shiki's JavaScript regex engine rather than the WebAssembly one
 * (`docs/decisions/markdown-pipeline.md`). Themes are GitHub light and dark.
 *
 * Highlighting is synchronous, but the highlighter and each language load
 * asynchronously on first use, and only languages listed in `LANG_IMPORTS`
 * can load. Until a language is ready, `syncHighlight` returns `null` and the
 * caller shows plain text. Every load completion bumps `version`; callers read
 * it inside a `computed` or `effect` so they re-render once the highlighting
 * is available.
 *
 * The service does not follow the app theme by itself: the root component
 * and the settings page call `setTheme`.
 */
@Injectable({ providedIn: 'root' })
export class HighlightService {
  private highlighter: HighlighterCore | null = null;
  private initPromise: Promise<HighlighterCore> | null = null;
  private readonly loadedLangs = new Set<string>();
  private readonly requestedLangs = new Set<string>();

  /** Bumped when the highlighter or a language finishes loading, and on a theme change. */
  readonly version = signal(0);
  readonly dark = signal(false);

  setTheme(dark: boolean): void {
    if (this.dark() !== dark) {
      this.dark.set(dark);
      this.version.update((v) => v + 1);
    }
  }

  private async ensure(): Promise<HighlighterCore> {
    if (this.highlighter) return this.highlighter;
    if (!this.initPromise) {
      this.initPromise = (async () => {
        this.highlighter = await createHighlighterCore({
          engine: createJavaScriptRegexEngine(),
          themes: [import('shiki/themes/github-light.mjs'), import('shiki/themes/github-dark.mjs')],
        });
        this.version.update((v) => v + 1);
        return this.highlighter;
      })();
    }
    return this.initPromise;
  }

  private static readonly LANG_IMPORTS: Record<string, () => Promise<unknown>> = {
    typescript: () => import('shiki/langs/typescript.mjs'),
    javascript: () => import('shiki/langs/javascript.mjs'),
    tsx: () => import('shiki/langs/tsx.mjs'),
    jsx: () => import('shiki/langs/jsx.mjs'),
    json: () => import('shiki/langs/json.mjs'),
    jsonc: () => import('shiki/langs/jsonc.mjs'),
    bash: () => import('shiki/langs/bash.mjs'),
    shell: () => import('shiki/langs/shellscript.mjs'),
    sh: () => import('shiki/langs/shellscript.mjs'),
    python: () => import('shiki/langs/python.mjs'),
    py: () => import('shiki/langs/python.mjs'),
    rust: () => import('shiki/langs/rust.mjs'),
    go: () => import('shiki/langs/go.mjs'),
    java: () => import('shiki/langs/java.mjs'),
    kotlin: () => import('shiki/langs/kotlin.mjs'),
    c: () => import('shiki/langs/c.mjs'),
    cpp: () => import('shiki/langs/cpp.mjs'),
    csharp: () => import('shiki/langs/csharp.mjs'),
    ruby: () => import('shiki/langs/ruby.mjs'),
    php: () => import('shiki/langs/php.mjs'),
    swift: () => import('shiki/langs/swift.mjs'),
    yaml: () => import('shiki/langs/yaml.mjs'),
    toml: () => import('shiki/langs/toml.mjs'),
    html: () => import('shiki/langs/html.mjs'),
    xml: () => import('shiki/langs/xml.mjs'),
    css: () => import('shiki/langs/css.mjs'),
    scss: () => import('shiki/langs/scss.mjs'),
    sql: () => import('shiki/langs/sql.mjs'),
    diff: () => import('shiki/langs/diff.mjs'),
    markdown: () => import('shiki/langs/markdown.mjs'),
    dockerfile: () => import('shiki/langs/dockerfile.mjs'),
    graphql: () => import('shiki/langs/graphql.mjs'),
    elixir: () => import('shiki/langs/elixir.mjs'),
    haskell: () => import('shiki/langs/haskell.mjs'),
    lua: () => import('shiki/langs/lua.mjs'),
    make: () => import('shiki/langs/make.mjs'),
    powershell: () => import('shiki/langs/powershell.mjs'),
  };

  /** Common fence tags mapped to the keys of `LANG_IMPORTS`. */
  private static readonly ALIASES: Record<string, string> = {
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    ts: 'typescript',
    zsh: 'bash',
    shellscript: 'shell',
    console: 'shell',
    py3: 'python',
    golang: 'go',
    'c++': 'cpp',
    rs: 'rust',
    rb: 'ruby',
    yml: 'yaml',
    md: 'markdown',
    htm: 'html',
    docker: 'dockerfile',
  };

  /** The first word of a fence info string, lower-cased and de-aliased; `text` when empty. */
  resolveLang(raw: string | null | undefined): string {
    const lang = (raw ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (!lang) return 'text';
    return HighlightService.ALIASES[lang] ?? lang;
  }

  /**
   * Highlighted HTML (a `<pre>` with inline colours), or `null` for plain
   * text, an unknown language, or anything not loaded yet. Asking for a known
   * language that is not loaded starts loading it, so this call is also the
   * request.
   */
  syncHighlight(code: string, lang: string): string | null {
    if (lang === 'text' || lang === 'plaintext') return null;
    if (!this.highlighter || !this.loadedLangs.has(lang)) {
      this.requestLang(lang);
      return null;
    }
    try {
      return this.highlighter.codeToHtml(code, {
        lang,
        theme: this.dark() ? 'github-dark' : 'github-light',
      });
    } catch {
      return null;
    }
  }

  private requestLang(lang: string): void {
    if (this.loadedLangs.has(lang) || this.requestedLangs.has(lang)) return;
    const loader = HighlightService.LANG_IMPORTS[lang];
    if (!loader) return; // unknown language: plain-text fallback
    this.requestedLangs.add(lang);
    void (async () => {
      const hl = await this.ensure();
      try {
        await hl.loadLanguage(loader() as Promise<never>);
        this.loadedLangs.add(lang);
        this.version.update((v) => v + 1);
      } finally {
        this.requestedLangs.delete(lang);
      }
    })();
  }
}
