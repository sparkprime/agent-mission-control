import type { ContentBlock, ToolCallContent } from '../core/acp/model/types';

/**
 * ACP's rule for text content: "Adjacent text blocks form one continuous
 * text. Clients SHOULD join them without a separator before rendering. This
 * applies wherever text blocks appear, including in user and Agent
 * messages, thoughts, tool-call content, and compaction summaries."
 *
 * A streamed message arrives as many chunk blocks whose boundaries are
 * arbitrary — mid word, mid emphasis, inside a code fence — so a view that
 * renders each block as its own document shows raw fragments that only a
 * reload (which replays whole messages) fixes. These helpers turn a block
 * list into runs: spans of adjacent text joined with no separator, with
 * every non-text block kept in place, breaking the run. The model keeps
 * exactly what the agent sent (the agent is the source of truth); only
 * the rendering joins.
 */

export type TextRun = { kind: 'text'; text: string } | { kind: 'block'; block: ContentBlock };

export function textRuns(blocks: readonly ContentBlock[]): TextRun[] {
  const runs: TextRun[] = [];
  let acc: string | null = null;
  for (const block of blocks) {
    const text = textOf(block);
    if (text !== null) {
      acc = acc === null ? text : acc + text;
      continue;
    }
    if (acc !== null) {
      runs.push({ kind: 'text', text: acc });
      acc = null;
    }
    runs.push({ kind: 'block', block });
  }
  if (acc !== null) runs.push({ kind: 'text', text: acc });
  return runs;
}

/** A text block's text, or null for any other (or malformed) block. */
function textOf(block: ContentBlock): string | null {
  if (block.type !== 'text') return null;
  const text = (block as { text?: unknown }).text ?? '';
  return typeof text === 'string' ? text : String(text);
}

export type ToolContentRun =
  { kind: 'text'; text: string } | { kind: 'item'; item: ToolCallContent };

/**
 * Tool-call content items wrap content blocks (`{type: 'content',
 * content: …}`); adjacent wrapped text joins the same way. Any other item
 * (diff, terminal, session, media) keeps its place and breaks the run.
 */
export function toolContentRuns(items: readonly ToolCallContent[]): ToolContentRun[] {
  const runs: ToolContentRun[] = [];
  let acc: string | null = null;
  for (const item of items) {
    const text = itemText(item);
    if (text !== null) {
      acc = acc === null ? text : acc + text;
      continue;
    }
    if (acc !== null) {
      runs.push({ kind: 'text', text: acc });
      acc = null;
    }
    runs.push({ kind: 'item', item });
  }
  if (acc !== null) runs.push({ kind: 'text', text: acc });
  return runs;
}

/** A wrapped text block's text, or null for any other item. */
function itemText(item: ToolCallContent): string | null {
  if (item.type !== 'content') return null;
  const content = (item as { content?: unknown }).content as
    { type?: unknown; text?: unknown } | null | undefined;
  if (!content || content.type !== 'text') return null;
  const text = content.text ?? '';
  return typeof text === 'string' ? text : String(text);
}
