import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { CdkTrapFocus } from '@angular/cdk/a11y';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  NavigationEnd,
  NavigationSkipped,
  NavigationSkippedCode,
  Router,
  RouterLink,
  RouterOutlet,
} from '@angular/router';
import { Icon } from '../../ui/icon';
import { Rail } from '../rail/rail';
import { TabStore } from '../../core/persistence/tab-store';
import { PageTitle } from './title';

/**
 * The rail is resizable (200–520px, also by arrow keys on its separator) and
 * collapsible. At 900px and below it becomes a full-screen panel with its own transient
 * visibility; wide layouts use this tab's stored visibility and width.
 */
@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, Rail, Icon, CdkTrapFocus],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[style.--visible-height]': 'narrow() ? visibleHeight() : null' },
  template: `
    <div class="shell" [class.rail-hidden]="!railVisible()">
      @if (narrow() || railVisible()) {
        <aside
          #railPane
          class="rail-pane"
          id="session-rail"
          [style.width.px]="narrow() ? null : railWidth()"
          [attr.role]="narrow() ? 'dialog' : null"
          [attr.tabindex]="narrow() ? -1 : null"
          [attr.aria-modal]="drawerOpen() ? 'true' : null"
          [attr.aria-label]="narrow() ? null : 'Session navigation'"
          [attr.aria-labelledby]="narrow() ? 'sessions-heading' : null"
          [cdkTrapFocus]="drawerOpen()"
          (keydown.escape)="onDrawerEscape($event)"
        >
          <div class="brand" [class.mobile-bar]="narrow()">
            @if (narrow()) {
              <button
                #hideSessions
                type="button"
                class="icon-btn"
                (click)="hideRail()"
                aria-label="Back"
                title="Back"
              >
                <app-icon name="arrowLeft" [size]="18" />
              </button>
              <h2 id="sessions-heading" class="brand-name grow">Sessions</h2>
            } @else {
              <img class="brand-mark" src="favicon.svg" alt="" width="22" height="22" />
              <span class="brand-name grow ellipsis">Mission Control</span>
            }
            <a class="icon-btn" routerLink="/settings" aria-label="Settings" title="Settings">
              <app-icon name="settings" [size]="15" />
            </a>
            @if (!narrow()) {
              <button
                type="button"
                class="icon-btn"
                (click)="hideRail()"
                aria-label="Hide sessions"
                title="Hide sessions"
              >
                <app-icon name="panel" [size]="15" />
              </button>
            }
          </div>
          <app-rail />
          @if (!narrow()) {
            <div
              class="resize-handle"
              role="separator"
              aria-orientation="vertical"
              tabindex="0"
              (keydown)="onResizeKey($event)"
              (pointerdown)="onResizeStart($event)"
            ></div>
          }
        </aside>
      }
      <main class="main-pane" [inert]="drawerOpen()">
        @if (narrow()) {
          <nav class="mobile-bar" aria-label="Mission Control">
            <img class="brand-mark" src="favicon.svg" alt="" width="22" height="22" />
            <span class="brand-name grow ellipsis">Mission Control</span>
            <button
              #showSessions
              type="button"
              class="sessions-toggle"
              aria-label="Show sessions"
              aria-haspopup="dialog"
              [attr.aria-expanded]="drawerOpen()"
              aria-controls="session-rail"
              (click)="showRail()"
            >
              <app-icon name="panel" [size]="18" /> Sessions
            </button>
            <a class="icon-btn" routerLink="/settings" aria-label="Settings" title="Settings">
              <app-icon name="settings" [size]="18" />
            </a>
          </nav>
        } @else if (!railVisible()) {
          <button
            type="button"
            class="rail-toggle icon-btn"
            (click)="showRail()"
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
        <div class="screen"><router-outlet /></div>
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
      padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom)
        env(safe-area-inset-left);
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
      flex: none;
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
    .screen {
      flex: 1 1 0;
      min-height: 0;
    }
    .shell.rail-hidden .rail-pane {
      display: none;
    }
    @media (width > 900px) {
      .shell.rail-hidden .main-pane {
        --head-inset: 82px;
      }
    }
    @media (width <= 900px) {
      :host {
        height: min(100dvh, var(--visible-height, 100dvh));
      }
      .shell {
        position: relative;
      }
      .rail-pane {
        position: absolute;
        inset: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom)
          env(safe-area-inset-left);
        min-width: 0;
        max-width: none;
        border-right: 0;
        z-index: 40;
      }
      .mobile-bar {
        display: flex;
        flex: none;
        align-items: center;
        gap: 6px;
        padding: 0 8px;
        border-bottom: 1px solid var(--border);
      }
      nav.mobile-bar {
        padding-inline-start: var(--pad-lg);
      }
      #sessions-heading {
        margin: 0;
      }
      .sessions-toggle {
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 6px;
        min-height: 44px;
        padding-inline: 8px;
        font-weight: 600;
      }
      .mobile-bar .icon-btn {
        width: 44px;
        height: 44px;
      }
    }
  `,
})
export class Shell {
  private readonly tab = inject(TabStore);
  // Instantiating `PageTitle` is its side effect: it watches the router and
  // the session state, and owns `document.title` for the tab's lifetime.
  private readonly pageTitle = inject(PageTitle);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly railPane = viewChild<ElementRef<HTMLElement>>('railPane');
  private readonly showSessions = viewChild<ElementRef<HTMLButtonElement>>('showSessions');
  private readonly hideSessions = viewChild<ElementRef<HTMLButtonElement>>('hideSessions');
  private readonly drawerVisible = signal(false);

