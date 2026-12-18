# Shiki highlights with its JavaScript regex engine, so the CSP needs no `wasm-unsafe-eval`

## Context

Shiki's default regex engine is WebAssembly. Instantiating WebAssembly needs `'wasm-unsafe-eval'` in `script-src`, and `script-src` is the directive the Content Security Policy in `src/index.html` leans on hardest to keep agent-supplied markup from running script. Agent output is untrusted, so the policy is as strict as the renderer allows.

## Decision

`HighlightService` (`src/app/ui/highlight.ts`) creates its highlighter with `createJavaScriptRegexEngine()`. `script-src` is `'self'` alone.

A grammar construct the JavaScript engine cannot handle makes highlighting fail for that block; `syncHighlight` catches it and the caller shows plain text.

## Alternatives considered

**Shiki's default WebAssembly engine.** It is the more complete regex engine, but it needs the `wasm-unsafe-eval` exception in `script-src`, which weakens the one directive the policy relies on. The JavaScript engine needs no exception, and its worst case is an unhighlighted block.
