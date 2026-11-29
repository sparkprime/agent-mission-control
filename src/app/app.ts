import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Shell } from './features/shell/shell';
import { PersistenceStore } from './core/persistence/local-storage';
import { HighlightService } from './ui/highlight';

/** The root component: applies the stored theme and density, then hosts the shell. */
@Component({
  selector: 'app-root',
  imports: [Shell],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-shell />`,
})
export class App {
  private readonly persistence = inject(PersistenceStore);
  private readonly highlight = inject(HighlightService);

  constructor() {
    const prefs = this.prefs();
    if (typeof document !== 'undefined') {
      if (prefs.theme === 'light' || prefs.theme === 'dark') {
        document.documentElement.setAttribute('data-theme', prefs.theme);
      }
      if (prefs.density === 'compact') {
        document.documentElement.setAttribute('data-density', 'compact');
      }
      const media = window.matchMedia('(prefers-color-scheme: dark)');
      const syncHighlight = () => {
        const dark =
          prefs.theme === 'dark' ||
          (prefs.theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
        this.highlight.setTheme(dark);
      };
      syncHighlight();
      media.addEventListener('change', () => {
        const current = this.prefs().theme;
        if (current === 'system') this.highlight.setTheme(media.matches);
      });
    }
  }

  private prefs() {
    return this.persistence.prefs();
  }
}
