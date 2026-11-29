import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  input,
  untracked,
} from '@angular/core';
import DOMPurify from 'dompurify';
import { marked, Renderer } from 'marked';
import type { Token, Tokens } from 'marked';
import { HighlightService } from './highlight';

/**
 * Renders agent-written Markdown. This is the only place that interprets agent
 * text as markup, so everything that must hold for untrusted content
 * is enforced here (see the README in this directory for the rules).
 *
 * Pipeline per top-level block: `marked.lexer` (GFM) splits the text, a
 * `BlockRenderer` produces HTML (with code-block chrome), DOMPurify sanitises
 * it, and the blocks are joined into the host's `innerHTML`. `postProcess`
 * then turns task-list checkboxes into CSS state, image placeholders into
 * buttons, and collapses long code blocks.
 *
 * Streaming: `text` is the whole message so far, and the lexer re-runs over
 * all of it on every change. Completed blocks are not re-rendered or
 * re-sanitised, because rendered HTML is memoised per component instance under
 * the highlight version plus a hash of the block's source. The trailing,
 * still-growing block misses the cache each time; an unclosed fence or list
 * simply lexes as its provisional form. The host's `innerHTML` is replaced
 * wholesale on every change, so DOM state added after render (an expanded code
 * block, a loaded image) does not survive new text.
 *
 * Why this pipeline: `docs/decisions/markdown-pipeline.md`.
 */
@Component({
  selector: 'app-markdown',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
  host: {
    class: 'md',
    '(click)': 'onClick($event)',
  },
})
export class Markdown {
  private readonly highlight = inject(HighlightService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly text = input.required<string>();

  private readonly blockCache = new Map<string, string>();

  constructor() {
    registerPurifyHooks();
    effect(() => {
      const text = this.text();
      const version = this.highlight.version();
      const html = untracked(() => this.render(text, version));
      const el = this.host.nativeElement;
      el.innerHTML = html;
      this.postProcess(el);
    });
  }

  private render(text: string, version: number): string {
    if (!text) return '';
    let tokens;
    try {
      tokens = marked.lexer(text);
    } catch {
      return escapeHtml(text).replace(/\n/g, '<br>');
    }
    const out: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type === 'space') continue;
      const key = `${version}:${hash(token.raw)}`;
      let html = this.blockCache.get(key);
      if (html === undefined) {
        html = this.renderToken(token);
        this.remember(key, html);
      }
      out.push(html);
    }
    return out.join('');
  }

  private remember(key: string, html: string): void {
    if (this.blockCache.size > 600) this.blockCache.clear();
    this.blockCache.set(key, html);
  }

  private renderToken(token: Token): string {
    const renderer = new BlockRenderer(this.highlight);
    let html: string;
    try {
      html = marked.parser([token], { renderer, gfm: true });
    } catch {
      return `<p>${escapeHtml(token.raw)}</p>`;
    }
    return sanitizeBlock(html);
  }

  private postProcess(el: HTMLElement): void {
    // Task-list checkboxes become CSS state, so no live <input> is left in the DOM.
    for (const input of [...el.querySelectorAll('input[type="checkbox"]')]) {
      const li = input.closest('li');
      if (li) {
        li.classList.add('task-list-item');
        li.setAttribute('data-checked', String((input as HTMLInputElement).checked));
      }
      input.remove();
    }
    // Remote images were neutralised at sanitise time (src moved to data-src).
    for (const img of [...el.querySelectorAll('img')]) {
      const src = img.getAttribute('src') ?? '';
      if (src.startsWith('data:') || src.startsWith('blob:')) continue;
      const remote = img.getAttribute('data-src') ?? img.getAttribute('src') ?? '';
      const placeholder = el.ownerDocument.createElement('button');
      placeholder.type = 'button';
      placeholder.className = 'img-load chip';
      placeholder.setAttribute('data-src', remote);
      placeholder.textContent = `Load image — ${remote}`;
      img.replaceWith(placeholder);
    }
    for (const pre of [...el.querySelectorAll('.code-block pre')]) {
      const lines = (pre.textContent ?? '').split('\n').length;
      if (lines > 300 && !pre.parentElement?.querySelector('.code-expand')) {
        pre.classList.add('collapsed');
        const btn = el.ownerDocument.createElement('button');
        btn.type = 'button';
        btn.className = 'code-expand';
        btn.textContent = 'Show all';
        pre.parentElement!.appendChild(btn);
      }
    }
  }

  /**
   * One delegated handler for everything interactive in the rendered HTML:
   * link confirmation, image load, code copy and code expand. Links are the
   * only case that must run before the browser acts, hence `preventDefault`.
   */
  protected onClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;

    const link = target.closest('a');
    if (link) {
      // http(s) links are left to the browser (new tab, noopener); every
      // other scheme, including relative hrefs, asks first.
      const href = link.getAttribute('href') ?? '';
      const scheme = href.split(':')[0]?.toLowerCase() ?? '';
      if (scheme !== 'http' && scheme !== 'https' && href !== '' && href !== '#') {
        event.preventDefault();
        if (confirm(`Open this link?\n\n${href}`)) {
          window.open(href, '_blank', 'noopener,noreferrer');
        }
      }
      return;
    }

    const load = target.closest('.img-load');
    if (load) {
      const src = (load as HTMLElement).getAttribute('data-src') ?? '';
      const img = this.host.nativeElement.ownerDocument.createElement('img');
      img.setAttribute('src', src);
      img.setAttribute('alt', 'image');
      img.setAttribute('loading', 'lazy');
      load.replaceWith(img);
      return;
    }

    const copy = target.closest('.code-copy');
    if (copy) {
      const code = copy.closest('.code-block')?.querySelector('pre code')?.textContent ?? '';
      void navigator.clipboard?.writeText(code);
      const label = copy.querySelector('.code-copy-label');
      if (label) {
        label.textContent = 'copied';
        setTimeout(() => (label.textContent = 'copy'), 1200);
      }
      return;
    }

    const expand = target.closest('.code-expand');
    if (expand) {
      expand.previousElementSibling?.classList.remove('collapsed');
      expand.remove();
      return;
    }
  }
}