  readonly railWidth = this.tab.railWidth;
  private readonly narrowMedia = window.matchMedia('(width <= 900px)');
  readonly narrow = signal(this.narrowMedia.matches);
  readonly drawerOpen = computed(() => this.narrow() && this.drawerVisible());
  readonly railVisible = computed(() =>
    this.narrow() ? this.drawerOpen() : this.tab.railVisible(),
  );
  readonly visibleHeight = signal<string | null>(null);

  private resizing = false;

  constructor() {
    const onBreakpoint = (event: MediaQueryListEvent) => {
      this.drawerVisible.set(false);
      this.narrow.set(event.matches);
    };
    this.narrowMedia.addEventListener('change', onBreakpoint);
    this.destroyRef.onDestroy(() => this.narrowMedia.removeEventListener('change', onBreakpoint));

    // Some mobile keyboards resize only the visual viewport. Ignore pinch zoom.
    const viewport = window.visualViewport;
    if (viewport) {
      const onViewportResize = () => {
        this.visibleHeight.set(viewport.scale === 1 ? viewport.height + 'px' : null);
      };
      onViewportResize();
      viewport.addEventListener('resize', onViewportResize);
      this.destroyRef.onDestroy(() => viewport.removeEventListener('resize', onViewportResize));
    }

    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (
        this.drawerOpen() &&
        (event instanceof NavigationEnd ||
          (event instanceof NavigationSkipped &&
            event.code === NavigationSkippedCode.IgnoredSameUrlNavigation))
      ) {
        this.hideRail();
      }
    });
  }

  showRail(): void {
    if (!this.narrow()) {
      this.tab.setRailVisible(true);
      return;
    }
    this.drawerVisible.set(true);
    afterNextRender(() => this.hideSessions()?.nativeElement.focus(), { injector: this.injector });
  }

  hideRail(): void {
    if (!this.narrow()) {
      this.tab.setRailVisible(false);
      return;
    }
    this.drawerVisible.set(false);
    afterNextRender(
      () => {
        const active = document.activeElement;
        if (active === document.body || this.railPane()?.nativeElement.contains(active)) {
          this.showSessions()?.nativeElement.focus();
        }
      },
      { injector: this.injector },
    );
  }

  onDrawerEscape(event: Event): void {
    if (!this.drawerOpen() || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    this.hideRail();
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
