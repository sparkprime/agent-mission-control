# Terminal output is parsed by a small ANSI parser, not a terminal emulator

## Context

Agents run commands and stream their output. The output contains colour and style escape sequences, and tools that draw progress bars rewrite the current line with a carriage return. The browser only displays this output; it never runs anything and never sends input to the process.

## Decision

`parseAnsi` in `src/app/ui/ansi-output.ts` handles the sequences that matter for reading output: SGR colours (the 16 basic colours, 256-colour and truecolor) and text styles, a lone `\r` as "overwrite the current line", and `\r\n` as an ordinary line break. It produces styled spans that are rendered as text in a `<pre>`. All other control sequences are dropped. Because it works on plain strings and emits only spans whose colours are `#rrggbb` strings built from numbers, no output can become markup or arbitrary CSS.

## Alternatives considered

**xterm.js.** A real terminal emulator would handle cursor addressing, screen clearing and full-screen programs. None of that is needed to read the output of a command, so a few dozen lines of parser were enough. The parser stays behind a component that takes text and nothing else, so xterm.js can replace it later without changing any caller, if real terminal emulation ever matters.
