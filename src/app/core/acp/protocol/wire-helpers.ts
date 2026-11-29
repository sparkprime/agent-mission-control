/**
 * Defensive readers for wire payloads. Adapters never assume a shape: they
 * read each field through these, take a default when it is missing or the
 * wrong type, and carry on, so a malformed or unfamiliar update degrades
 * instead of throwing inside a notification handler.
 */
import type { AuthMethod } from '../model/types';

/** Any wire object. */
export type W = Record<string, unknown>;

export function asObject(value: unknown): W | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as W;
  }
  return null;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * Methods without an `id` are dropped. A method that carries `args` is a
 * terminal-style one: the client does not know the agent's executable, so
 * `command.command` is a placeholder and only `args` is meaningful. A browser
 * cannot run such a method.
 */
export function normalizeAuthMethods(raw: unknown): AuthMethod[] {
  return asArray(raw)
    .map((entry): AuthMethod | null => {
      const m = asObject(entry);
      if (!m) return null;
      return {
        id: asString(m.id) ?? '',
        type: asString(m.type) ?? 'agent',
        name: asString(m.name) ?? asString(m.id) ?? 'Unknown method',
        description: asString(m.description),
        command: Array.isArray(m.args) ? { command: '<agent invocation>', args: m.args } : null,
        raw: m,
      } satisfies AuthMethod;
    })
    .filter((m): m is AuthMethod => m !== null && m.id !== '');
}
