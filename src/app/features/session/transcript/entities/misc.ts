/**
 * The smaller timeline entities, each too slight for a file of its own:
 *
 * - **Terminal**: an agent-owned terminal, display only (the browser executes
 *   nothing). ANSI-coloured output under the command, with the working
 *   directory and, once it exits, an exit badge. Until then it spins and
 *   ticks its client-observed elapsed (`ui/live-clock.ts`), and when this
 *   client stops expecting an end it shows the dashed marker instead
 *   (`docs/decisions/unreported-ends.md`).
 * - **Notice**: a slim banner by severity. Notices are live-only and are not
 *   replayed.
 * - **Compaction**: a "Context compacted" divider, expandable to the summary
 *   the agent kept; shows its status and error while not completed.
 * - **Subagent card**: in the parent's timeline, the child session the parent
 *   announced: its title and description, a state badge from the association's
 *   report ("activity unknown" until one is confirmed), and a link into the
 *   child's own session view.
 * - **Unknown**: anything else, with its raw JSON.
 */
import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type {
  CompactionEntity,
  Notice,
  SubagentEntity,
  TerminalEntity,
} from '../../../../core/acp/model/types';
import {
  elapsedSeconds,
  formatDuration,
  observedDuration,
  stopReasonLabel,
} from '../../../../ui/format';
import { liveNow } from '../../../../ui/live-clock';
import { AnsiOutput } from '../../../../ui/ansi-output';
import { Markdown } from '../../../../ui/markdown';
import { textRuns } from '../../../../ui/text-runs';
import { Icon } from '../../../../ui/icon';
import { CodeBlock } from '../../../../ui/code-block';

