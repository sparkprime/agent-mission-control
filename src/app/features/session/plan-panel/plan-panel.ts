/**
 * Hidden until the agent sends a plan; open by default. The title shows
 * progress as "done/total", counting cancelled entries as done. With several
 * plans, tabs named by `planId` switch between them. Entries render their
 * content as markdown with a status glyph and a badge for high priority; a plan
 * that carries only markdown (no entries) renders that instead.
 */
import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import type { SessionModel } from '../../../core/state/session.model';
import { Icon } from '../../../ui/icon';
import { Markdown } from '../../../ui/markdown';

@Component({
  selector: 'app-plan-panel',
  imports: [Icon, Markdown],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (planIds().length > 0) {
      <div class="plan" [class.open]="expanded()">
        <button
          type="button"
          class="plan-head"
          (click)="expanded.set(!expanded())"
          [attr.aria-expanded]="expanded()"
        >
          <app-icon name="list" [size]="13" />
          <span class="plan-title">Plan {{ progress() }}</span>
          @if (activeTab() !== 'default' && planIds().length > 1) {
            <span class="chip">{{ activeTabLabel() }}</span>
          }
          <span class="grow"></span>
          @if (planIds().length > 1) {
            <span class="tabs">
              @for (id of planIds(); track id) {
                <button
                  type="button"
                  class="tab"
                  [class.on]="id === activeTab()"
                  (click)="activeTab.set(id); $event.stopPropagation()"
                >
                  {{ id }}
                </button>
              }
            </span>
          }
          <app-icon [name]="expanded() ? 'chevronDown' : 'chevronRight'" [size]="12" />
        </button>
        @if (expanded()) {
          <div class="plan-body">
            @if (plan().entries; as entries) {
              @for (entry of entries; track $index) {
                <div class="entry" [class]="entry.status">
                  <span class="status-icon">{{ statusGlyph(entry.status) }}</span>
                  <span class="entry-content grow" [class.high]="entry.priority === 'high'">
                    @if (entry.priority === 'high') {
                      <span class="badge danger">high</span>
                    }
                    <app-markdown [text]="entry.content ?? ''" />
                  </span>
                </div>
              }
            } @else if (plan().markdown) {
              <app-markdown [text]="plan().markdown ?? ''" />
            }
          </div>
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .plan {
      border-top: 1px solid var(--border);
      background: var(--bg-inset);
      border-radius: var(--radius-md) var(--radius-md) 0 0;
      margin: 0 var(--pad-lg);
    }
    .plan-head {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding: 4px 10px;
      color: var(--text-muted);
      font-size: 12px;
    }
    .plan-head:hover {
      background: var(--bg-hover);
    }
    .plan-title {
      font-weight: 650;
    }
    .tabs {
      display: inline-flex;
      gap: 2px;
    }
    .tab {
      padding: 0 8px;
      border-radius: 999px;
      font-size: 11px;
    }
    .tab.on {
      background: var(--bg-active);
      color: var(--text);
    }
    .plan-body {
      padding: 4px 12px 10px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .entry {
      display: flex;
      gap: 8px;
      align-items: flex-start;
      font-size: 12.5px;
    }
    .status-icon {
      flex: none;
      width: 16px;
      text-align: center;
    }
    .entry.completed {
      color: var(--text-muted);
      text-decoration: line-through;
    }
    .entry.completed .status-icon {
      color: var(--text-muted);
    }
    .entry.in_progress .status-icon {
      color: var(--text);
    }
    .entry.pending .status-icon {
      color: var(--text-faint);
    }
    .entry.cancelled {
      color: var(--text-faint);
    }
    .entry-content {
      max-width: 70ch;
    }
    .entry-content.high {
      display: flex;
      gap: 6px;
      align-items: baseline;
    }
    @media (width <= 600px) {
      .plan-body {
        max-height: calc(var(--visible-height, 100dvh) * 0.2);
        overflow-y: auto;
      }
    }
  `,
})
export class PlanPanel {
  readonly model = input.required<SessionModel>();

  readonly expanded = signal(true);
  readonly activeTab = signal('default');

  readonly planIds = computed(() => this.model().planIds());

  readonly plan = computed<import('../../../core/acp/model/types').Plan>(() => {
    const model = this.model();
    const id = this.activeTab();
    if (model.planIds().includes(id)) {
      return model.plan(id)!();
    }
    const first = model.planIds()[0];
    return first ? model.plan(first)!() : { entries: [], markdown: undefined };
  });

  readonly progress = computed(() => {
    const entries = this.plan().entries;
    if (!entries || entries.length === 0) return '';
    const done = entries.filter((e) => e.status === 'completed' || e.status === 'cancelled').length;
    return `${done}/${entries.length}`;
  });

  activeTabLabel(): string {
    return this.activeTab();
  }

  statusGlyph(status: string): string {
    switch (status) {
      case 'completed':
        return '✓';
      case 'in_progress':
        return '◐';
      case 'cancelled':
        return '✕';
      default:
        return '○';
    }
  }
}
