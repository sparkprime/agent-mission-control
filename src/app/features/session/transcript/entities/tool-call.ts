/**
 * One compact row per tool call, expandable to its content. Every call
 * renders as this row — a run of consecutive calls is not grouped — and it
 * opens as this tab last left it (`tab-store.ts`), which defaults to the
 * `collapseToolCalls` preference. The toolbar's expand-all / collapse-all
 * broadcast (`ExpandBroadcast`, provided by the transcript) sets every call;
 * one already in effect when a call appears is not that call's to obey, so a
 * call that arrives later starts from the tab's memory or the preference.
 *
 * The row shows an icon from the tool `kind` (unknown kinds get a generic
 * one), the tool's name and the rest of its title, a short summary and the
 * status. Titles are plain text, never markdown. The summary comes from the
 * call's `locations` (file paths, plus an approximate +/- line count for
 * diffs); a command's own working-directory location is ignored, and when
 * neither the title nor locations say anything it falls back to an obvious
 * string field of `rawInput` such as a command, query or code. Pending and
 * paused calls show their status as text, running ones (and unknown statuses,
 * as the spec directs) a spinner, finished ones an icon. A running call also
 * ticks its elapsed since it was first observed here (`ui/live-clock.ts`;
 * ACP carries no timestamps, so there is nothing else to show —
 * `docs/decisions/observed-timing.md`), which freezes into `toolDuration` —
 * measured here, from first update to final status, and absent for replayed
 * history — when the status lands. A call this client has stopped believing
 * is running, because a turn, a replay or the socket ended without the agent
 * reporting it, shows a dashed "no end reported" marker instead of a spinner
 * (`docs/decisions/unreported-ends.md`). A call the agent marks cancellable
 * gets a stop button (`tool_call/cancel`).
 *
 * Expanded, `locations` are shown as path chips (labels only: the browser has
 * no filesystem) and the content is rendered by type: text, diffs
 * (unified or split by preference), content blocks, and chips for terminal
 * and session references. An unknown content type is labelled, never dropped.
 * The input always appears when the call has one: the field that carries the
 * payload (a command, code, a prompt, a URL …) is rendered as a block above
 * the content, with the full raw input collapsible as JSON beneath it. Raw
 * output appears, as collapsible JSON, only when there is no other content.
 */
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  Injectable,
  input,
  OnInit,
  signal,
} from '@angular/core';
import type {
  ContentBlock,
  ToolCallContent,
  ToolCallEntity,
} from '../../../../core/acp/model/types';
import { Icon } from '../../../../ui/icon';
import { elapsedSeconds, formatDuration, toolDuration } from '../../../../ui/format';
import { liveNow } from '../../../../ui/live-clock';
import { toolContentRuns } from '../../../../ui/text-runs';
import { PersistenceStore } from '../../../../core/persistence/local-storage';
import { TabStore } from '../../../../core/persistence/tab-store';
import { CodeBlock } from '../../../../ui/code-block';
import { DiffView } from '../../../../ui/diff-view';
import { SessionStore } from '../../../../core/state/session.store';

/**
 * The icon for a tool `kind`. Exported for the work strip
 * (`../../work-strip/`), which shows the same icons for the same kinds.
 */
export const TOOL_ICONS: Record<string, string> = {
  read: 'read',
  edit: 'edit',
  delete: 'trash',
  move: 'move',
  search: 'search',
  execute: 'terminal',
  think: 'think',
  fetch: 'globe',
  switch_mode: 'zap',
  other: 'zap',
};

/**
 * The fields an agent tends to carry its payload in, in preference order.
 * `path` is absent on purpose: locations already show paths.
 */
const InputPayloadKeys = [
  'command',
  'cmd',
  'code',
  'prompt',
  'query',
  'pattern',
  'url',
  'description',
];

/**
 * The fields a one-line summary can quote. `path` is fine here, unlike
 * above: the summary only fires when locations say nothing either.
 */
const SummaryKeys = ['command', 'cmd', 'code', 'query', 'pattern', 'url', 'path', 'description'];