/** Output past 20,000 characters is cut to its tail until "Show all". */
@Component({
  selector: 'app-terminal-entity',
  imports: [AnsiOutput, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="term-card">
      <div class="term-head">
        <app-icon name="terminal" [size]="12" />
        <span class="mono ellipsis grow" [title]="entity().cwd ?? ''">{{
          entity().command || 'terminal'
        }}</span>
        @if (entity().cwd) {
          <span class="chip path">{{ shortCwd() }}</span>
        }
        @if (!entity().exited) {
          @if (unconfirmed()) {
            <span
              class="st-unconfirmed"
              role="img"
              aria-label="no end reported"
              title="The agent never reported this terminal ending"
            ></span>
          } @else {
            <span class="spinner" role="img" aria-label="in progress"></span>
            @if (elapsed() !== '') {
              <span class="term-time">{{ elapsed() }}</span>
            }
          }
        }
        @if (entity().exited) {
          <span class="badge" [class.ok]="exitOk()" [class.danger]="!exitOk()">
            exit {{ entity().exitCode ?? entity().exitSignal ?? '?' }}
          </span>
          @if (duration() !== '') {
            <span class="term-time">{{ duration() }}</span>
          }
        }
        <button
          type="button"
          class="icon-btn"
          (click)="expanded.set(!expanded())"
          [attr.aria-expanded]="expanded()"
        >
          <app-icon [name]="expanded() ? 'chevronDown' : 'chevronRight'" [size]="12" />
        </button>
      </div>
      @if (expanded()) {
        <div class="term-body">
          <app-ansi-output [text]="visibleOutput()" />
          @if (truncated()) {
            <button type="button" class="code-expand" (click)="showAll.set(true)">Show all</button>
          }
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .term-card {
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      max-width: 88ch;
      margin: 2px 0;
      background: transparent;
      overflow: hidden;
    }
    .term-head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 3px 8px;
      background: transparent;
      border-bottom: 1px solid var(--border);
      color: var(--text-muted);
    }
    .term-body {
      padding: 8px 10px;
      max-height: 480px;
      overflow-y: auto;
    }
    .term-time {
      color: var(--text-faint);
      font-size: 11px;
      flex: none;
      font-family: var(--font-mono);
    }
    /* A dashed, still circle: not running, just never reported ended. */
    .st-unconfirmed {
      width: 12px;
      height: 12px;
      box-sizing: border-box;
      border: 2px dashed var(--border-strong);
      border-radius: 50%;
      flex: none;
    }
  `,
})
export class TerminalEntityView {
  readonly entity = input.required<TerminalEntity>();
  readonly expanded = signal(true);
  readonly showAll = signal(false);

  readonly truncated = computed(() => !this.showAll() && this.entity().output.length > 20_000);
  readonly visibleOutput = computed(() =>
    this.truncated() ? this.entity().output.slice(-20_000) : this.entity().output,
  );

  exitOk(): boolean {
    return this.entity().exitCode === 0;
  }

  /** This client has stopped expecting the terminal to end. */
  readonly unconfirmed = computed(() => (this.entity().unconfirmedAt ?? null) !== null);

  /** Elapsed since first observed here, ticking while it runs. */
  readonly elapsed = computed(() =>
    formatDuration(elapsedSeconds(this.entity().firstSeen, liveNow())),
  );

  /** The terminal's duration once it exited, both ends observed live. */
  readonly duration = computed(() =>
    formatDuration(observedDuration(this.entity().firstSeen, this.entity().endedAt)),
  );

  shortCwd(): string {
    const cwd = this.entity().cwd ?? '';
    const parts = cwd.split(/[\\/]/).filter(Boolean);
    return parts.slice(-2).join('/');
  }
}

@Component({
  selector: 'app-notice-entity',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="notice" [class]="notice().severity" role="status">
      <app-icon [name]="icon()" [size]="13" />
      <span class="notice-title">{{ notice().title }}</span>
      @if (notice().description) {
        <span class="notice-desc ellipsis grow">{{ notice().description }}</span>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      max-width: 88ch;
    }
    .notice {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 2px 10px;
      border-left: 2px solid var(--border);
      margin: var(--pad-sm) 0;
      font-size: 12px;
    }
    .notice.info {
      border-left-color: var(--border-strong);
    }
    .notice.warning {
      border-left-color: var(--warn);
      color: var(--warn);
    }
    .notice.error {
      border-left-color: var(--danger);
      color: var(--danger);
    }
    .notice-title {
      font-weight: 650;
    }
    .notice-desc {
      color: var(--text-muted);
    }
  `,
})
export class NoticeEntityView {
  readonly notice = input.required<Notice>();

  icon(): string {
    switch (this.notice().severity) {
      case 'warning':
        return 'warning';
      case 'error':
        return 'error';
      default:
        return 'info';
    }
  }
}

@Component({
  selector: 'app-compaction-entity',
  imports: [Icon, Markdown],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="compaction">
      <button type="button" class="comp-head" (click)="expanded.set(!expanded())">
        <app-icon name="layers" [size]="12" />
        <span>Context compacted</span>
        @if (entity().status !== 'completed') {
          <span class="badge muted">{{ entity().status }}</span>
        }
        @if (entity().error) {
          <span class="badge danger">error</span>
        }
        <app-icon [name]="expanded() ? 'chevronDown' : 'chevronRight'" [size]="12" />
      </button>
      @if (expanded()) {
        <div class="comp-body">
          @if (entity().error) {
            <div class="muted">{{ entity().error }}</div>
          }
          @for (run of summaryRuns(); track $index) {
            @if (run.kind === 'text') {
              <app-markdown [text]="run.text" />
            }
          }
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .compaction {
      max-width: 88ch;
    }
    .comp-head {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding: 3px 12px;
      margin: var(--pad-sm) 0;
      border-radius: 999px;
      background: transparent;
      color: var(--text-muted);
      font-size: 12px;
    }
    .comp-head:hover {
      background: var(--bg-hover);
    }
    .comp-body {
      padding: var(--pad-md) var(--pad-lg);
      border-left: 2px solid var(--border);
      margin: 0 12px;
    }
  `,
})
export class CompactionEntityView {
  readonly entity = input.required<CompactionEntity>();
  readonly expanded = signal(false);

  /** Adjacent text blocks joined into runs, as for messages. */
  readonly summaryRuns = computed(() => textRuns(this.entity().summary));
}

@Component({
  selector: 'app-raw',
  imports: [CodeBlock],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (text()) {
      <app-code-block [code]="text()" lang="json" />
    }
  `,
})
class RawFallback {
  readonly value = input.required<unknown>();
  readonly text = computed(() => {
    try {
      return JSON.stringify(this.value(), null, 2) ?? '';
    } catch {
      return String(this.value());
    }
  });
}

/** The fallback for an entity kind or update this UI does not recognise: its raw JSON. */
@Component({
  selector: 'app-unknown-entity',
  imports: [RawFallback],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="unknown">
      <div class="chip">{{ label() }}</div>
      <app-raw [value]="raw()"></app-raw>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .unknown {
      display: flex;
      flex-direction: column;
      gap: 4px;
      align-items: flex-start;
      max-width: 88ch;
      padding: var(--pad-sm) 0;
    }
  `,
})
export class UnknownEntityView {
  readonly raw = input.required<unknown>();
  readonly label = input('unrecognized update');
}

@Component({
  selector: 'app-subagent-entity',
  imports: [Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="subagent">
      <div class="head">
        <app-icon name="bot" [size]="13" />
        <span class="kind">Subagent</span>
        <span class="name ellipsis grow">{{ entity().title || entity().id }}</span>
        <span class="badge" [class]="stateClass()">{{ stateLabel() }}</span>
      </div>
      @if (entity().description) {
        <div class="desc">{{ entity().description }}</div>
      }
      @if (link(); as target) {
        <a class="open-link" [routerLink]="target">Open subagent session</a>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      max-width: 88ch;
    }
    .subagent {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 4px 12px;
      margin: var(--pad-xs) 0;
      border: 1px solid var(--border);
      border-left: 2px solid var(--accent-border, var(--border-strong));
      border-radius: var(--radius-md);
      background: var(--bg-inset);
    }
    .head {
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--text-muted);
      font-size: 12px;
      min-width: 0;
    }
    .kind {
      font-weight: 650;
      color: var(--text);
    }
    .name {
      color: var(--text);
    }
    .badge {
      flex: none;
      font-size: 11px;
      border-radius: 999px;
      padding: 1px 8px;
      background: var(--bg-sunk, var(--bg));
      color: var(--text-muted);
    }
    .badge.run {
      background: var(--bg-inset);
      color: var(--text-muted);
    }
    .badge.action {
      background: var(--amber-soft);
      color: var(--amber);
    }
    .badge.idle {
      background: var(--bg-inset);
      color: var(--text-muted);
    }
    .desc {
      font-size: 12px;
      color: var(--text-muted);
      padding-left: 21px;
    }
    .open-link {
      font-size: 11.5px;
      color: var(--text);
      text-decoration: underline;
      text-underline-offset: 2px;
      padding-left: 21px;
    }
  `,
})
export class SubagentEntityView {
  readonly entity = input.required<SubagentEntity>();
  readonly connectionId = input('');
  /** The cwd of the session whose transcript this card sits in. */
  readonly parentCwd = input('');

  /**
   * The child session's own link — its full address, the `cwd` it runs in
   * included. An announcement without a `cwd` means the child inherits its
   * parent's (ACP says so), so the card falls back to the parent's — the
   * session whose transcript it sits in. Null when not even that is known,
   * when there is nothing sound to link to.
   */
  protected readonly link = computed(() => {
    const conn = this.connectionId();
    const cwd = this.entity().cwd ?? this.parentCwd();
    return conn && cwd ? ['/c', conn, 'd', cwd, 's', this.entity().id] : null;
  });

  protected readonly stateClass = computed(() => {
    const state = this.entity().state?.state;
    if (state === 'running') return 'run';
    if (state === 'requires_action') return 'action';
    return 'idle';
  });

  protected readonly stateLabel = computed(() => {
    const snapshot = this.entity().state;
    if (!snapshot) return 'activity unknown';
    switch (snapshot.state) {
      case 'running':
        return 'running';
      case 'requires_action':
        return 'needs input';
      case 'unknown':
        return 'activity unknown';
      default:
        return snapshot.stopReason ? stopReasonLabel(snapshot.stopReason).toLowerCase() : 'idle';
    }
  });
}
