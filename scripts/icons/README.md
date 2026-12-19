# Icons

The two SVGs in `public/` are the hand-edited sources. Everything else is generated from them.

| File                                | Role                                                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `public/favicon.svg`                | Source. Heavier strokes, for tab sizes (16-32px). Also used as the SVG tab icon.                                        |
| `public/favicon-large.svg`          | Source. Lighter strokes, for 64px and up.                                                                               |
| `public/favicon.ico`                | Generated from `favicon.svg` at 16, 32 and 48px (fallback for older browsers).                                          |
| `public/favicon-busy.svg` / `.ico`  | Generated from `favicon.svg`, the satellite motif recoloured green: a turn is running.                                  |
| `public/favicon-error.svg` / `.ico` | Generated from `favicon.svg`, the satellite motif recoloured red: the last turn stopped uncleanly.                      |
| `public/icon-128.png`               | Generated from `favicon-large.svg`.                                                                                     |
| `public/apple-touch-icon.png`       | Generated from `favicon-large.svg` at 180px, with the rounded tile and border removed because iOS applies its own mask. |

## Regenerating

After editing either SVG:

```bash
npm install --no-save @resvg/resvg-js
node scripts/icons/build-icons.mjs
```

`@resvg/resvg-js` is a prebuilt SVG rasteriser (a native binary, no system libraries needed). It is
deliberately **not** in `package.json`: nothing in the app or its build uses it, and installing it
with `--no-save` leaves `package.json` and the lockfile untouched. A later plain `npm install` may
remove it again, which is fine; reinstall it the next time you regenerate.

The script reads the SVGs by filename and relies on the tile and border `<rect>` elements keeping
their current form (`x="1" y="1" width="62" height="62" rx="14"`) to derive the Apple icon. If you
restructure the SVGs, check `apple-touch-icon.png` by eye.

## Design notes

- Palette: tile `#08130c`, planet and orbit `#00e050` (one solid green, no limb), satellite and
  readout lines `#ffb454`. Green is the orbit and planet, amber is the tracked object and its data.
- The satellite sits at the centre of the 64x64 grid. The orbit is a zoomed-in arc, about 1/8 of a
  circle of radius 115 whose centre lies to the south-west, so the tangent at the satellite points
  south-east. The planet is concentric with the orbit (centre -49.3, 113.3, off the tile) with radius
  96 (94 in the large icon), so only its curved upper-right edge shows in the bottom-left corner,
  about 16 units (small icon) inside the orbit stroke.
- The readout lines (top right) are drawn at full opacity in the satellite's colour, for contrast,
  and are expected to smudge at 16px.
- The status variants (`favicon-busy`, `favicon-error`) recolour the satellite and its
  readout lines together, the one amber motif, so a running or uncleanly stopped session
  keeps its logo and changes one element. Busy is the orbit green so motion matches the
  orbit; error is `#ff4d4d`, brighter than the app's `--danger` text red because a 16px
  dot on the dark tile needs more luminance than type. The tab icon is swapped between
  them by `features/session/attention.ts`.
