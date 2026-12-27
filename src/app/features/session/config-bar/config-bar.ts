/**
 * The session's config options as value pills in the composer's toolbar.
 * Agents expose model, mode, reasoning effort and anything else as ACP config
 * options; this renders them by `type`, never by agent name.
 *
 * | Option           | Control                                              |
 * | ---------------- | ---------------------------------------------------- |
 * | `select`         | a value pill: current name + ⌄, opening a picker      |
 * | `boolean`        | a toggle pill                                        |
 * | any other `type` | none; kept in state, never dropped                    |
 *
 * A pill shows the current value's name, so the bar reads as the session's
 * state (Build, Sonnet 4, Medium). Its accessible name is `Option: value` and
 * its tooltip the option's description. The model pill carries the one
 * emphasis; Send is the only solid accent. Options appear in the agent's
 * order; the bar shows the first option of each category, and later options
 * in an already shown category go to the "⋯" popover, where each entry cycles
 * to its next value when clicked.
 *
 * On narrow screens the Options chip anchors a popover listing all supported
 * options and their current values. Selects show the picker inside that popover.
 *
 * The picker (`ui/picker.ts`) keeps ACP's `groupId`s as headings, checks the
 * current value, answers the arrow keys, and grows a filter box when the list
 * is long — a model list can run to dozens of entries. A model pill's picker
 * is headed by the connection's recent picks (`recentItems`): the models the
 * user last chose, newest first, above the agent's own groups and separated
 * from them by a rule.
 *
 * **Changing a value** sends `session/set_config_option` and shows a spinner
 * while it is in flight. The response carries the complete option list and
 * replaces the model's list (the agent may have adjusted other options, or
 * even the requested value), exactly as a `config_option_update` notification
 * does, so agent-driven changes such as leaving plan mode also appear live. An
 * answer without a list applies the new value locally until the next update;
 * a failure leaves the displayed value as the agent last reported it, and
 * the error shows beside the composer's toolbar. Changes are accepted before
 * the first prompt and while a turn runs; the agent decides when they apply.
 *
 * ACP v1's `modes` / `session/set_mode` reaches this bar as a synthesised
 * `mode` option (see `core/acp/protocol/v1.ts`), so there is one render path.
 */
import { BreakpointObserver } from '@angular/cdk/layout';
import { CdkConnectedOverlay, type ConnectedPosition } from '@angular/cdk/overlay';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  effect,
  inject,
  Injector,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import type { ConfigOption } from '../../../core/acp/model/types';
import type { SessionModel } from '../../../core/state/session.model';
import { SessionStore } from '../../../core/state/session.store';
import { Icon } from '../../../ui/icon';
import { MenuService } from '../../../ui/menu';
import {
  PickerConfig,
  PickerGroup,
  PickerItem,
  PickerPanel,
  PickerService,
} from '../../../ui/picker';

interface BarOption {
  option: ConfigOption;
  control: 'pill' | 'toggle';
}

