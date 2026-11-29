# Markdown is parsed by marked, sanitised by DOMPurify and highlighted by Shiki's JavaScript engine

## Context

Agent output is untrusted Markdown that arrives a few tokens at a time. It has to render richly (GFM tables, task lists, highlighted code) without letting hostile markup run or load anything. The Content Security Policy in `src/index.html` is a second line of defence, and its strictness depends on what the renderer needs.

## Decision

`marked` parses GFM, and DOMPurify sanitises each rendered block. Raw HTML in the Markdown is sanitised, not rejected, and the sanitiser guarantees that nothing in it makes the browser fetch a resource: remote images wait for a click, media tags are dropped, and inline `style` keeps only colour and text-style properties, which cannot take a URL. Shiki's token colours are inline styles, which is why `style` is filtered rather than forbidden. Syntax highlighting is Shiki with its JavaScript regex engine, loading languages on demand.

While a message streams, the text is split into top-level blocks. The rendered and sanitised HTML of completed blocks is remembered by content hash, so a new chunk costs a render only for the block still growing.

## Alternatives considered

**Shiki's default WebAssembly engine.** It is the more complete regex engine, but running WebAssembly needs a `wasm-unsafe-eval` exception in `script-src`, which weakens the one directive the policy relies on. The JavaScript engine needs no exception. The price is that a grammar construct the engine cannot handle makes highlighting fail for that block, and the code falls back to plain text.
