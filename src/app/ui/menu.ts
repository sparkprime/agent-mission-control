import {
  Component,
  inject,
  input,
  output,
  ChangeDetectionStrategy,
  Injectable,
} from '@angular/core';
import { Overlay, OverlayRef } from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import { ESCAPE } from '@angular/cdk/keycodes';
import { Icon } from './icon';

/**
 * A small anchored menu on the CDK overlay: `MenuService.open` shows a list
 * of `MenuItem`s under an element. Choosing an item runs its action and
 * closes the menu. It does not move focus into the panel or add arrow-key
 * navigation.
 */

/** A row of the menu. `heading` and `separator` rows are not selectable. */
export interface MenuItem {
  label?: string;
  icon?: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: true;
  heading?: string;
  action?: () => void;
}

/**
 * One menu is open at a time: opening another replaces it. It closes on Esc,
 * a click outside, scrolling, or choosing an item. It opens below the anchor,
 * flipping above when there is no room.
 */
@Injectable({ providedIn: 'root' })
export class MenuService {
  private readonly overlay = inject(Overlay);
  private current: OverlayRef | null = null;

  /** Replaces any open menu. */
  open(anchor: HTMLElement, items: MenuItem[]): void {
    this.close();
    const position = this.overlay
      .position()
      .flexibleConnectedTo(anchor)
      .withFlexibleDimensions(false)
      .withPush(true)
      .withPositions([
        { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 4 },
        { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -4 },
        { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 4 },
      ]);
    const ref = this.overlay.create({
      positionStrategy: position,
      hasBackdrop: true,
      backdropClass: 'cdk-overlay-transparent-backdrop',
      scrollStrategy: this.overlay.scrollStrategies.close(),
    });
    this.current = ref;
    const portal = new ComponentPortal(MenuPanel);
    const component = ref.attach(portal);
    component.setInput('items', items);
    component.instance.closed.subscribe(() => this.close());
    ref.backdropClick().subscribe(() => this.close());
    ref.keydownEvents().subscribe((e) => {
      if (e.keyCode === ESCAPE) this.close();
    });
  }

  close(): void {
    this.current?.dispose();
    this.current = null;
  }
}

@Component({
  selector: 'app-menu-panel',
  imports: [Icon],
  template: `
    <div class="menu-panel" role="menu">
      @for (item of items(); track $index) {
        @if (item.heading) {
          <div class="menu-label">{{ item.heading }}</div>
        } @else if (item.separator) {
          <div class="menu-sep"></div>
        } @else {
          <button
            type="button"
            role="menuitem"
            class="menu-item"
            [class.danger]="item.danger"
            [disabled]="item.disabled"
            (click)="select(item)"
          >
            @if (item.icon) {
              <app-icon [name]="item.icon" [size]="14" />
            }
            <span class="grow ellipsis">{{ item.label }}</span>
            @if (item.hint) {
              <span class="faint">{{ item.hint }}</span>
            }
          </button>
        }
      }
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class MenuPanel {
  readonly items = input<MenuItem[]>([]);
  readonly closed = output<void>();

  select(item: MenuItem): void {
    if (item.disabled) return;
    item.action?.();
    this.closed.emit();
  }
}
