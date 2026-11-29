import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { diffLines, type Change } from 'diff';
import type { FileChange } from '../core/acp/model/types';
import { Icon } from './icon';

/**
 * Renders file changes as unified or split diffs: operation badge, path,
 * `+N −M` counts and line numbers. Both input shapes are reduced to the same
 * `DiffRow` list. Before/after text (`FileChange.oldText`/`newText`, as v1
 * agents send) is diffed here by line with the `diff` package; git patch text
 * (`patchText`, as v2 sends) is parsed by `parseGitPatch`, and wins when it
 * yields any file. Text is only ever interpolated, never parsed as markup.
 *
 * Not implemented: syntax highlighting, folding of unchanged context (a
 * before/after diff shows the whole file), and per-file collapse (one toggle
 * covers every file in the view). A change carrying neither oldText nor
 * newText and no patch produces no file at all.
 */

export interface DiffRow {
  type: 'add' | 'del' | 'ctx' | 'hunk';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface ParsedDiff {
  path: string;
  oldPath?: string;
  rows: DiffRow[];
  additions: number;
  deletions: number;
  operation: string;
}

/** Rows for one change: a whole-file line diff, so unchanged lines are all `ctx` and there are no `hunk` rows. */
function diffFileChanges(change: FileChange): DiffRow[] {
  const oldText = change.oldText ?? '';
  const newText = change.newText ?? '';
  const changes: Change[] = diffLines(oldText, newText);
  const rows: DiffRow[] = [];
  let oldLine = 1;
  let newLine = 1;
  for (const part of changes) {
    const lines = part.value.replace(/\n$/, '').split('\n');
    for (const line of lines) {
      if (part.added) {
        rows.push({ type: 'add', oldLine: null, newLine: newLine++, text: line });
      } else if (part.removed) {
        rows.push({ type: 'del', oldLine: oldLine++, newLine: null, text: line });
      } else {
        rows.push({ type: 'ctx', oldLine: oldLine++, newLine: newLine++, text: line });
      }
    }
  }
  return rows;
}

/**
 * Parse git patch text into one `ParsedDiff` per `diff --git` section (or a
 * single file named `fallbackPath` if the text has none). Only hunks are
 * read: `operation` is always `modify`, and `oldPath` is the `a/` side
 * with its prefix.
 */
function parseGitPatch(patch: string, fallbackPath: string): ParsedDiff[] {
  const files: ParsedDiff[] = [];
  let current: ParsedDiff | null = null;
  let oldLine = 0;
  let newLine = 0;

  const startFile = (path: string, oldPath?: string) => {
    current = { path, oldPath, rows: [], additions: 0, deletions: 0, operation: 'modify' };
    files.push(current);
  };

  for (const rawLine of patch.split('\n')) {
    if (rawLine.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(rawLine);
      startFile(m ? m[2] : fallbackPath, m ? `a/${m[1]}` : undefined);
      continue;
    }
    if (rawLine.startsWith('--- ') || rawLine.startsWith('+++ ')) continue;
    if (!current) startFile(fallbackPath);
    if (rawLine.startsWith('@@')) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(rawLine);
      oldLine = m ? Number(m[1]) : 1;
      newLine = m ? Number(m[2]) : 1;
      current!.rows.push({ type: 'hunk', oldLine: null, newLine: null, text: rawLine });
      continue;
    }
    if (rawLine.startsWith('+')) {
      current!.rows.push({
        type: 'add',
        oldLine: null,
        newLine: newLine++,
        text: rawLine.slice(1),
      });
      current!.additions += 1;
    } else if (rawLine.startsWith('-')) {
      current!.rows.push({
        type: 'del',
        oldLine: oldLine++,
        newLine: null,
        text: rawLine.slice(1),
      });
      current!.deletions += 1;
    } else if (rawLine.startsWith(' ') || rawLine === '') {
      current!.rows.push({
        type: 'ctx',
        oldLine: oldLine++,
        newLine: newLine++,
        text: rawLine.slice(1),
      });
    }
  }
  return files;
}

/** The `ParsedDiff` for one change, with `operation` and paths passed through. */
function buildFileDiff(change: FileChange): ParsedDiff {
  const rows = diffFileChanges(change);
  return {
    path: change.path,
    oldPath: change.oldPath,
    rows,
    additions: rows.filter((r) => r.type === 'add').length,
    deletions: rows.filter((r) => r.type === 'del').length,
    operation: change.operation,
  };
}