/** marked renderer that wraps code in the `.code-block` chrome (label, copy button). */
class BlockRenderer extends Renderer {
  constructor(private readonly highlight: HighlightService) {
    super();
  }

  override code(token: Tokens.Code): string {
    const lang = this.highlight.resolveLang(token.lang);
    const highlighted = this.highlight.syncHighlight(token.text, lang);
    const body =
      highlighted ??
      `<pre><code class="language-${escapeAttr(lang)}">${escapeHtml(token.text)}</code></pre>`;
    return `<div class="code-block" data-lang="${escapeAttr(lang)}"><div class="code-head"><span class="grow ellipsis">${escapeHtml(lang)}</span><button type="button" class="code-copy" aria-label="Copy code"><span class="code-copy-label">copy</span></button></div>${body}</div>`;
  }

  override link(token: Tokens.Link): string {
    // target, rel and title are added by the sanitiser hook, not here.
    return `<a href="${escapeAttr(token.href)}">${this.parser.parseInline(token.tokens)}</a>`;
  }
}

/**
 * Nothing in the agent's HTML may make the browser fetch a resource: that is
 * what click-to-load for images promises, and the CSP's `img-src https:`
 * would allow it. So `style` is cut down to the few properties that cannot
 * take a URL (see `safeStyle`) and tags that load media on their own are
 * dropped. Shiki's token colours are inline styles inside the block being
 * sanitised, which is why `style` survives at all.
 */
const PURIFY_CONFIG = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: [
    'style',
    'form',
    'iframe',
    'object',
    'embed',
    'base',
    'video',
    'audio',
    'source',
    'track',
    'picture',
  ],
  FORBID_ATTR: ['srcset', 'formaction', 'autofocus', 'poster', 'background'],
};

const SAFE_STYLE_PROPERTIES = new Set([
  'color',
  'background-color',
  'font-style',
  'font-weight',
  'text-decoration',
]);

/** Colours, keywords and numbers only: no quotes, escapes, `url()` or comments. */
const SAFE_STYLE_VALUE = /^[#a-z0-9(),.%\s-]+$/i;

/** The declarations of an inline style that are safe to keep: colour and text style, nothing positional or URL-taking. */
function safeStyle(style: string): string {
  const kept: string[] = [];
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).trim();
    if (
      SAFE_STYLE_PROPERTIES.has(property) &&
      SAFE_STYLE_VALUE.test(value) &&
      !/url|image-set|expression/i.test(value)
    ) {
      kept.push(`${property}:${value}`);
    }
  }
  return kept.join(';');
}

let hooksRegistered = false;
function registerPurifyHooks(): void {
  if (hooksRegistered) return;
  hooksRegistered = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      const el = node as unknown as HTMLAnchorElement;
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
      const href = el.getAttribute('href') ?? '';
      if (href) el.setAttribute('title', href);
    }
    if (node.hasAttribute('style')) {
      const style = safeStyle(node.getAttribute('style') ?? '');
      if (style) node.setAttribute('style', style);
      else node.removeAttribute('style');
    }
    // Only <img> may carry a src, and it is gated below; an <input
    // type=image> would load its src on its own.
    if (node.tagName !== 'IMG') node.removeAttribute('src');
    // The src is moved to data-src *before insertion*: an <img src> in
    // innerHTML starts its fetch even if removed right after. postProcess
    // builds the click-to-load placeholder from data-src.
    if (node.tagName === 'IMG') {
      const el = node as unknown as HTMLImageElement;
      const src = el.getAttribute('src') ?? '';
      if (src && !src.startsWith('data:') && !src.startsWith('blob:')) {
        el.setAttribute('data-src', src);
        el.setAttribute('src', '');
        el.setAttribute('alt', el.getAttribute('alt') ?? 'image');
      }
    }
  });
}

function sanitizeBlock(html: string): string {
  registerPurifyHooks();
  return DOMPurify.sanitize(html, PURIFY_CONFIG);
}

/** Escapes text for use in HTML text and quoted attribute values. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Same escaping as `escapeHtml`, named for attribute call sites. */
function escapeAttr(text: string): string {
  return escapeHtml(text);
}

function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36) + ':' + text.length.toString(36);
}
