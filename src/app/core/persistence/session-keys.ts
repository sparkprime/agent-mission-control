/**
 * The ticket exchange's typed secrets — the Basic password, the shared Bearer key —
 * that were typed without the dialog's *remember* consent: this tab's
 * `sessionStorage`, one key per connection id. A
 * reload of the tab keeps them; a new tab, or a new browser session, starts
 * without them and asks for the key again (the connection then fails its
 * ticket request until it is re-entered in the dialog). The remembered keys
 * live in the shared document instead (`local-storage.ts`); which of the two
 * a connection uses is decided once, in `ConnectionService.saveConnection`
 * (`docs/decisions/key-storage.md`).
 *
 * `sessionStorage` is per tab and per origin, needs no merge (one writer at a
 * time in it), and gets no `storage` events. Failures (unavailable storage)
 * are ignored: the connection simply has no key until the next save.
 */

const KEY = 'agent-mission-control:keys:v1';

function load(): Record<string, string> {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [id, key] of Object.entries(parsed)) {
      if (typeof key === 'string' && key) out[id] = key;
    }
    return out;
  } catch {
    return {};
  }
}

function save(keys: Record<string, string>): void {
  try {
    if (Object.keys(keys).length === 0) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, JSON.stringify(keys));
  } catch {
    // Storage unavailable: this tab's keys are lost; nothing else changes.
  }
}

/** This tab's key for a connection, if it has one. */
export function sessionKeyFor(connectionId: string): string | null {
  return load()[connectionId] ?? null;
}

/** Keep a connection's key in this tab (not remembered into the shared document). */
export function setSessionKey(connectionId: string, key: string): void {
  const keys = load();
  keys[connectionId] = key;
  save(keys);
}

/** Forget a connection's key in this tab (it was remembered, cleared, or replaced). */
export function clearSessionKey(connectionId: string): void {
  const keys = load();
  if (!(connectionId in keys)) return;
  delete keys[connectionId];
  save(keys);
}
