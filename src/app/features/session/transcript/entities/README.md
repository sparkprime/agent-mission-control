# transcript/entities

One standalone component per kind of timeline entity, each taking a single entity (or request) as input and rendering it. They are leaves: `transcript.ts` picks the component and wraps it.

```
message.ts     user and agent messages, and the image thumbnail
thought.ts     collapsible thinking blocks
tool-call.ts   one tool-call row and its expandable content
requests.ts    permission cards and the elicitation form: the only entities that answer the agent
answer.ts      the green record an answered question leaves: each question next to its chosen answer
misc.ts        terminals, notices, compaction dividers, subagent cards, the unknown-entity fallback
```

Text from the agent is untrusted: it goes through `ui/markdown` or is shown as plain text, and remote images and links are never fetched or followed without a click. Where a component joins adjacent text blocks, it does so because ACP defines consecutive text blocks as one continuous text.
