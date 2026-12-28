import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

/**
 * Inline SVG icon set: stroke icons in a 16×16 box, drawn in `currentColor`.
 * Icons are decorative (`aria-hidden`), so a button that holds only an icon
 * needs its own label.
 *
 * SECURITY: these strings are injected as trusted HTML (see `Icon.path`),
 * bypassing Angular's sanitizer, which has no SVG elements or attributes on
 * its allowlist and would strip every icon. Keep this map a static,
 * developer-authored constant — never interpolate agent output or any other
 * untrusted content into it.
 */
const ICONS: Record<string, string> = {
  chevronRight: '<path d="M6 3.5 10.5 8 6 12.5"/>',
  chevronDown: '<path d="M3.5 6 8 10.5 12.5 6"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  settings:
    '<path d="M8.15 1.33h-0.29a1.33 1.33 0 0 0-1.33 1.33v0.12a1.33 1.33 0 0 1-0.67 1.15l-0.29 0.17a1.33 1.33 0 0 1-1.33 0l-0.1-0.05a1.33 1.33 0 0 0-1.82 0.49l-0.15 0.25a1.33 1.33 0 0 0 0.49 1.82l0.1 0.07a1.33 1.33 0 0 1 0.67 1.15v0.34a1.33 1.33 0 0 1-0.67 1.16l-0.1 0.06a1.33 1.33 0 0 0-0.49 1.82l0.15 0.25a1.33 1.33 0 0 0 1.82 0.49l0.1-0.05a1.33 1.33 0 0 1 1.33 0l0.29 0.17a1.33 1.33 0 0 1 0.67 1.15V13.33a1.33 1.33 0 0 0 1.33 1.33h0.29a1.33 1.33 0 0 0 1.33-1.33v-0.12a1.33 1.33 0 0 1 0.67-1.15l0.29-0.17a1.33 1.33 0 0 1 1.33 0l0.1 0.05a1.33 1.33 0 0 0 1.82-0.49l0.15-0.25a1.33 1.33 0 0 0-0.49-1.82l-0.1-0.05a1.33 1.33 0 0 1-0.67-1.16v-0.33a1.33 1.33 0 0 1 0.67-1.15l0.1-0.06a1.33 1.33 0 0 0 0.49-1.82l-0.15-0.25a1.33 1.33 0 0 0-1.82-0.49l-0.1 0.05a1.33 1.33 0 0 0-1.33 0l-0.29-0.17a1.33 1.33 0 0 1-0.67-1.15V2.67a1.33 1.33 0 0 0-1.33-1.33z"/><circle cx="8" cy="8" r="2"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.5-3.6M13 1.5V5h-3.5"/>',
  search: '<circle cx="7" cy="7" r="4"/><path d="m10.2 10.2 3.3 3.3"/>',
  send: '<path d="M2 8 14 2 8.8 14 7.4 9.2 2 8Z"/>',
  stop: '<rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" stroke="none"/>',
  x: '<path d="m4 4 8 8M12 4l-8 8"/>',
  check: '<path d="m3 8.5 3.2 3.2L13 5"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/>',
  external:
    '<path d="M9 2.5h4.5V7M13 3 7.5 8.5M12 9.5v3A1.5 1.5 0 0 1 10.5 14h-7A1.5 1.5 0 0 1 2 12.5v-7A1.5 1.5 0 0 1 3.5 4h3"/>',
  trash:
    '<path d="M2.5 4.5h11M6.5 2.5h3M4 4.5l.7 9a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9l.7-9M6.7 7v5M9.3 7v5"/>',
  terminal: '<path d="m2.5 4 3.5 3.5L2.5 11M8 12h5.5"/>',
  file: '<path d="M9 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V6L9 2Zm0 0v4h4"/>',
  edit: '<path d="M9.7 2.9 13.1 6.3 5.4 14H2v-3.4L9.7 2.9Zm2 2 1.4-1.4a1.4 1.4 0 0 0-2-2L9.7 2.9"/>',
  read: '<path d="M2.5 3.5S4.5 2.5 8 2.5s5.5 1 5.5 1v9s-2-1-5.5-1-5.5 1-5.5 1v-9ZM8 2.5v9"/>',
  move: '<path d="M8 2v12M2 8h12M5.5 4.5 8 2l2.5 2.5M5.5 11.5 8 14l2.5-2.5M4.5 5.5 2 8l2.5 2.5M11.5 5.5 14 8l-2.5 2.5"/>',
  globe:
    '<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c2.7 2.7 2.7 8.3 0 11-2.7-2.7-2.7-8.3 0-11Z"/>',
  think: '<path d="M8 2.5a4.5 4.5 0 0 0-2.2 8.4V13h4.4v-2.1A4.5 4.5 0 0 0 8 2.5ZM6.7 14.5h2.6"/>',
  zap: '<path d="M8.5 1.5 3 9h4l-.5 5.5L12 7H8l.5-5.5Z"/>',
  folder:
    '<path d="M1.5 4.5A1.5 1.5 0 0 1 3 3h3l1.8 2H13a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5v-8Z"/>',
  more: '<circle cx="3" cy="8" r="1.3" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.3" fill="currentColor" stroke="none"/><circle cx="13" cy="8" r="1.3" fill="currentColor" stroke="none"/>',
  moreVertical:
    '<circle cx="8" cy="3" r="1.3" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.3" fill="currentColor" stroke="none"/><circle cx="8" cy="13" r="1.3" fill="currentColor" stroke="none"/>',
  info: '<circle cx="8" cy="8" r="5.5"/><path d="M8 7.2v4M8 4.8v.2"/>',
  warning: '<path d="M8 2.3 14.5 13H1.5L8 2.3ZM8 6v3.4M8 11.3v.2"/>',
  error: '<circle cx="8" cy="8" r="5.5"/><path d="m5.8 5.8 4.4 4.4M10.2 5.8l-4.4 4.4"/>',
  clock: '<circle cx="8" cy="8" r="5.5"/><path d="M8 4.8V8l2.4 1.6"/>',
  drag: '<circle cx="6" cy="4" r="1" fill="currentColor" stroke="none"/><circle cx="10" cy="4" r="1" fill="currentColor" stroke="none"/><circle cx="6" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="10" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="6" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="10" cy="12" r="1" fill="currentColor" stroke="none"/>',
  panel: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M6.5 3v10"/>',
  plug: '<path d="M9 1.5v3M6.5 1.5v3M5 4.5h5.5V8a2.75 2.75 0 0 1-5.5 0V4.5ZM8 10.8v3.7"/>',
  plugOff:
    '<path d="M9 1.5v3M6.5 1.5v3M5 4.5h5.5V8a2.75 2.75 0 0 1-5.5 0V4.5ZM8 10.8v3.7"/><path d="M2 14 14 2"/>',
  lightning: '<path d="M8.5 1.5 3 9h4l-.5 5.5L12 7H8l.5-5.5Z"/>',
  list: '<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/>',
  arrowUp: '<path d="M8 13V3M4 6.5 8 3l4 3.5"/>',
  arrowDown: '<path d="M8 3v10M4 9.5 8 13l4-3.5"/>',
  arrowLeft: '<path d="M13 8H3m3.5-4L3 8l3.5 4"/>',
  image:
    '<rect x="2" y="3" width="12" height="10" rx="1.5"/><circle cx="5.7" cy="6.5" r="1.1"/><path d="m2.8 12 3.7-3.5 2.5 2.2L11.5 8l2.3 2.2"/>',
  key: '<path d="M10.5 2a3.5 3.5 0 0 0-3.4 4.3L2 11.4V14h2.6l.8-.8v-1.4h1.4l.9-.9v-1.3h1.3l.5-.5A3.5 3.5 0 1 0 10.5 2Z"/>',
  eye: '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2"/>',
  eyeOff:
    '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2"/><path d="M2.5 13.5 13.5 2.5"/>',
  collapseAll: '<path d="M4.5 2.5 8 5.5l3.5-3M4.5 13.5 8 10.5l3.5 3M2.5 8h11"/>',
  expandAll: '<path d="M4.5 5.5 8 2.5l3.5 3M4.5 10.5 8 13.5l3.5-3M2.5 8h11"/>',
  layers: '<path d="M8 2 2 5l6 3 6-3-6-3ZM2 8.5l6 3 6-3M2 11.5l6 3 6-3"/>',
  bot: '<rect x="3" y="6" width="10" height="7.5" rx="2"/><path d="M1.5 9v2M14.5 9v2M8 6V3.2M5.5 3.2h5M5.8 9.7h.01M10.2 9.7h.01"/>',
  fork: '<circle cx="4.5" cy="3.5" r="1.75"/><circle cx="4.5" cy="12.5" r="1.75"/><circle cx="11.5" cy="3.5" r="1.75"/><path d="M4.5 5.25v5.5M11.5 5.25c0 2.75-7 2.25-7 5.5"/>',
};

/** Any string is accepted; an unknown name renders the `info` icon. */
export type IconName = keyof typeof ICONS | string;

@Component({
  selector: 'app-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg
      [attr.width]="size()"
      [attr.height]="size()"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <g [innerHTML]="path()"></g>
    </svg>
  `,
  styles: `
    :host {
      display: inline-flex;
      line-height: 0;
    }
  `,
})
export class Icon {
  private readonly sanitizer = inject(DomSanitizer);

  readonly name = input.required<IconName>();
  /** Rendered width and height in px. */
  readonly size = input(16);

  /** Trusted SVG fragment; bypasses sanitization, safe because ICONS is static. */
  readonly path = computed<SafeHtml>(() =>
    this.sanitizer.bypassSecurityTrustHtml(ICONS[this.name()] ?? ICONS.info),
  );
}
