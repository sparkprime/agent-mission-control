import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injectable,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Overlay, OverlayRef } from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import { Icon } from './icon';

/**
 * A value picker on the CDK overlay: `PickerService.open` shows the values of
 * one option under the pill that opened it. Unlike `MenuService` it takes
 * focus — the filter box, or the panel itself when there is none — and
 * answers the arrow keys: ↑/↓ move the cursor, Enter picks, Esc closes and
 * returns focus to the pill.
 *
 * A list of more than `FILTER_THRESHOLD` values grows a filter box that
 * narrows it by substring over name, value and description. Grouped lists
 * (ACP `groupId`) keep their groups as headings, and a group can ask for a
 * horizontal rule under it (`PickerGroup.rule`) — the model picker separates
 * its Recent group from the agent's own. The chrome is
 * `.picker-panel &c` in [../../styles.scss](../../styles.scss), like the
 * menu's, because the panel renders in the overlay container outside any
 * component.
 */

/** One value of the list. */
export interface PickerItem {
  value: string;
  name: string;
  description?: string | null;
}

/** One group of values; a flat list is one group with no name. */
export interface PickerGroup {
  name?: string | null;
  items: PickerItem[];
  /** A horizontal rule under the group, when rendered rows follow it. */
  rule?: boolean;
}

/** What `PickerService.open` shows, and what picking a value does. */
export interface PickerConfig {
  /** The option's name, as the panel's heading. */
  label: string;
  /** Optional description of the whole option, under the heading. */
  description?: string | null;
  groups: PickerGroup[];
  /** The current value: the checked row, and where the cursor starts. */
  current?: string | null;
  pick: (value: string) => void;
}

/** Over this many values the panel grows a filter box. */
const FILTER_THRESHOLD = 7;

/** A rendered row: a group heading, a rule, or one value with its pickable index. */
interface Row {
  key: string;
  heading: string | null;
  item: PickerItem | null;
  /** Index among the pickable rows; -1 on a heading or a rule. */
  index: number;
  /** A horizontal rule under a group that asked for one. */
  rule?: boolean;
}

function countItems(groups: PickerGroup[]): number {
  return groups.reduce((n, group) => n + group.items.length, 0);
}

function matches(item: PickerItem, query: string): boolean {
  return (
    item.name.toLowerCase().includes(query) ||
    item.value.toLowerCase().includes(query) ||
    (item.description ?? '').toLowerCase().includes(query)
  );
}

/**
 * One picker is open at a time: opening another replaces it. It closes on Esc,
 * a click outside, scrolling, or picking a value, and returns focus to the
 * pill that opened it. It opens below the anchor, flipping above when there
 * is no room.
 */
@Injectable({ providedIn: 'root' })
export class PickerService {
  private readonly overlay = inject(Overlay);
  private current: OverlayRef | null = null;
  private anchor: HTMLElement | null = null;

