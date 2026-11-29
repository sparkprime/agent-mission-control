/**
 * Terminals and compactions, the two smaller entity kinds. Terminal `output`
 * is replaced by a patch and appended to by `terminalOutput`; a compaction's
 * summary accumulates from `compactionSummary` events.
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
): TerminalEntity | undefined {
  if (event.t === 'terminal') {
    return applyTerminalPatch(terminal, event.id, event.patch);
  }
  if (event.t === 'terminalOutput') {
    const base = ensureTerminal(terminal, event.id);
    return { ...base, output: base.output + event.text };
  }
  return terminal;
}

function applyTerminalPatch(
  terminal: TerminalEntity | undefined,
  id: string,
  patch: TerminalPatch,
): TerminalEntity {
  const base = ensureTerminal(terminal, id);
  const next = { ...base };
  if (patch.command !== undefined) next.command = patch.command;
  if (patch.cwd !== undefined) next.cwd = patch.cwd;
  if (patch.output !== undefined) next.output = patch.output ?? '';
  if (patch.exited !== undefined) next.exited = patch.exited;
  if (patch.exitCode !== undefined) next.exitCode = patch.exitCode;
  if (patch.exitSignal !== undefined) next.exitSignal = patch.exitSignal;
  if (patch.cols !== undefined) next.cols = patch.cols;
  if (patch.rows !== undefined) next.rows = patch.rows;
  if (patch.cancellable === true) next.cancellable = true;
  return next;
}

function ensureTerminal(terminal: TerminalEntity | undefined, id: string): TerminalEntity {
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