@Component({
  selector: 'app-diff-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    @for (file of files(); track file.path + $index) {
      <div class="diff-file">
        <div class="diff-head">
          @switch (file.operation) {
            @case ('add') {
              <span class="badge ok">new</span>
            }
            @case ('delete') {
              <span class="badge danger">deleted</span>
            }
            @case ('move') {
              <span class="badge muted">moved</span>
            }
            @case ('copy') {
              <span class="badge muted">copied</span>
            }
            @default {
              <span class="badge muted">{{ file.operation }}</span>
            }
          }
          <span class="mono ellipsis grow" [title]="file.path">{{ shortPath(file.path) }}</span>
          <span class="diff-stats">
            @if (file.additions) {
              <span class="add-count">+{{ file.additions }}</span>
            }
            @if (file.deletions) {
              <span class="del-count">−{{ file.deletions }}</span>
            }
          </span>
          <button
            type="button"
            class="icon-btn"
            (click)="collapsed.set(!collapsed())"
            [attr.aria-expanded]="!collapsed()"
          >
            <app-icon [name]="collapsed() ? 'chevronRight' : 'chevronDown'" [size]="12" />
          </button>
        </div>
        @if (!collapsed()) {
          <div class="diff-body">
            @if (split()) {
              <table class="diff-table diff-split">
                @for (row of rowsFor(file); track $index) {
                  @if (row.type === 'hunk') {
                    <tr class="hunk">
                      <td class="ln"></td>
                      <td></td>
                      <td class="ln"></td>
                      <td>{{ row.text }}</td>
                    </tr>
                  } @else {
                    <tr [class]="row.type">
                      <td class="ln">{{ row.oldLine ?? '' }}</td>
                      <td class="old">
                        {{ row.type === 'del' ? row.text : row.type === 'ctx' ? row.text : '' }}
                      </td>
                      <td class="ln">{{ row.newLine ?? '' }}</td>
                      <td class="new">
                        {{ row.type === 'add' ? row.text : row.type === 'ctx' ? row.text : '' }}
                      </td>
                    </tr>
                  }
                }
              </table>
            } @else {
              <table class="diff-table">
                @for (row of rowsFor(file); track $index) {
                  @switch (row.type) {
                    @case ('hunk') {
                      <tr class="hunk">
                        <td class="ln"></td>
                        <td class="ln"></td>
                        <td>{{ row.text }}</td>
                      </tr>
                    }
                    @default {
                      <tr [class]="row.type">
                        <td class="ln">{{ row.oldLine ?? '' }}</td>
                        <td class="ln">{{ row.newLine ?? '' }}</td>
                        <td>{{ prefix(row.type) }}{{ row.text }}</td>
                      </tr>
                    }
                  }
                }
              </table>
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
    .diff-file {
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      overflow: hidden;
      margin-bottom: var(--pad-sm);
    }
    .diff-head {
      display: flex;
      align-items: center;
      gap: var(--pad-sm);
      padding: 3px 8px;
      background: var(--bg-inset);
    }
    .diff-stats {
      font-family: var(--font-mono);
      font-size: 11px;
      flex: none;
    }
    .add-count {
      color: var(--ok);
    }
    .del-count {
      color: var(--danger);
    }
    .diff-body {
      overflow-x: auto;
    }
    .diff-split td.old {
      width: 40%;
      white-space: pre-wrap;
    }
    .diff-split td.new {
      width: 40%;
      white-space: pre-wrap;
    }
  `,
})
export class DiffView {
  /** Before/after changes; the first one's path also names a patch that has no `diff --git` header. */
  readonly changes = input.required<FileChange[]>();
  /** Preferred over `changes` when it parses to at least one file. */
  readonly patchText = input<string | undefined>(undefined);
  /** Side-by-side instead of unified. */
  readonly split = input(false);
  readonly collapsed = signal(false);

  readonly files = computed<ParsedDiff[]>(() => {
    const patchText = this.patchText();
    if (patchText) {
      const parsed = parseGitPatch(patchText, this.changes()[0]?.path ?? 'unknown');
      if (parsed.length > 0) return parsed;
    }
    return this.changes()
      .filter((c) => c.oldText !== undefined || c.newText !== undefined)
      .map(buildFileDiff);
  });

  rowsFor(file: ParsedDiff): DiffRow[] {
    return file.rows;
  }

  prefix(type: DiffRow['type']): string {
    if (type === 'add') return '+';
    if (type === 'del') return '−';
    return ' ';
  }

  shortPath(path: string): string {
    const parts = path.split(/[\\/]/);
    return parts.slice(-2).join('/');
  }
}