  /** Replaces any open picker. */
  open(anchor: HTMLElement, config: PickerConfig): void {
    this.close();
    const position = this.overlay
      .position()
      .flexibleConnectedTo(anchor)
      .withFlexibleDimensions(false)
      .withPush(true)
      .withPositions([
        { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 4 },
        { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -4 },
      ]);
    const ref = this.overlay.create({
      positionStrategy: position,
      hasBackdrop: true,
      backdropClass: 'cdk-overlay-transparent-backdrop',
      scrollStrategy: this.overlay.scrollStrategies.close(),
    });
    this.current = ref;
    this.anchor = anchor;
    const component = ref.attach(new ComponentPortal(PickerPanel));
    component.setInput('config', config);
    component.instance.closed.subscribe(() => this.close());
    ref.backdropClick().subscribe(() => this.close());
    ref.keydownEvents().subscribe((e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
  }

  close(): void {
    const anchor = this.anchor;
    this.current?.dispose();
    this.current = null;
    this.anchor = null;
    anchor?.focus();
  }
}

@Component({
  selector: 'app-picker-panel',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .picker-panel.embedded {
      min-width: 0;
      border: 0;
      box-shadow: none;
      padding: var(--pad-sm);
      overflow-wrap: anywhere;
    }
    .embedded .picker-row {
      min-height: 44px;
    }
  `,
  template: `
    <div
      #root
      class="picker-panel"
      [class.embedded]="embedded()"
      tabindex="-1"
      (keydown)="onKey($event)"
    >
      <div class="picker-title">{{ config().label }}</div>
      @if (config().description) {
        <div class="picker-desc">{{ config().description }}</div>
      }
      @if (filterable()) {
        <input
          #filter
          class="input picker-filter"
          type="text"
          placeholder="Filter…"
          aria-label="Filter values"
          [value]="query()"
          (input)="onQuery($any($event.target).value)"
        />
      }
      <div
        #list
        class="picker-list"
        role="listbox"
        [attr.aria-label]="config().label"
        [attr.aria-activedescendant]="activeId()"
      >
        @for (row of rows(); track row.key) {
          @if (row.heading) {
            <div class="picker-heading">{{ row.heading }}</div>
          } @else if (row.rule) {
            <div class="picker-rule" aria-hidden="true"></div>
          } @else if (row.item) {
            <button
              type="button"
              role="option"
              class="picker-row"
              [class.active]="row.index === selected()"
              [attr.id]="idFor(row)"
              [attr.aria-selected]="row.index === currentRow()"
              [title]="row.item.description ?? ''"
              (click)="pick(row.index)"
              (focus)="selected.set(row.index)"
            >
              <span class="picker-check">
                @if (row.index === currentRow()) {
                  <app-icon name="check" [size]="13" />
                }
              </span>
              <span class="grow ellipsis">{{ row.item.name }}</span>
              @if (row.item.description) {
                <span class="faint picker-item-desc">{{ row.item.description }}</span>
              }
            </button>
          }
        }
        @if (options().length === 0) {
          <div class="picker-empty">No matches</div>
        }
      </div>
    </div>
  `,
})
export class PickerPanel implements AfterViewInit {
  readonly config = input.required<PickerConfig>();
  readonly embedded = input(false);
  readonly closed = output<void>();

  readonly query = signal('');
  readonly selected = signal(0);

  private readonly root = viewChild<ElementRef<HTMLElement>>('root');
  private readonly filter = viewChild<ElementRef<HTMLInputElement>>('filter');
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');

  readonly filterable = computed(() => countItems(this.config().groups) > FILTER_THRESHOLD);

  /** The rows in display order: headings and rules interleaved with surviving values. */
  readonly rows = computed<Row[]>(() => {
    const query = this.query().trim().toLowerCase();
    const rows: Row[] = [];
    let index = 0;
    for (const group of this.config().groups) {
      const items = query ? group.items.filter((item) => matches(item, query)) : group.items;
      if (items.length === 0) continue;
      if (group.name) {
        rows.push({ key: `h:${group.name}`, heading: group.name, item: null, index: -1 });
      }
      for (const item of items) {
        rows.push({
          key: `${group.name ?? ''}:${item.value}:${index}`,
          heading: null,
          item,
          index: index++,
        });
      }
      if (group.rule) {
        rows.push({
          key: `r:${group.name ?? ''}:${index}`,
          heading: null,
          item: null,
          index: -1,
          rule: true,
        });
      }
    }
    // A rule nothing sits under does not separate anything.
    if (rows.length > 0 && rows[rows.length - 1].rule) rows.pop();
    return rows;
  });

  private readonly options = computed(() =>
    this.rows().filter((row): row is Row & { item: PickerItem } => row.item !== null),
  );

  /** The current value's row, wherever it survived the filter; -1 when absent. */
  readonly currentRow = computed(() => {
    const current = this.config().current;
    if (current == null) return -1;
    return this.options().findIndex((row) => row.item?.value === current);
  });

  readonly activeId = computed(() =>
    this.options().length === 0 ? null : `picker-opt-${this.selected()}`,
  );

  idFor(row: Row): string {
    return `picker-opt-${row.index}`;
  }

  ngAfterViewInit(): void {
    this.selected.set(Math.max(0, this.currentRow()));
    // Leave the filter available without opening the phone's keyboard on entry.
    const filter = this.embedded() ? undefined : this.filter()?.nativeElement;
    (filter ?? this.root()?.nativeElement)?.focus({ preventScroll: true });
  }

  onQuery(value: string): void {
    this.query.set(value);
    this.selected.set(0);
  }

  onKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const options = this.options();
      if (options.length === 0) return;
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      this.selected.update((i) => (i + delta + options.length) % options.length);
      this.scrollToActive();
      return;
    }
    if (event.key === 'Enter') {
      // On a focused option this also suppresses the button's native
      // activation: the cursor row is the row that is picked, either way.
      event.preventDefault();
      this.pick(this.selected());
    }
  }

  pick(index: number): void {
    const row = this.options()[index];
    if (!row) return;
    this.config().pick(row.item.value);
    this.closed.emit();
  }

  private scrollToActive(): void {
    this.list()?.nativeElement.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }
}
