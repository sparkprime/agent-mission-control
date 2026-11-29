import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { HighlightService } from './highlight';
import { escapeHtml } from './markdown';
import { Icon } from './icon';

/**
 * A code block for text that is not Markdown, such as raw JSON input and
 * output. Same chrome as the blocks `app-markdown` renders, plus a wrap
 * toggle. `code` is always escaped or highlighted by Shiki, never parsed.
 */
@Component({
  selector: 'app-code-block',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    <div class="code-block">
      <div class="code-head">
        <span class="grow ellipsis">{{ lang() }}</span>
        <button
          type="button"
          class="icon-btn"
          [attr.title]="wrapped() ? 'No wrap' : 'Wrap'"
          (click)="wrapped.set(!wrapped())"
        >
          <app-icon
            name="arrowRight"
            [size]="12"
            [style.transform]="wrapped() ? 'rotate(90deg)' : 'none'"
          />
        </button>
        <button type="button" class="code-copy" (click)="copy()">
          {{ copied() ? 'copied' : 'copy' }}
        </button>
      </div>
      <pre [class.wrap]="wrapped()" [class.collapsed]="collapsed()" [innerHTML]="body()"></pre>
      @if (collapsed()) {
        <button type="button" class="code-expand" (click)="collapsed.set(false)">Show all</button>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    pre.wrap {
      white-space: pre-wrap;
      word-break: break-word;
    }
  `,
})
export class CodeBlock {
  private readonly highlight = inject(HighlightService);

  readonly code = input.required<string>();
  readonly lang = input('text');

  readonly wrapped = signal(false);
  readonly copied = signal(false);
  readonly collapsed = signal(true);

  readonly body = computed(() => {
    // Reading version makes a late language load re-render.
    this.highlight.version();
    const lang = this.highlight.resolveLang(this.lang());
    const html = this.highlight.syncHighlight(this.code(), lang);
    return html ?? `<code>${escapeHtml(this.code())}</code>`;
  });

  constructor() {
    effect(() => {
      this.collapsed.set(this.code().split('\n').length > 300);
      // body() is lazy; this requests the language even if nothing has rendered it yet.
      this.highlight.syncHighlight(this.code(), this.highlight.resolveLang(this.lang()));
    });
  }

  copy(): void {
    void navigator.clipboard?.writeText(this.code());
    this.copied.set(true);
    setTimeout(() => this.copied.set(false), 1200);
  }
}