@Component({
  selector: 'app-tool-content',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (block().type) {
      @case ('text') {
        <div class="text-body">{{ textOf() }}</div>
      }
      @case ('image') {
        <img class="content-image" [src]="imageSrc()" alt="tool image" loading="lazy" />
      }
      @default {
        <div class="faint">unsupported content block: {{ block().type }}</div>
      }
    }
  `,
  styles: `
    .text-body {
      white-space: pre-wrap;
      font-size: 12.5px;
      font-family: var(--font-mono);
    }
    .content-image {
      max-width: 100%;
      border-radius: var(--radius-sm);
    }
  `,
})
class ToolContentView {
  readonly block = input.required<import('../../../../core/acp/model/types').ContentBlock>();

  textOf(): string {
    return String((this.block() as { text?: unknown }).text ?? '');
  }

  readonly imageSrc = computed(() => {
    const block = this.block() as Extract<
      import('../../../../core/acp/model/types').ContentBlock,
      { type: 'image' }
    >;
    if (!block.data) return null;
    return `data:${block.mimeType || 'image/png'};base64,${block.data}`;
  });
}

/** Collapsible JSON, for raw input / output. */
@Component({
  selector: 'app-raw-json',
  imports: [CodeBlock],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (value !== null && value !== undefined) {
      <details class="raw">
        <summary>{{ label() }}</summary>
        <app-code-block [code]="text()" [lang]="'json'" />
      </details>
    }
  `,
  styles: `
    details.raw summary {
      cursor: pointer;
      color: var(--text-faint);
      font-size: 11px;
      margin-bottom: 4px;
    }
  `,
})
class RawJson {
  readonly label = input.required<string>();
  readonly value = input.required<unknown>();

  readonly text = computed(() => {
    try {
      return JSON.stringify(this.value(), null, 2);
    } catch {
      return String(this.value());
    }
  });
}

