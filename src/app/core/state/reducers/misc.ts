/**
 * Terminals and compactions, the two smaller entity kinds. Terminal `output`
 * is replaced by a patch and appended to by `terminalOutput`; a compaction's
 * summary accumulates from `compactionSummary` events.
 *
 * Terminals carry the same client-side timing tool calls do (`live` stamps
 * `firstSeen`, an exit observed live stamps `endedAt`), and a live event
 * clears `unconfirmedAt`: see `reducers/tool.ts` and
 * `docs/decisions/unreported-ends.md`.
 */
import type {
  CompactionEntity,
  SessionEvent,
  TerminalEntity,
  TerminalPatch,
} from '../../acp/model/types';

export function reduceTerminal(
  terminal: TerminalEntity | undefined,
  event: SessionEvent,
  live = false,
): TerminalEntity | undefined {
  if (event.t === 'terminal') {
    return applyTerminalPatch(terminal, event.id, event.patch, live);
  }
  if (event.t === 'terminalOutput') {
    const base = ensureTerminal(terminal, event.id, live);
    const next: TerminalEntity = { ...base, output: base.output + event.text };
    if (live) next.unconfirmedAt = null;
    return next;
  }
  return terminal;
}

function applyTerminalPatch(
  terminal: TerminalEntity | undefined,
  id: string,
  patch: TerminalPatch,
  live: boolean,
): TerminalEntity {
  const base = ensureTerminal(terminal, id, live);
  const next: TerminalEntity = { ...base };
  if (patch.command !== undefined) next.command = patch.command;
  if (patch.cwd !== undefined) next.cwd = patch.cwd;
  if (patch.output !== undefined) next.output = patch.output ?? '';
  if (patch.exitCode !== undefined) next.exitCode = patch.exitCode;
  if (patch.exitSignal !== undefined) next.exitSignal = patch.exitSignal;
  if (patch.exited !== undefined) next.exited = patch.exited;
  if (patch.cols !== undefined) next.cols = patch.cols;
  if (patch.rows !== undefined) next.rows = patch.rows;
  if (patch.cancellable === true) next.cancellable = true;
  if (live) {
    next.unconfirmedAt = null;
    // Duration needs both ends observed live, as on a tool call.
    if (patch.exited === true && !base.exited) next.endedAt = Date.now();
  }
  return next;
}

function ensureTerminal(
  terminal: TerminalEntity | undefined,
  id: string,
  live: boolean,
): TerminalEntity {
  return (
    terminal ?? {
      kind: 'terminal',
      id,
      command: null,
      cwd: null,
      output: '',
      exitCode: null,
      exitSignal: null,
      exited: false,
      cols: null,
      rows: null,
      cancellable: false,
      firstSeen: live ? Date.now() : null,
      unconfirmedAt: null,
      live,
    }
  );
}

export function reduceCompaction(
  compaction: CompactionEntity | undefined,
  event: SessionEvent,
): CompactionEntity | undefined {
  if (event.t === 'compaction') {
    const base: CompactionEntity = compaction ?? {
      kind: 'compaction',
      id: event.id,
      status: 'in_progress',
      summary: [],
      error: null,
    };
    const next = { ...base };
    const patch = event.patch;
    if (patch.status !== undefined) next.status = patch.status ?? 'in_progress';
    if (patch.summary !== undefined) next.summary = patch.summary ?? [];
    if (patch.error !== undefined) next.error = patch.error;
    return next;
  }
  if (event.t === 'compactionSummary') {
    const base: CompactionEntity = compaction ?? {
      kind: 'compaction',
      id: event.id,
      status: 'in_progress',
      summary: [],
      error: null,
    };
    return { ...base, summary: [...base.summary, event.content] };
  }
  return compaction;
}
