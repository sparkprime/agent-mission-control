import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * Display-only rendering of terminal output: `parseAnsi` turns text into
 * styled spans and `app-ansi-output` shows them in a `<pre>`. Spans are
 * interpolated as text, and every colour is a `#rrggbb` string built from
 * numbers (the fixed palettes below, or clamped channel values), so nothing in
 * the output can become markup or arbitrary CSS.
 *
 * The input is already decoded text: the protocol layer decodes the byte
 * stream, so a chunk that splits a UTF-8 character never reaches here (see the
 * v2 adapter). The parser keeps no state between calls; the component
 * re-parses the whole accumulated output on every change. Collapsing very long
 * output to its tail is the caller's job.
 *
 * Understood: SGR bold, dim, italic, underline (and their resets), the 16
 * basic foreground and background colours, the 256-colour (`38;5;n`) and
 * truecolor (`38;2;r;g;b`) forms of both, and a lone `\r` as "overwrite the
 * current line", which is how progress bars end up showing only their final
 * state. `\r\n` is an ordinary line break. Other escape sequences and control
 * characters are dropped. The output is only displayed, never sent input, so
 * a small SGR parser is enough and a terminal emulator such as xterm.js
 * (cursor addressing, screen clearing, full-screen programs) is not needed.
 */

export interface AnsiSpan {
  text: string;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  fg: string | null;
  bg: string | null;
}

const FG_COLORS: Record<number, string> = {
  30: '#5b6470',
  31: '#d05850',
  32: '#379a53',
  33: '#b7812f',
  34: '#4880cf',
  35: '#b065c0',
  36: '#3d9ea5',
  37: '#909aa6',
  90: '#7d8794',
  91: '#e5736b',
  92: '#5cbf78',
  93: '#d3a045',
  94: '#6b9bed',
  95: '#c67fd6',
  96: '#4fb8bf',
  97: '#c4ccd6',
};
const BG_COLORS: Record<number, string> = {
  40: '#3a414b',
  41: '#6e302c',
  42: '#28553a',
  43: '#5c4620',
  44: '#2b4569',
  45: '#52335c',
  46: '#21555a',
  47: '#454c55',
  100: '#565f6b',
  101: '#7c413d',
  102: '#4a7d5d',
  103: '#7d6236',
  104: '#4d62b1',
  105: '#6d5177',
  106: '#44767c',
  107: '#616a75',
};

interface TextStyle {
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  fg: string | null;
  bg: string | null;
}

