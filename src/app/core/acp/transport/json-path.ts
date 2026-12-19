/**
 * The value at a dotted path through a JSON answer's plain objects
 * (`data.accessToken`); undefined when the path leaves the body. The one
 * reader of the paths a connection configures for the answers it parses: the
 * token endpoint's token and lifetime (`token-endpoint.ts`) and the ticket
 * endpoint's ticket (`ticket-transport.ts`).
 */
export function readJsonPath(body: unknown, path: string): unknown {
  let current: unknown = body;
  for (const key of path.split('.')) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}
