/**
 * Messages of every role (user, agent, thought). `content` replaces the whole
 * array and `append` adds blocks to it. A reduced message is `streaming`;
 * `SessionModel` clears that when the turn ends or a newer entity supersedes it.
 */
import type { MessageEntity, SessionEvent } from '../../acp/model/types';

export function reduceMessage(
  message: MessageEntity | undefined,
  event: SessionEvent,
): MessageEntity | undefined {
  if (event.t !== 'message') return message;
  const base: MessageEntity = message ?? {
    kind: 'message',
    role: event.role,
    id: event.id,
    content: [],
    local: false,
    queued: false,
    streaming: true,
  };
  if (message && message.role !== event.role) {
    // Same id in a different role namespace is a different message; treat
    // the arriving event as authoritative for its own namespace.
    return message;
  }
  let content = base.content;
  if (event.content !== undefined) {
    content = event.content;
  } else if (event.append) {
    content = base.content.concat(event.append);
  }
  return { ...base, content, streaming: true };
}