@Component({
  selector: 'app-tool-call',
  imports: [Icon, DiffView, ToolContentView, RawJson],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tool" [class]="statusClass()" [class.open]="expanded()">
      <button type="button" class="tool-row" (click)="toggle()" [attr.aria-expanded]="expanded()">
        <app-icon class="tool-icon" [name]="icon()" [size]="13" />
        <span class="tool-kind">{{ kind() }}</span>&ngsp;
        @if (detail()) {
          <span class="tool-title ellipsis" [title]="fullTitle()">{{ detail() }}</span>&ngsp;
        }
        <span class="tool-summary ellipsis grow">{{ summary() }}</span>
        @switch (statusClass()) {
          @case ('running') {
            <span class="spinner" role="img" aria-label="in progress"></span>
          }
          @case ('unconfirmed') {
            <span
              class="st-unconfirmed"
              role="img"
              aria-label="no end reported"
              title="The agent never reported this call ending"
            ></span>
          }
          @case ('completed') {
            <app-icon class="st-ok" name="check" [size]="12" role="img" aria-label="completed" />
          }
          @case ('failed') {
            <app-icon class="st-err" name="error" [size]="12" role="img" aria-label="failed" />
          }
          @case ('cancelled') {
            <app-icon name="x" [size]="12" role="img" aria-label="cancelled" />
          }
          @default {
            <span class="tool-status">{{ entity().status }}</span>
          }
        }
        @if (duration() !== '') {
          <span class="tool-time">{{ duration() }}</span>
        }
        @if (entity().cancellable) {
          <button
            type="button"
            class="icon-btn"
            (click)="cancelTool($event)"
            aria-label="Cancel tool call"
          >
            <app-icon name="x" [size]="12" />
          </button>
        }
        <app-icon [name]="expanded() ? 'chevronDown' : 'chevronRight'" [size]="12" />
      </button>

      @if (expanded()) {
        <div class="tool-body">
          @if (locations().length > 0) {
            <div class="tool-locations">
              @for (loc of locations(); track loc.path + $index) {
                <span class="chip path" [title]="loc.path">{{ loc.path }}</span>
              }
            </div>
          }
          @if (hasInput()) {
            @if (inputCommand(); as cmd) {
              <div class="tool-input">
                <span class="input-key">{{ cmd.key }}</span>
                <div class="input-text">{{ cmd.value }}</div>
              </div>
            }
            <app-raw-json [label]="'raw input'" [value]="entity().rawInput" />
          }
          @for (run of contentRuns(); track $index) {
            @if (run.kind === 'text') {
              <app-tool-content [block]="textBlock(run.text)" />
            } @else {
              @switch (run.item.type) {
                @case ('diff') {
                  <app-diff-view
                    [changes]="diffChanges(run.item)"
                    [patchText]="diffPatch(run.item)"
                    [split]="splitView()"
                  />
                }
                @case ('content') {
                  <app-tool-content [block]="contentBlockOf(run.item)" />
                }
                @case ('terminal') {
                  <span class="chip mono">terminal · {{ terminalIdOf(run.item) }}</span>
                }
                @case ('session') {
                  <span class="chip mono">session · {{ sessionIdOf(run.item) }}</span>
                }
                @default {
                  <div class="chip">unknown content: {{ run.item.type }}</div>
                }
              }
            }
          }
          @if (content().length === 0) {
            @if (hasOutput()) {
              <app-raw-json [label]="'raw output'" [value]="entity().rawOutput" />
            } @else if (!hasInput()) {
              <div class="faint">No content reported.</div>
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
    .tool {
      border: 1px solid transparent;
      border-radius: var(--radius-md);
      margin: 1px 0;
      background: transparent;
      overflow: hidden;
    }
    .tool.open {
      border-color: var(--border);
    }
    .tool-row {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding: 4px 10px;
      min-height: 30px;
      color: var(--text-muted);
      border-radius: var(--radius-md);
      transition: background 0.12s var(--ease);
    }
    .tool-row:hover {
      background: var(--bg-hover);
    }
    .tool-icon {
      flex: none;
      color: var(--text-faint);
    }
    .tool-kind {
      color: var(--text);
      font-size: 12.5px;
      font-weight: 600;
      flex: none;
    }
    .tool-title {
      color: var(--text);
      font-size: 12.5px;
      font-family: var(--font-mono);
      letter-spacing: 0;
      flex: 0 1 auto;
      min-width: 0;
      max-width: 60%;
    }
    .tool-summary {
      color: var(--text-faint);
      font-size: 11.5px;
      font-family: var(--font-mono);
      text-align: right;
      min-width: 0;
    }
    .tool-time {
      color: var(--text-faint);
      font-size: 11px;
      flex: none;
      font-family: var(--font-mono);
    }
    .tool-status {
      color: var(--text-faint);
      font-size: 11px;
      flex: none;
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
    .st-ok {
      color: var(--text-muted);
    }
    .st-err {
      color: var(--danger);
    }
    .tool.failed {
      border-color: color-mix(in srgb, var(--danger) 45%, var(--border));
    }
    .tool-body {
      border-top: 1px solid var(--border);
      background: var(--bg);
      padding: var(--pad-md);
      display: flex;
      flex-direction: column;
      gap: var(--pad-md);
    }
    .tool-locations {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .tool-input {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .input-key {
      color: var(--text-faint);
      font-size: 11px;
      font-family: var(--font-mono);
    }
    .input-text {
      white-space: pre-wrap;
      font-size: 12.5px;
      font-family: var(--font-mono);
    }
  `,
})
export class ToolCallView implements OnInit {
  readonly entity = input.required<ToolCallEntity>();
  /** The session this call belongs to: it keys this tab's memory of the expansion. */
  readonly sessionId = input.required<string>();
  private readonly sessionStore = inject(SessionStore);
  private readonly persistence = inject(PersistenceStore);
  private readonly tab = inject(TabStore);
  private readonly broadcast = inject(ExpandBroadcast);

  readonly splitView = computed(() => this.persistence.prefs().diffView === 'split');

  /** Set in `ngOnInit`, when the inputs exist: the tab's last choice, or the preference. */
  readonly expanded = signal(false);

  /** The broadcast already in effect when this call appeared: it is not this call's to obey. */
  private seenBroadcast = this.broadcast.version();

  /** This call's identity in the tab's expansion memory: the timeline key. */
  private key(): string {
    return `${this.sessionId()}\u0000tool:${this.entity().id}`;
  }

  ngOnInit(): void {
    this.expanded.set(this.tab.expanded(this.key(), !this.persistence.prefs().collapseToolCalls));
  }

  toggle(): void {
    this.setExpanded(!this.expanded());
  }

  private setExpanded(value: boolean): void {
    this.expanded.set(value);
    this.tab.setExpanded(this.key(), value);
  }

  constructor() {
    effect(() => {
      const version = this.broadcast.version();
      if (version === this.seenBroadcast) return;
      this.seenBroadcast = version;
      this.setExpanded(this.broadcast.expanded());
    });
  }

  readonly icon = computed(() => TOOL_ICONS[this.entity().kindOf] ?? 'zap');
  /**
   * The row's label and detail. A title that repeats the tool name ("edit",
   * "Read src/a.ts", "bash rg -n …") keeps its own spelling as the label and
   * only the remainder is detail; any other title is detail under the name.
   */
  readonly parts = computed(() => {
    const e = this.entity();
    const name = e.name ?? e.kindOf;
    const title = e.title;
    if (!title) return { label: name, detail: '(untitled tool call)' };
    const lower = title.toLowerCase();
    const prefix = name.toLowerCase();
    if (lower === prefix) return { label: title, detail: '' };
    if (lower.startsWith(prefix + ' ')) {
      return { label: title.slice(0, name.length), detail: title.slice(name.length).trim() };
    }
    return { label: name, detail: title };
  });
  readonly kind = computed(() => this.parts().label);
  readonly detail = computed(() => this.parts().detail);
  readonly fullTitle = computed(() => this.entity().title ?? '');

  /** A short summary from locations or an obvious rawInput string field. */
  readonly summary = computed(() => {
    const e = this.entity();
    // A command's location is its working directory: noise next to the command.
    const paths = e.kindOf === 'execute' ? [] : e.locations.map((l) => shortPath(l.path));
    if (paths.length > 0) {
      const adds = diffStats(e);
      // The title often already names the file; then only the diff stat adds anything.
      const detail = this.detail();
      if (paths.every((path) => detail.includes(path) || detail.includes(path.split('/').pop()!))) {
        return adds.trim().replace(/^\(|\)$/g, '');
      }
      return (
        paths.slice(0, 3).join(', ') + (paths.length > 3 ? ` +${paths.length - 3}` : '') + adds
      );
    }
    if (this.detail() !== '' && this.detail() !== '(untitled tool call)') return '';
    return obviousString(e.rawInput) ?? '';
  });

  readonly statusClass = computed(() => {
    // First, this client's own belief: a call whose end was never reported
    // shows that, not a spinner, whatever the status says.
    if ((this.entity().unconfirmedAt ?? null) !== null) return 'unconfirmed';
    switch (this.entity().status) {
      case 'pending':
        return 'pending';
      case 'in_progress':
        return 'running';
      case 'paused':
        return 'pending';
      case 'completed':
        return 'completed';
      case 'failed':
        return 'failed';
      case 'cancelled':
        return 'cancelled';
      default:
        return 'running'; // an unknown status is treated as in progress
    }
  });

  /**
   * While confirmed running, the elapsed since first observed here, ticking
   * with the shared clock; anything else keeps the final duration, which
   * replayed history never has. An unconfirmed call has neither: this
   * client is not showing a belief it does not hold.
   */
  readonly duration = computed(() => {
    if (this.statusClass() === 'running') {
      return formatDuration(elapsedSeconds(this.entity().firstSeen, liveNow()));
    }
    return formatDuration(toolDuration(this.entity()));
  });

  readonly content = computed<ToolCallContent[]>(() => this.entity().content);
  /** Adjacent wrapped text joined into runs, as for messages. */
  readonly contentRuns = computed(() => toolContentRuns(this.content()));
  readonly locations = computed(() => this.entity().locations);

  /**
   * The field of `rawInput` that carries the payload, picked by name from
   * `InputPayloadKeys`. A plain string `rawInput` is the payload itself;
   * one with none of those fields renders as JSON only.
   */
  readonly inputCommand = computed<{ key: string; value: string } | null>(() => {
    const raw = this.entity().rawInput;
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'string') return raw === '' ? null : { key: 'input', value: raw };
    if (typeof raw !== 'object' || Array.isArray(raw)) return null;
    for (const key of InputPayloadKeys) {
      const value = (raw as Record<string, unknown>)[key];
      if (typeof value === 'string' && value !== '') return { key, value };
    }
    return null;
  });

  /** A joined text run, rendered through the content-block component. */
  textBlock(text: string): ContentBlock {
    return { type: 'text', text };
  }

  hasInput(): boolean {
    return this.entity().rawInput != null;
  }

  hasOutput(): boolean {
    return this.entity().rawOutput != null;
  }

  diffChanges(item: ToolCallContent): import('../../../../core/acp/model/types').FileChange[] {
    return ((item as { changes?: unknown }).changes ??
      []) as import('../../../../core/acp/model/types').FileChange[];
  }

  diffPatch(item: ToolCallContent): string | undefined {
    return (item as { patchText?: string }).patchText;
  }

  contentBlockOf(item: ToolCallContent): import('../../../../core/acp/model/types').ContentBlock {
    return (item as { content?: unknown })
      .content as import('../../../../core/acp/model/types').ContentBlock;
  }

  terminalIdOf(item: ToolCallContent): string {
    return String((item as { terminalId?: unknown }).terminalId ?? '?');
  }

  sessionIdOf(item: ToolCallContent): string {
    return String((item as { sessionId?: unknown }).sessionId ?? '?');
  }

  cancelTool(event: Event): void {
    event.stopPropagation();
    const open = this.sessionStore.current();
    if (!open) return;
    const api = open.connection.sessionApi();
    if (api?.cancelToolCall) {
      void api.cancelToolCall(open.sessionId, this.entity().id).catch(() => undefined);
    }
  }
}

/** Carries the expand-all / collapse-all buttons to every tool call. */
@Injectable()
export class ExpandBroadcast {
  readonly version = signal(0);
  readonly expanded = signal(false);

  broadcast(expanded: boolean): void {
    this.expanded.set(expanded);
    this.version.update((v) => v + 1);
  }
}

function shortPath(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts.slice(-2).join('/');
}

function diffStats(entity: ToolCallEntity): string {
  let additions = 0;
  let deletions = 0;
  for (const item of entity.content) {
    if (item.type !== 'diff') continue;
    const changes = ((item as { changes?: { newText?: string; oldText?: string }[] }).changes ??
      []) as {
      newText?: string;
      oldText?: string;
    }[];
    for (const change of changes) {
      const newLines = change.newText ? change.newText.split('\n').length : 0;
      const oldLines = change.oldText ? change.oldText.split('\n').length : 0;
      if (newLines > oldLines) additions += newLines - oldLines;
      else deletions += oldLines - newLines;
    }
  }
  if (additions === 0 && deletions === 0) return '';
  const parts: string[] = [];
  if (additions) parts.push(`+${additions}`);
  if (deletions) parts.push(`−${deletions}`);
  return ` (${parts.join(' ')})`;
}

/**
 * A short string from rawInput when it has an obvious field such as a command,
 * query or code. Whitespace is flattened: the row is one line.
 */
function obviousString(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const clip = (value: string): string => {
    const flat = value.replace(/\s+/g, ' ').trim();
    return flat.length > 80 ? flat.slice(0, 80) + '…' : flat;
  };
  if (typeof raw === 'string') return clip(raw);
  if (typeof raw === 'object') {
    for (const key of SummaryKeys) {
      const value = (raw as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.length > 0) return clip(value);
    }
  }
  return null;
}