function parseAnsi(input: string): AnsiSpan[] {
  let style: TextStyle = { ...DEFAULT_STYLE };
  const lines: { text: string; style: TextStyle }[][] = [[]];
  let current: { text: string; style: TextStyle } | null = null;

  const pushText = (text: string) => {
    if (text === '') return;
    if (!current || !sameStyle(current.style, style)) {
      current = { text, style: { ...style } };
      lines[lines.length - 1].push(current);
    } else {
      current.text += text;
    }
  };

  let i = 0;
  let printable = '';
  const flush = () => {
    pushText(printable);
    printable = '';
  };

  while (i < input.length) {
    const ch = input[i];
    if (ch.charCodeAt(0) === 27 && input[i + 1] === '[') {
      flush();
      const m = /^\[([0-9;?]*)([A-Za-z])/.exec(input.slice(i + 1));
      if (m) {
        if (m[2] === 'm') applySgr(m[1]);
        i += 1 + m[0].length;
        continue;
      }
      // Incomplete or unknown CSI: drop the introducer.
      i += 2;
      continue;
    }
    if (ch === '\r') {
      if (input[i + 1] === '\n') {
        // CRLF is a line break, not an overwrite.
        i += 1;
        continue;
      }
      // Overwrite the current line (progress bars).
      flush();
      lines[lines.length - 1] = [];
      current = null;
      i += 1;
      continue;
    }
    if (ch === '\n') {
      flush();
      lines.push([]);
      current = null;
      i += 1;
      continue;
    }
    // Other control characters (BEL, ...) are dropped.
    if (ch >= ' ') printable += ch;
    i += 1;
  }
  flush();

  // A line break belongs to the line it ends, and a blank line is only its
  // break: it still gets a span, or it would vanish from the output.
  const spans: AnsiSpan[] = [];
  for (let li = 0; li < lines.length; li++) {
    const segments = lines[li];
    const isLastLine = li === lines.length - 1;
    segments.forEach((segment, si) => {
      const ends = !isLastLine && si === segments.length - 1;
      spans.push({ ...segment.style, text: ends ? segment.text + '\n' : segment.text });
    });
    if (!isLastLine && segments.length === 0) {
      spans.push({ ...DEFAULT_STYLE, text: '\n' });
    }
  }
  return spans;

  function applySgr(params: string): void {
    if (params === '' || params === '?') {
      style = { ...DEFAULT_STYLE };
      return;
    }
    const codes = params.split(';').map((raw) => (raw === '' ? 0 : Number(raw)));
    for (let k = 0; k < codes.length; k++) {
      const code = codes[k];
      if (Number.isNaN(code)) continue;
      if (code === 38 || code === 48) {
        // Extended colour: `5;n` or `2;r;g;b`. Its parameters belong to it,
        // so they are consumed here and never read as codes of their own.
        const color = readExtendedColor(codes, k + 1, code === 48);
        k += color.consumed;
        if (color.value) {
          if (code === 38) style.fg = color.value;
          else style.bg = color.value;
        }
        continue;
      }
      switch (code) {
        case 0:
          style = { ...DEFAULT_STYLE };
          break;
        case 1:
          style.bold = true;
          break;
        case 2:
          style.dim = true;
          break;
        case 3:
          style.italic = true;
          break;
        case 4:
          style.underline = true;
          break;
        case 22:
          style.bold = false;
          style.dim = false;
          break;
        case 23:
          style.italic = false;
          break;
        case 24:
          style.underline = false;
          break;
        case 39:
          style.fg = null;
          break;
        case 49:
          style.bg = null;
          break;
        default:
          if (FG_COLORS[code]) style.fg = FG_COLORS[code];
          else if (BG_COLORS[code]) style.bg = BG_COLORS[code];
          break;
      }
    }
  }
}

const DEFAULT_STYLE: TextStyle = {
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  fg: null,
  bg: null,
};

/**
 * The colour named by the parameters after a `38` or `48`, and how many of
 * them it used. An unknown or truncated form consumes what is there and
 * yields no colour.
 */
function readExtendedColor(
  codes: number[],
  from: number,
  background: boolean,
): { value: string | null; consumed: number } {
  const mode = codes[from];
  if (mode === 5) {
    const index = codes[from + 1];
    if (index === undefined) return { value: null, consumed: codes.length - from };
    return { value: paletteColor(index, background), consumed: 2 };
  }
  if (mode === 2) {
    const channels = codes.slice(from + 1, from + 4);
    if (channels.length < 3) return { value: null, consumed: codes.length - from };
    return { value: rgbHex(channels), consumed: 4 };
  }
  return { value: null, consumed: mode === undefined ? 0 : 1 };
}

/** An xterm 256-colour index as a colour: 0-15 are the basic palettes, then a 6x6x6 cube and a grey ramp. */
function paletteColor(index: number, background: boolean): string | null {
  if (!Number.isInteger(index) || index < 0 || index > 255) return null;
  if (index < 16) {
    const code = index < 8 ? index + 30 : index - 8 + 90;
    return background ? BG_COLORS[code + 10] : FG_COLORS[code];
  }
  if (index < 232) {
    const n = index - 16;
    const level = (v: number) => (v === 0 ? 0 : 55 + v * 40);
    return rgbHex([level(Math.floor(n / 36)), level(Math.floor(n / 6) % 6), level(n % 6)]);
  }
  const grey = 8 + (index - 232) * 10;
  return rgbHex([grey, grey, grey]);
}

function rgbHex(channels: number[]): string {
  return (
    '#' +
    channels
      .map((c) => Math.min(255, Math.max(0, Math.round(Number.isFinite(c) ? c : 0))))
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('')
  );
}

function sameStyle(a: TextStyle, b: TextStyle): boolean {
  return (
    a.bold === b.bold &&
    a.dim === b.dim &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.fg === b.fg &&
    a.bg === b.bg
  );
}

@Component({
  selector: 'app-ansi-output',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <pre class="term"><code
      >@for (span of spans(); track $index) {<span
        [style.font-weight]="span.bold ? 600 : null"
        [style.opacity]="span.dim ? 0.6 : null"
        [style.font-style]="span.italic ? 'italic' : null"
        [style.text-decoration]="span.underline ? 'underline' : null"
        [style.color]="span.fg"
        [style.background-color]="span.bg"
        >{{ span.text }}</span
      >}</code
    ></pre>
  `,
  styles: `
    :host {
      display: block;
    }
    pre {
      margin: 0;
    }
  `,
})
export class AnsiOutput {
  readonly text = input.required<string>();
  readonly spans = computed(() => parseAnsi(this.text()));
}
