/**
 * The strip of work the agent has started and not reported finished: one chip
 * per tool call or terminal this client believes is running, with its elapsed
 * ticking beside it, and a count of what the agent reports as background work
 * that the timeline has no entity for (v2's `state_update` background list —
 * a subagent, a terminal from before this view).
 *
 * The chips are derived, not reported: each is a timeline entity the agent
 * already showed, so the strip needs no capability and reads the same on both
 * protocol versions; the count is the one protocol-reported part. A chip jumps
 * to its entity — it scrolls the transcript there and opens the call's row.
 *
 * Nothing else is listed. An entity this client has stopped believing is
 * running (`unconfirmedAt`, `docs/decisions/unreported-ends.md`) is confirmed
 * by nothing, so it is not here; pending and paused calls have not started or
 * are held. Elapsed times are measured here (`docs/decisions/observed-timing.md`).
 */
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { SessionModel } from '../../../core/state/session.model';
import {
  isRunningEntity,
  type Entity,
  type TerminalEntity,
  type ToolCallEntity,
} from '../../../core/acp/model/types';
import { elapsedSeconds, formatDuration } from '../../../ui/format';
import { liveNow } from '../../../ui/live-clock';
import { Icon } from '../../../ui/icon';
import { TOOL_ICONS } from '../transcript/entities/tool-call';

/** One chip: what to show, and where the entity sits in the transcript. */
interface WorkItem {
  key: string;
  icon: string;
  label: string;
  elapsed: string;
}

@Component({
  selector: 'app-work-strip',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (items().length + backgroundCount() > 0) {
      <div class="work-strip">
        <span class="strip-label">Running</span>
        @for (item of items(); track item.key) {
          <button type="button" class="strip-item" [title]="item.label" (click)="jump(item.key)">
            <app-icon [name]="item.icon" [size]="12" />
            <span class="ellipsis">{{ item.label }}</span>
            @if (item.elapsed !== '') {
              <span class="strip-time">{{ item.elapsed }}</span>
            }
          </button>
        }
        @if (backgroundCount() > 0) {
          <span class="strip-item static"> +{{ backgroundCount() }} in background </span>
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: block;
      flex: none;
    }
    .work-strip {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      padding: 3px var(--pad-lg);
      border-top: 1px solid var(--border);
      background: var(--bg);
      font-size: 11.5px;
    }
    .strip-label {
      color: var(--text-faint);
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      flex: none;
    }
    .strip-item {
      display: flex;
      align-items: center;
      gap: 6px;
      border: 1px solid var(--border);
      border-radius: 999px;
      background: var(--bg);
      color: var(--text-muted);
      padding: 2px 10px;
      max-width: 280px;
      min-width: 0;
      cursor: pointer;
      transition: background 0.12s var(--ease);
    }
    .strip-item:hover {
      background: var(--bg-hover);
    }
    .strip-item.static {
      cursor: default;
      border-style: dashed;
      background: transparent;
    }
    .strip-time {
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--text-faint);
      flex: none;
    }
    @media (width <= 600px) {
      .work-strip {
        flex-wrap: nowrap;
        overflow-x: auto;
      }
      .strip-item {
        flex: 0 0 auto;
        max-width: min(280px, 80%);
      }
    }
  `,
})
export class WorkStrip {
  readonly model = input.required<SessionModel>();

  /**
   * The confirmed-running entities, newest last as the timeline has them.
   * Reading `liveNow()` here re-derives the elapsed once a second, which is
   * the strip's whole ticking behaviour.
   */
  readonly items = computed<WorkItem[]>(() => {
    const now = liveNow();
    const model = this.model();
    const out: WorkItem[] = [];
    for (const key of model.timeline()) {
      const entity = model.entity(key)?.();
      if (!entity || !confirmedRunning(entity)) continue;
      out.push({
        key,
        icon: entity.kind === 'terminal' ? 'terminal' : (TOOL_ICONS[entity.kindOf] ?? 'zap'),
        label: labelOf(entity),
        elapsed: formatDuration(elapsedSeconds(entity.firstSeen, now)),
      });
    }
    return out;
  });

  /**
   * Background work the timeline has no entity for. An item the agent lists
   * whose id matches no entity is counted; one that matches a running entity
   * is that chip already, and a listed id is what keeps a marked entity
   * running (`SessionModel.reconcileActivity`).
   */
  readonly backgroundCount = computed(() => {
    const model = this.model();
    const ids = new Set<string>();
    for (const key of model.timeline()) {
      const entity = model.entity(key)?.();
      if (entity) ids.add(entity.id);
    }
    return model.state().background.filter((b) => !ids.has(b.id)).length;
  });

  /**
   * Scrolls the transcript to the entity and opens the call's row. The
   * transcript owns scrolling; this reaches its `data-key` anchor, the same
   * attribute its own navigation moves by.
   */
  jump(key: string): void {
    const el = Array.from(document.querySelectorAll<HTMLElement>('[data-key]')).find(
      (n) => n.getAttribute('data-key') === key,
    );
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    // Clicking the row toggles it, so only click one that is closed.
    el.querySelector<HTMLButtonElement>('button.tool-row[aria-expanded="false"]')?.click();
  }
}

/** An entity this client believes is running, with the belief currently held. */
function confirmedRunning(entity: Entity): entity is ToolCallEntity | TerminalEntity {
  if (!isRunningEntity(entity)) return false;
  // A client that has stopped expecting an end is not showing one as running.
  if ((entity.unconfirmedAt ?? null) !== null) return false;
  // Pending and paused calls have not started or are held: not running.
  return entity.kind === 'terminal' || (entity.status !== 'pending' && entity.status !== 'paused');
}

/** The chip's label: what the row itself would say. */
function labelOf(entity: ToolCallEntity | TerminalEntity): string {
  return entity.kind === 'terminal'
    ? (entity.command ?? 'terminal')
    : (entity.title ?? entity.name ?? entity.kindOf);
}
