/** Pure formatting helpers for display. They take plain values, never the state. */
import type { Cost, ToolCallEntity } from '../core/acp/model/types';

/** Compact age such as `now`, `5m`, `3h`, `2d`, `4mo`, `1y`; empty when `iso` is absent or invalid. */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const diff = Math.max(0, now - time);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo`;
  return `${Math.floor(months / 12)}y`;
}

/** Absolute local date and time, for tooltips on `relativeTime`. */
export function fullTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  return new Date(time).toLocaleString();
}

/** Seconds as `120ms`, `3.4s`, `12s` or `2m 5s`; empty when `null`. */
export function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds === undefined) return '';
  if (seconds < 1) return `${Math.round(seconds * 1000)}ms`;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}s`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A stable colour derived from `text`, so the same name always gets the same colour. */
export function colorFor(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue} 45% 55%)`;
}

/** The user-facing label for a stop reason; unknown reasons are shown as sent. */
export function stopReasonLabel(reason: string | null): string {
  switch (reason) {
    case 'end_turn':
      return 'Ended';
    case 'max_tokens':
      return 'Stopped: token limit';
    case 'max_turn_requests':
      return 'Stopped: turn limit';
    case 'refusal':
      return 'Refused';
    case 'cancelled':
      return 'Cancelled';
    case 'error':
      return 'Stopped with error';
    case null:
      return '';
    default:
      return reason;
  }
}

/**
 * A cost as a compact currency amount (`$1.13`), in the symbol the locale gives
 * the reported currency. A currency `Intl` refuses (agent input is untrusted,
 * and it demands a three-letter code) falls back to the raw amount beside it.
 */
export function formatCost(cost: Cost | null | undefined): string {
  if (!cost) return '';
  if (!/^[A-Za-z]{3}$/.test(cost.currency)) {
    return `${cost.amount.toLocaleString()} ${cost.currency}`;
  }
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: cost.currency }).format(
    cost.amount,
  );
}

/** Seconds elapsed while observed live, or null for replayed history. */
export function toolDuration(tool: ToolCallEntity): number | null {
  return observedDuration(tool.firstSeen, tool.endedAt);
}

/**
 * Seconds between two client-observed stamps — the frozen duration of an
 * entity whose end arrived live. Null when either end was never observed:
 * replayed history has neither.
 */
export function observedDuration(
  firstSeen: number | null,
  endedAt: number | null | undefined,
): number | null {
  if (endedAt === undefined || endedAt === null || firstSeen === null) return null;
  return Math.max(0, endedAt - firstSeen) / 1000;
}

/**
 * Seconds since an entity was first observed live, for the ticking display on
 * one still running: `now − firstSeen`, re-read each second from the shared
 * clock (`ui/live-clock.ts`). Null when the entity was never observed live —
 * replayed history, which has no durations to show, the same honesty
 * `toolDuration` keeps. A finished entity's duration comes from `toolDuration`,
 * not from this.
 */
export function elapsedSeconds(firstSeen: number | null, now: number): number | null {
  if (firstSeen === null) return null;
  return Math.max(0, now - firstSeen) / 1000;
}
