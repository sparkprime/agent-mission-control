/**
 * The state of this one tab: one JSON document under a single
 * `sessionStorage` key — which rail rows are expanded, whether the rail is
 * visible and how wide it is, and which transcript blocks (thoughts, tool
 * calls) the reader has expanded. View state, not shared state: two tabs
 * of this app are two readers of the same agents, and each keeps its own
 * place. See `docs/decisions/multi-tab-persistence.md` for the split.
 *
 * `sessionStorage` is per tab: a reload of this tab keeps the document,
 * duplicating the tab copies it, and a fresh tab starts from the defaults. It
 * is never visible to another tab, so this tab is the only writer: the
 * document is written whole, with nothing to merge and no last-write race —
 * the shared document (`local-storage.ts`) is where those problems live and
 * are solved.
 *
 * Block expansion is keyed by session id and entity key, both stable across
 * replays (`core/state/reducers/timeline.ts`), so a reload re-renders the same
 * keys and the reader's open blocks open again. Entries are not pruned when a
 * session goes; a tab that reads for a long time accumulates them until the
 * quota, and a fresh tab starts clean.
 */
import { computed, Injectable, signal } from '@angular/core';

export interface RailState {
  /** Expanded connection ids. */
  connections: Record<string, boolean>;
  /** `${connectionId}\u0000${cwd}` → folder or project expanded (see `projectKey`). */
  projects: Record<string, boolean>;
  /** `${connectionId}\u0000${parentSessionId}` → subagent children expanded. */
  subagents: Record<string, boolean>;
}

export interface TabDoc {
  version: number;
  rail: RailState;
  railVisible: boolean;
  railWidth: number;
  /** `${sessionId}\u0000${entityKey}` → expanded. */
  expansions: Record<string, boolean>;
}

const TAB_KEY = 'agent-mission-control:tab:v1';
const TAB_VERSION = 1;
/** The rail's size bounds, shared with the shell's resize handlers. */
const RAIL_MIN_WIDTH = 200;
const RAIL_MAX_WIDTH = 520;
const RAIL_DEFAULT_WIDTH = 360;

@Injectable({ providedIn: 'root' })
export class TabStore {
  private readonly doc = signal<TabDoc>(this.load());
  /** Whether a coalesced expansion write is already scheduled. */
  private flushQueued = false;

  readonly rail = computed(() => this.doc().rail);
  readonly railVisible = computed(() => this.doc().railVisible);
  readonly railWidth = computed(() => this.doc().railWidth);

  /**
   * The expansion this tab last chose for a block, or `fallback` (the
   * preference) if it never touched that block.
   */
  expanded(key: string, fallback: boolean): boolean {
    return this.doc().expansions[key] ?? fallback;
  }

  /**
   * Record a block's expansion. The in-memory document updates now, so a
   * read within this task sees it; the storage write coalesces within the
   * task, because one broadcast sets every call of a session at once.
   */
  setExpanded(key: string, value: boolean): void {
    const doc = this.doc();
    this.doc.set({ ...doc, expansions: { ...doc.expansions, [key]: value } });
    if (this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      this.write();
    });
  }

  setRailVisible(visible: boolean): void {
    this.update({ railVisible: visible });
  }

  setRailWidth(width: number): void {
    this.update({ railWidth: Math.min(RAIL_MAX_WIDTH, Math.max(RAIL_MIN_WIDTH, width)) });
  }

  /** Replace part of the rail state; the rest is carried over. */
  updateRail(patch: Partial<RailState>): void {
    this.update({ rail: { ...this.doc().rail, ...patch } });
  }

  /** Replace part of the document; the rest is carried over. */
  private update(patch: Partial<Omit<TabDoc, 'version'>>): void {
    this.doc.set({ ...this.doc(), ...patch });
    this.write();
  }

  private write(): void {
    try {
      sessionStorage.setItem(TAB_KEY, JSON.stringify(this.doc()));
    } catch {
      // Storage full or unavailable: this tab still works in memory.
    }
  }

  private load(): TabDoc {
    try {
      const raw = sessionStorage.getItem(TAB_KEY);
      if (!raw) return freshTabDoc();
      return normalizeTabDoc(JSON.parse(raw) as Record<string, unknown>);
    } catch {
      return freshTabDoc();
    }
  }
}

function freshTabDoc(): TabDoc {
  return {
    version: TAB_VERSION,
    rail: { connections: {}, projects: {}, subagents: {} },
    railVisible: true,
    railWidth: RAIL_DEFAULT_WIDTH,
    expansions: {},
  };
}

function normalizeTabDoc(raw: Record<string, unknown>): TabDoc {
  const rail = objectOf(raw.rail);
  const width = raw.railWidth;
  return {
    version: TAB_VERSION,
    rail: {
      connections: booleanMap(rail.connections),
      projects: booleanMap(rail.projects),
      subagents: booleanMap(rail.subagents),
    },
    railVisible: raw.railVisible !== false,
    railWidth:
      typeof width === 'number' && width >= RAIL_MIN_WIDTH && width <= RAIL_MAX_WIDTH
        ? width
        : RAIL_DEFAULT_WIDTH,
    expansions: booleanMap(raw.expansions),
  };
}

function objectOf(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

/** Keeps only `true`/`false` values, the only ones the maps ever carry. */
function booleanMap(raw: unknown): Record<string, boolean> {
  const source = objectOf(raw);
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === true || value === false) out[key] = value;
  }
  return out;
}
