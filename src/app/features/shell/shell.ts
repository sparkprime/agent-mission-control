import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { Icon } from '../../ui/icon';
import { Rail } from '../rail/rail';
import { TabStore } from '../../core/persistence/tab-store';
import { PageTitle } from './title';

/**
 * The rail is resizable (200–520px, also by arrow keys on its separator) and
 * collapsible. Below 900px it becomes a fixed drawer over the main pane with a
 * backdrop; it closes only through the backdrop or the toggle, not on
 * navigation. Visibility and width are this tab's, in the tab store
 * (`core/persistence/tab-store.ts`): a reload keeps them, a fresh tab starts
 * from the defaults.
 */
@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, Rail, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="shell" [class.rail-hidden]="!railVisible()" [class.narrow]="narrow()">
      @if (railVisible()) {
        <aside class="rail-pane" [style.width.px]="narrow() ? null : railWidth()">
          <div class="brand">
            <img class="brand-mark" src="favicon.svg" alt="" width="22" height="22" />
            <span class="brand-name grow ellipsis">Mission Control</span>
            <a class="icon-btn" routerLink="/settings" aria-label="Settings" title="Settings">
              <app-icon name="settings" [size]="15" />
            </a>
            <button
              type="button"
              class="icon-btn"
              (click)="toggleRail()"
              aria-label="Hide sessions"
              title="Hide sessions"
            >
              <app-icon name="panel" [size]="15" />
            </button>
          </div>
          <app-rail />
          <div
            #resizeHandle
            class="resize-handle"
            role="separator"
            aria-orientation="vertical"
            tabindex="0"
            (keydown)="onResizeKey($event)"
            (pointerdown)="onResizeStart($event)"
          ></div>
        </aside>
      }
      @if (narrow() && railVisible()) {
        <!-- A backdrop is a pointer-only convenience: keyboard users hide the rail
             via the "Hide sessions" button inside it. -->
        <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
        <div class="drawer-backdrop" (click)="hideRail()"></div>
      }
      <main class="main-pane">
        @if (!railVisible()) {
          <button
            type="button"
            class="rail-toggle icon-btn"
            (click)="toggleRail()"
            aria-label="Show sessions"
            title="Show sessions"
          >
            <app-icon name="panel" [size]="15" />
          </button>
          <a
            class="settings-toggle icon-btn"
            routerLink="/settings"
            aria-label="Settings"
            title="Settings"
          >
            <app-icon name="settings" [size]="15" />
          </a>
        }
        <router-outlet />
      </main>
    </div>
  `,
  styles: `
    :host {
      display: block;
      height: 100%;
      overflow: hidden;
    }
    .shell {
      display: flex;
      height: 100%;
      min-height: 0;
    }
    .rail-pane {
      position: relative;
      flex: none;
      min-width: 200px;
      max-width: 520px;
      display: flex;
      flex-direction: column;
      border-right: 1px solid var(--border);
      background: var(--bg-rail);
    }
    .brand {
      flex: none;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 8px 8px 14px;
      border-bottom: 1px solid var(--border);
    }
    .brand-mark {
      display: block;
      border-radius: 6px;
    }
    .brand-name {
      font-weight: 650;
      font-size: 14px;
      letter-spacing: -0.01em;
    }
    .rail-toggle {
      position: absolute;
      top: 8px;
      left: 10px;
      z-index: 6;
    }
    .settings-toggle {
      position: absolute;
      top: 8px;
      left: 44px;
      z-index: 6;
    }
    .resize-handle {
      position: absolute;
      top: 0;
      right: -3px;
      width: 6px;
      height: 100%;
      cursor: col-resize;
      z-index: 5;
    }
    .main-pane {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      flex-direction: column;
      height: 100%;
      position: relative;
      background: var(--bg);
    }
    .shell.rail-hidden .rail-pane {
      display: none;
    }
    .shell.rail-hidden .main-pane {
      --head-inset: 82px;
    }

    @media (max-width: 900px) {
      .shell.narrow {
        position: relative;
      }
      .rail-pane {
        position: fixed;
        left: 0;
        top: 0;
        bottom: 0;
        width: min(88vw, 340px) !important;
        z-index: 40;
        box-shadow: var(--shadow);
      }
      .resize-handle {
        display: none;
      }
      .drawer-backdrop {
        position: fixed;
        inset: 0;
        background: rgb(0 0 0 / 0.35);
        z-index: 30;
      }
    }
  `,
})
export class Shell {
  private readonly tab = inject(TabStore);
  // Instantiating `PageTitle` is its side effect: it watches the router and
  // the session state, and owns `document.title` for the tab's lifetime.
  private readonly pageTitle = inject(PageTitle);
  private readonly resizeHandle = viewChild<ElementRef<HTMLElement>>('resizeHandle');

  readonly railVisible = this.tab.railVisible;
  readonly railWidth = this.tab.railWidth;
  readonly narrow = signal(typeof window !== 'undefined' && window.innerWidth <= 900);

  private resizing = false;

  constructor() {
    if (typeof window !== 'undefined') {
      const media = window.matchMedia('(max-width: 900px)');
      this.narrow.set(media.matches);
      media.addEventListener('change', (e) => this.narrow.set(e.matches));
    }
  }

  toggleRail(): void {
    this.tab.setRailVisible(!this.railVisible());
  }

  hideRail(): void {
    this.tab.setRailVisible(false);
  }

  onResizeStart(event: PointerEvent): void {
    event.preventDefault();
    this.resizing = true;
    const startX = event.clientX;
    const startWidth = this.railWidth();
    const onMove = (e: PointerEvent) => {
      if (!this.resizing) return;
      this.tab.setRailWidth(startWidth + e.clientX - startX);
    };
    const onUp = () => {
      this.resizing = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  onResizeKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowLeft') this.tab.setRailWidth(this.railWidth() - 24);
    if (event.key === 'ArrowRight') this.tab.setRailWidth(this.railWidth() + 24);
  }
}
