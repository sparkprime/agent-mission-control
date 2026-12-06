import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

let Resvg;
try {
  ({ Resvg } = await import('@resvg/resvg-js'));
} catch {
  console.error('Missing @resvg/resvg-js. Run: npm install --no-save @resvg/resvg-js');
  process.exit(1);
}

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');
const read = (name) => readFileSync(join(publicDir, name), 'utf8');

const render = (svg, size) =>
  new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();

// iOS applies its own corner mask and fills transparent corners with black,
// so the touch icon is the large icon with the rounded tile and border removed.
const fullBleed = (svg) =>
  svg
    .replace(/<rect x="1" y="1" width="62" height="62" rx="14"\/>/, '<rect width="64" height="64"/>')
    .replace(/<rect x="1" y="1" width="62" height="62" rx="14" fill="(#[0-9a-f]+)"\/>/, '<rect width="64" height="64" fill="$1"/>')
    .replace(/<rect [^>]*fill="none" stroke="[^"]*" stroke-width="2"\/>/, '');

// Tab icon: PNG-compressed images packed into an ICO container.
const buildIco = (sizes, svg) => {
  const images = sizes.map((size) => render(svg, size));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length + 16 * images.length;
  const entries = images.map((image, i) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(sizes[i], 0);
    entry.writeUInt8(sizes[i], 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(image.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += image.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images]);
};

const small = read('favicon.svg');
const large = read('favicon-large.svg');

// Status variants of the tab icon: features/session/attention.ts swaps the
// icon links between them as the open session runs or stops uncleanly. The
// tracked object and its readout lines are one amber motif, so a single
// replacement recolours the pair.
const statuses = [
  ['busy', '#00e050'],
  ['error', '#ff4d4d'],
];

writeFileSync(join(publicDir, 'favicon.ico'), buildIco([16, 32, 48], small));
writeFileSync(join(publicDir, 'icon-128.png'), render(large, 128));
writeFileSync(join(publicDir, 'apple-touch-icon.png'), render(fullBleed(large), 180));
for (const [name, color] of statuses) {
  const svg = small.replaceAll('#ffb454', color);
  writeFileSync(join(publicDir, `favicon-${name}.svg`), svg);
  writeFileSync(join(publicDir, `favicon-${name}.ico`), buildIco([16, 32, 48], svg));
}
console.log(
  'Wrote favicon.ico, icon-128.png, apple-touch-icon.png, favicon-busy.*, favicon-error.* to public/',
);
