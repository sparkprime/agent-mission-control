/**
 * A collapsible thought. Opens as this tab last left it (`tab-store.ts`),
 * which defaults to the `collapseThinking` preference. While streaming the
 * header shows a spinner and the latest non-empty line; once complete it reads
 * "Thought". The body is the thought as markdown, visually subdued. Only the
 * newest streaming entity spins (the model clears `streaming` on anything
 * newer), so a finished thought stops without waiting for the turn to end.
 */
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  OnInit,
  signal,
} from '@angular/core';
import type { MessageEntity } from '../../../../core/acp/model/types';
import { Markdown } from '../../../../ui/markdown';
import { PersistenceStore } from '../../../../core/persistence/local-storage';
import { TabStore } from '../../../../core/persistence/tab-store';

@Component({
  selector: 'app-thought-entity',
  imports: [Markdown],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="thought">
      <button
        type="button"
        class="thought-head"
        (click)="toggle()"
        [attr.aria-expanded]="expanded()"
      >
        @if (entity().streaming) {
          <span class="spinner"></span>
          <span class="head-text ellipsis">{{ latestLine() || 'Thinking…' }}</span>
        } @else {
          <span class="head-text">Thought</span>
        }
        <span class="chev">{{ expanded() ? '▾' : '▸' }}</span>
      </button>
      @if (expanded()) {
        <div class="thought-body">
          <app-markdown [text]="text()" />
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .thought {
      margin: var(--pad-xs) 0;
    }
    .thought-head {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      max-width: 100%;
      padding: 3px 8px 3px 6px;
      margin-left: -6px;
      border-radius: var(--radius-sm);
      color: var(--text-faint);
      font-size: 12.5px;
      font-style: italic;
    }
    .thought-head:hover {
      background: var(--bg-hover);
      color: var(--text-muted);
    }
    .head-text {
      text-align: left;
      min-width: 0;
    }
    .chev {
      flex: none;
      font-size: 10px;
      font-style: normal;
      transition: transform 0.15s var(--ease);
    }
    .thought-body {
      margin: 4px 0 6px 2px;
      padding: 2px 0 2px 14px;
      color: var(--text-muted);
      border-left: 2px solid var(--border);
    }
  `,
})
export class ThoughtEntityView implements OnInit {
  readonly entity = input.required<MessageEntity>();
  /** The session this thought belongs to: it keys this tab's memory of the expansion. */
  readonly sessionId = input.required<string>();
  private readonly persistence = inject(PersistenceStore);
  private readonly tab = inject(TabStore);

  /** Set in `ngOnInit`, when the inputs exist: the tab's last choice, or the preference. */
  readonly expanded = signal(true);

  ngOnInit(): void {
    this.expanded.set(this.tab.expanded(this.key(), !this.persistence.prefs().collapseThinking));
  }

  toggle(): void {
    const next = !this.expanded();
    this.expanded.set(next);
    this.tab.setExpanded(this.key(), next);
  }

  private key(): string {
    return `${this.sessionId()}\u0000message:thought:${this.entity().id}`;
  }

  readonly text = computed(() =>
    this.entity()
      .content.filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join(''),
  );

  readonly latestLine = computed(() => {
    const lines = this.text()
      .split('\n')
      .filter((l) => l.trim() !== '');
    return lines[lines.length - 1] ?? '';
  });
}