@Component({
  selector: 'app-config-bar',
  imports: [CdkConnectedOverlay, Icon, PickerPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="config-bar" role="toolbar" aria-label="Session configuration">
      @if (compact()) {
        @if (hasOptions()) {
          <button
            #optionsChip
            type="button"
            class="pill-btn options-chip"
            [attr.aria-expanded]="optionsOpen()"
            [attr.aria-controls]="optionsOpen() ? 'session-options' : null"
            (click)="openOptions()"
          >
            Options <app-icon name="chevronDown" [size]="12" />
          </button>
          <ng-template
            cdkConnectedOverlay
            [cdkConnectedOverlayOrigin]="optionsChip"
            [cdkConnectedOverlayOpen]="optionsOpen()"
            [cdkConnectedOverlayPositions]="optionsPositions"
            [cdkConnectedOverlayViewportMargin]="8"
            [cdkConnectedOverlayPush]="true"
            [cdkConnectedOverlayHasBackdrop]="true"
            [cdkConnectedOverlayDisableClose]="true"
            cdkConnectedOverlayBackdropClass="cdk-overlay-transparent-backdrop"
            (backdropClick)="closeOptions()"
            (overlayKeydown)="optionsKeydown($event)"
          >
            <div
              #optionsPanel
              id="session-options"
              class="menu-panel options-panel"
              role="region"
              aria-label="Session options"
              tabindex="-1"
            >
              @if (mobilePicker(); as config) {
                <button type="button" class="menu-item options-back" (click)="backToOptions()">
                  <app-icon name="arrowLeft" [size]="14" /> Back
                </button>
                <app-picker-panel [config]="config" [embedded]="true" (closed)="closeOptions()" />
              } @else {
                <div class="options-heading">
                  <span>Options</span>
                  @if (pending()) {
                    <span class="spinner" role="status" aria-label="Applying"></span>
                  }
                </div>
                @for (option of supportedOptions(); track option.configId) {
                  @if (option.type === 'boolean') {
                    <button
                      type="button"
                      class="menu-item option-row"
                      role="switch"
                      [attr.aria-label]="option.name"
                      [attr.aria-checked]="option.currentValue === true"
                      [disabled]="childSession()"
                      (click)="toggle(option)"
                    >
                      <span>{{ option.name }}</span>
                      <span class="faint">{{ option.currentValue === true ? 'On' : 'Off' }}</span>
                    </button>
                  } @else {
                    <button
                      type="button"
                      class="menu-item option-row option-select"
                      [attr.data-config-id]="option.configId"
                      [disabled]="childSession() || flatValues(option).length === 0"
                      (click)="showValues(option)"
                    >
                      <span>{{ option.name }}</span>
                      <span class="faint">{{ currentName(option) }}</span>
                      <app-icon name="chevronRight" [size]="14" />
                    </button>
                  }
                }
              }
            </div>
          </ng-template>
        }
      } @else {
        @for (entry of barOptions(); track entry.option.configId) {
          @switch (entry.control) {
            @case ('pill') {
              <button
                type="button"
                class="pill-btn"
                [class.is-model]="entry.option.category === 'model'"
                [attr.aria-label]="pillLabel(entry.option)"
                [title]="entry.option.description ?? entry.option.name"
                [disabled]="childSession()"
                (click)="open(entry.option, $event)"
              >
                <span class="ellipsis">{{ currentName(entry.option) }}</span>
                <app-icon name="chevronDown" [size]="12" />
              </button>
            }
            @case ('toggle') {
              <button
                type="button"
                class="toggle"
                [class.on]="entry.option.currentValue === true"
                [disabled]="childSession()"
                (click)="toggle(entry.option)"
                [title]="entry.option.description ?? entry.option.name"
                role="switch"
                [attr.aria-checked]="entry.option.currentValue === true"
              >
                {{ entry.option.name }}
              </button>
            }
          }
        }
        @if (overflowOptions().length > 0 || barOverflow().length > 0) {
          <button
            type="button"
            class="icon-btn"
            (click)="openOverflow($event)"
            aria-label="More options"
          >
            <app-icon name="more" [size]="14" />
          </button>
        }
      }
      @if (pending() && !optionsOpen()) {
        <span class="spinner" aria-label="Applying"></span>
      }
    </div>
  `,
  styles: `
    .config-bar {
      display: flex;
      align-items: center;
      gap: var(--pad-sm);
      flex-wrap: wrap;
    }
    .pill-btn {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 3px 9px;
      border: 1px solid var(--border);
      border-radius: 999px;
      font-size: 12px;
      color: var(--text-muted);
      min-width: 0;
      max-width: 24ch;
      transition:
        background 0.12s var(--ease),
        color 0.12s var(--ease),
        border-color 0.12s var(--ease);
    }
    .pill-btn > span {
      min-width: 0;
    }
    .pill-btn:hover:not(:disabled) {
      background: var(--bg-hover);
      color: var(--text);
    }
    /* Send is the one solid accent; the model is the loudest of the quiet rest.
       Model names also run long ("OpenRouter / …"), so the pill gets half
       again the width budget of the others before it truncates. */
    .pill-btn.is-model {
      border-color: var(--border-strong);
      color: var(--text);
      font-weight: 600;
      max-width: 36ch;
    }
    .toggle {
      padding: 2px 10px;
      border: 1px solid var(--border);
      border-radius: 999px;
      font-size: 12px;
      color: var(--text-muted);
    }
    .toggle.on {
      background: var(--accent-soft);
      color: var(--accent);
      border-color: var(--accent-border);
    }
    .options-panel {
      width: min(320px, calc(100vw - 16px));
      min-width: 0;
      max-width: 100%;
      max-height: 70dvh;
      overflow-y: auto;
      overflow-wrap: anywhere;
    }
    .options-heading {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: var(--pad-xs) var(--pad-md);
      font-weight: 600;
    }
    .options-back,
    .option-row {
      min-height: 44px;
    }
    .option-row {
      flex-direction: column;
      align-items: start;
      justify-content: center;
      gap: var(--pad-xs);
    }
    .option-row > span {
      max-width: 100%;
    }
    .option-select {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
    }
    .option-select > span {
      grid-column: 1;
    }
    .option-select > app-icon {
      grid-area: 1 / 2 / span 2;
    }
    @media (width <= 600px), (pointer: coarse) {
      .pill-btn,
      .pill-btn.is-model,
      .toggle {
        min-height: 32px;
        max-width: 100%;
        overflow-wrap: anywhere;
      }
      .options-chip {
        min-height: 44px;
        white-space: nowrap;
      }
    }
  `,
})
export class ConfigBar {
  readonly model = input.required<SessionModel>();

  private readonly sessionStore = inject(SessionStore);
  private readonly menu = inject(MenuService);
  private readonly picker = inject(PickerService);
  private readonly injector = inject(Injector);
  private readonly optionsChip = viewChild<ElementRef<HTMLButtonElement>>('optionsChip');
  private readonly optionsPanel = viewChild<ElementRef<HTMLElement>>('optionsPanel');
  private readonly optionsOverlay = viewChild(CdkConnectedOverlay);
  private readonly selectedOptionId = signal<string | null>(null);
  private readonly compactViewport = toSignal(
    inject(BreakpointObserver).observe('(width <= 600px)'),
  );
  protected readonly compact = computed(() => this.compactViewport()?.matches ?? false);
  protected readonly supportedOptions = computed(() =>
    this.model()
      .state()
      .config.filter((option) => option.type === 'select' || option.type === 'boolean'),
  );
  protected readonly hasOptions = computed(() => this.supportedOptions().length > 0);
  protected readonly optionsOpen = signal(false);
  protected readonly optionsPositions: ConnectedPosition[] = [
    { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -4 },
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 4 },
  ];
  protected readonly mobilePicker = computed(() => {
    const id = this.selectedOptionId();
    const option = this.supportedOptions().find((o) => o.configId === id && o.type === 'select');
    return option && !this.childSession() ? this.pickerConfig(option) : null;
  });

  readonly pending = this.sessionStore.pendingOption;

  constructor() {
    effect((onCleanup) => {
      this.model();
      if (this.compact() && this.hasOptions()) {
        onCleanup(() => {
          this.optionsOpen.set(false);
          this.selectedOptionId.set(null);
        });
      }
    });
  }

  /** A child's configuration is display-only: its controls render disabled. */
  protected readonly childSession = computed(() => {
    const open = this.sessionStore.current();
    if (!open || open.model !== this.model()) return false;
    return open.connection.subagents.associations().has(open.sessionId);
  });

  /** The first option of each category; options without a category all stay in the bar. */
  readonly barOptions = computed<BarOption[]>(() => {
    const seen = new Set<string>();
    const result: BarOption[] = [];
    for (const option of this.supportedOptions()) {
      const category = option.category ?? '';
      if (category && seen.has(category)) continue; // the rest go to the popover
      if (category) seen.add(category);
      result.push({
        option,
        control: option.type === 'boolean' ? 'toggle' : 'pill',
      });
    }
    return result;
  });

  readonly barOverflow = computed<ConfigOption[]>(() => {
    const inBar = new Set(this.barOptions().map((e) => e.option.configId));
    return this.model()
      .state()
      .config.filter(
        (option) =>
          !inBar.has(option.configId) &&
          (option.type === 'select' || option.type === 'boolean') &&
          option.category !== null &&
          option.category !== undefined,
      );
  });

  readonly overflowOptions = computed<ConfigOption[]>(() => {
    const inBar = new Set(this.barOptions().map((e) => e.option.configId));
    return this.model()
      .state()
      .config.filter(
        (option) =>
          !inBar.has(option.configId) &&
          !this.barOverflow().some((o) => o.configId === option.configId) &&
          (option.type === 'select' || option.type === 'boolean'),
      );
  });

  /** The pill's text: the current value's name, or the raw id for a value the agent did not list. */
  protected currentName(option: ConfigOption): string {
    const current = this.flatValues(option).find((value) => value.value === option.currentValue);
    if (current) return current.name;
    return option.currentValue == null ? option.name : String(option.currentValue);
  }

  /** The pill's accessible name, so a screen reader hears which option it is. */
  protected pillLabel(option: ConfigOption): string {
    return `${option.name}: ${this.currentName(option)}`;
  }

  /** The option's values as picker groups: ACP's `groupId`s become headings. */
  private pickerGroups(option: ConfigOption): PickerGroup[] {
    const options = option.options ?? [];
    if (options.length === 0) return [];
    if ('groupId' in options[0]) {
      const groups = options as { name: string; options: PickerItem[] }[];
      return groups.map((group) => ({ name: group.name, items: group.options }));
    }
    return [{ items: options as PickerItem[] }];
  }

  /** Opens the value picker under the pill; a child's pills are disabled and never open one. */
  protected open(option: ConfigOption, event: Event): void {
    if (this.childSession()) return;
    const config = this.pickerConfig(option);
    if (config) this.picker.open(event.currentTarget as HTMLElement, config);
  }

  protected openOptions(): void {
    if (this.optionsOpen()) {
      this.closeOptions();
      return;
    }
    this.optionsOpen.set(true);
    this.focusOptionsList(null);
  }

  protected closeOptions(): void {
    this.optionsOpen.set(false);
    this.selectedOptionId.set(null);
    this.optionsChip()?.nativeElement.focus({ preventScroll: true });
  }

  protected showValues(option: ConfigOption): void {
    this.selectedOptionId.set(option.configId);
    afterNextRender(() => this.optionsOverlay()?.overlayRef?.updatePosition(), {
      injector: this.injector,
    });
  }

  protected backToOptions(): void {
    const id = this.selectedOptionId();
    this.selectedOptionId.set(null);
    this.focusOptionsList(id);
  }

  protected optionsKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (this.mobilePicker()) this.backToOptions();
    else this.closeOptions();
  }

  private focusOptionsList(id: string | null): void {
    afterNextRender(
      () => {
        const panel = this.optionsPanel()?.nativeElement;
        if (!panel || !this.optionsOpen() || this.mobilePicker()) return;
        this.optionsOverlay()?.overlayRef.updatePosition();
        const buttons = [...panel.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const target = buttons.find((button) => button.dataset['configId'] === id) ?? buttons[0];
        (target ?? panel).focus();
      },
      { injector: this.injector },
    );
  }

  private pickerConfig(option: ConfigOption): PickerConfig | null {
    const groups = this.pickerGroups(option);
    const recent = this.recentItems(option);
    if (recent.length > 0) groups.unshift({ name: 'Recent', items: recent, rule: true });
    if (groups.every((group) => group.items.length === 0)) return null;
    return {
      label: option.name,
      description: option.description,
      groups,
      current: typeof option.currentValue === 'string' ? option.currentValue : null,
      pick: (value) => void this.sessionStore.setOption(option, value),
    };
  }

  /**
   * The connection's recent picks for this option, as picker rows: the
   * values the user last chose (`SessionStore.recentModelValues`), still
   * offered — an unlisted value has no name to show — and the current value
   * excepted, since its own group already checks it. Model pills only; the
   * recent list is about models (`docs/decisions/recent-models.md`).
   */
  private recentItems(option: ConfigOption): PickerItem[] {
    if (option.category !== 'model' || option.type !== 'select') return [];
    const values = this.flatValues(option);
    const current = typeof option.currentValue === 'string' ? option.currentValue : null;
    return this.sessionStore
      .recentModelValues(option.configId)
      .map((value) => values.find((v) => v.value === value))
      .filter(
        (item): item is { value: string; name: string; description?: string | null } =>
          item != null && item.value !== current,
      );
  }

  flatValues(option: ConfigOption): { value: string; name: string; description?: string | null }[] {
    if (!option.options) return [];
    const first = option.options[0];
    if (first && 'groupId' in first) {
      return (
        option.options as {
          options: { value: string; name: string; description?: string | null }[];
        }[]
      ).flatMap((group) => group.options);
    }
    return option.options as { value: string; name: string; description?: string | null }[];
  }

  toggle(option: ConfigOption): void {
    if (option.type === 'boolean') {
      void this.sessionStore.setOption(option, !option.currentValue);
    }
  }

  openOverflow(event: Event): void {
    const entries = [...this.barOverflow(), ...this.overflowOptions()];
    const items = entries.map((option): import('../../../ui/menu').MenuItem => ({
      label: option.name,
      hint:
        option.type === 'boolean'
          ? String(option.currentValue === true)
          : (this.flatValues(option).find((v) => v.value === option.currentValue)?.name ??
            String(option.currentValue ?? '')),
      action: () => this.cycleOption(option),
    }));
    this.menu.open(
      event.target as HTMLElement,
      items.length > 0 ? items : [{ label: '(no extra options)', disabled: true }],
    );
  }

  private cycleOption(option: ConfigOption): void {
    if (option.type === 'boolean') {
      this.toggle(option);
      return;
    }
    const values = this.flatValues(option);
    const current = values.findIndex((v) => v.value === option.currentValue);
    const next = values[(current + 1) % Math.max(1, values.length)];
    if (next) void this.sessionStore.setOption(option, next.value);
  }
}
