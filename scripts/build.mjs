// Builds the deployable site into dist/ (the Worker's static assets directory, see wrangler.jsonc).
//   - minifies index.html, index.css and index.js
//   - names CSS/JS by content hash under /assets/ so they can be cached forever
//   - encodes every images/<name>-<width>.avif that index.html references from images/<name>.png
//   - cuts the favicons, app icons and the og:image card from icons/logo.png
// Usage: node scripts/build.mjs <repoDir> <outDir>
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as esbuild from "esbuild";
import { minify as minifyHtml } from "html-minifier-terser";
import { transform as transformCss } from "lightningcss";
import sharp from "sharp";

const [src = ".", out = "dist"] = process.argv.slice(2);
const read = (path) => readFileSync(join(src, path), "utf8");
const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 10);

// Copy public files (images/*.png and icons/ are sources for generated files, not served)
const PRIVATE =
  /^(\.|README\.md$|package\.json$|pnpm-(lock|workspace)\.yaml$|scripts\/|worker\/|wrangler\.jsonc$|index\.(html|css|js)$|images\/[^/]+\.png$|icons\/)/;
const files = execFileSync(
  "git",
  ["-C", src, "ls-files", "--cached", "--others", "--exclude-standard"],
  {
    encoding: "utf8",
  },
).split("\n");
rmSync(out, { recursive: true, force: true });
for (const file of files) {
  if (!file || PRIVATE.test(file)) continue;
  mkdirSync(dirname(join(out, file)), { recursive: true });
  cpSync(join(src, file), join(out, file));
}

// Icons: everything comes from one full-bleed 512px logo. Mitchell avoids the halos
// lanczos leaves at 16-48px; 16 colours is plenty for a grey logo and keeps them small.
const logo = readFileSync(join(src, "icons/logo.png"));
const background = JSON.parse(read("manifest.json")).background_color;
// The logo is drawn logoSize square, centred on a width x height canvas.
const icon = (width, height = width, logoSize = Math.min(width, height)) => {
  const padX = (width - logoSize) / 2;
  const padY = (height - logoSize) / 2;
  return sharp(logo)
    .resize(logoSize, logoSize, { kernel: "mitchell" })
    .extend({
      top: Math.floor(padY),
      bottom: Math.ceil(padY),
      left: Math.floor(padX),
      right: Math.ceil(padX),
      background,
    })
    .png({ palette: true, colours: 16, dither: 0, compressionLevel: 9, effort: 10 })
    .toBuffer();
};
const ICONS = {
  "favicon-16x16.png": icon(16),
  "favicon-32x32.png": icon(32),
  "favicon-48x48.png": icon(48), // only inside favicon.ico
  "apple-touch-icon.png": icon(180),
  "icon-192x192.png": icon(192),
  "icon-256x256.png": icon(256),
  "icon-384x384.png": icon(384),
  "icon-512x512.png": icon(512),
  // Logo at 70% keeps it inside the maskable safe zone (a circle 80% across).
  "maskable_icon_x512.png": icon(512, 512, 358),
  // Link preview card (og:image), the usual 1.91:1 size.
  "logo.png": icon(1200, 630, 420),
};
const iconFiles = Object.fromEntries(
  await Promise.all(Object.entries(ICONS).map(async ([name, png]) => [name, await png])),
);
for (const [name, png] of Object.entries(iconFiles)) {
  if (name !== "favicon-48x48.png") writeFileSync(join(out, name), png);
}
writeFileSync(
  join(out, "favicon.ico"),
  ico([16, 32, 48].map((size) => iconFiles[`favicon-${size}x${size}.png`])),
);

// CSS + JS minify, then fingerprint.
const css = transformCss({
  filename: "index.css",
  code: Buffer.from(read("index.css")),
  minify: true,
}).code;
const js = (await esbuild.transform(read("index.js"), { minify: true, target: "es2020" })).code;
const cssPath = `assets/index.${hash(css)}.css`;
const jsPath = `assets/index.${hash(js)}.js`;
mkdirSync(join(out, "assets"));
writeFileSync(join(out, cssPath), css);
writeFileSync(join(out, jsPath), js);

// HTML point at the fingerprinted files, then minify (inline <style> and handlers too).
let html = read("index.html");

// Responsive images: the srcset widths in index.html decide which sizes get encoded.
// Names carry a hash of the source PNG and settings, so a changed image gets new URLs.
const AVIF = { quality: 42, effort: 6, chromaSubsampling: "4:2:0" };
// A 1x screen never asks for more than 929px (93vw of a 999px window), so widths from
// 997 up only reach high-density screens, where artifacts are too small to see.
const HIDPI = { minWidth: 997, quality: 30 };
const avifFor = (width) => (width >= HIDPI.minWidth ? { ...AVIF, quality: HIDPI.quality } : AVIF);
const IMAGE = /images\/([\w-]+)-(\d+)\.avif/g;
const imageHash = new Map();
const images = new Set(html.match(IMAGE));
mkdirSync(join(out, "images"), { recursive: true });
for (const file of images) {
  const name = file.replace(IMAGE, "$1");
  if (imageHash.has(name)) continue;
  const png = readFileSync(join(src, "images", `${name}.png`));
  imageHash.set(name, hash(Buffer.concat([png, Buffer.from(JSON.stringify([AVIF, HIDPI]))])));
}
html = html.replace(
  IMAGE,
  (_, name, width) => `images/${name}-${width}.${imageHash.get(name)}.avif`,
);
await Promise.all(
  [...images].map(async (file) => {
    const [, name, width] = new RegExp(IMAGE.source).exec(file);
    const source = sharp(join(src, "images", `${name}.png`));
    const { width: max } = await source.metadata();
    if (+width > max) throw new Error(`${file} is wider than images/${name}.png (${max}px)`);
    await source
      .resize(+width)
      .avif(avifFor(+width))
      .toFile(join(out, `images/${name}-${width}.${imageHash.get(name)}.avif`));
  }),
);
for (const [from, to] of [
  ['href="index.css"', `href="/${cssPath}"`],
  ['src="index.js"', `src="/${jsPath}"`],
]) {
  if (!html.includes(from)) throw new Error(`index.html no longer contains ${from}`);
  html = html.replaceAll(from, to);
}
html = await minifyHtml(html, {
  collapseWhitespace: true,
  conservativeCollapse: true, // keep one space: the inline-block <li> lists rely on it
  collapseBooleanAttributes: true,
  removeAttributeQuotes: true,
  removeComments: true,
  removeOptionalTags: true,
  removeRedundantAttributes: true,
  removeScriptTypeAttributes: true,
  sortAttributes: true, // consistent attribute order compresses better
  sortClassName: true,
  minifyCSS: true,
  minifyJS: true,
});
writeFileSync(join(out, "index.html"), html);

// Fingerprinted files never change under the same name.
appendFileSync(
  join(out, "_headers"),
  "\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n",
);

console.log(`built ${out}/ with ${cssPath}, ${jsPath} and ${images.size} images`);

// An .ico is a directory of embedded PNGs: 6-byte header, 16 bytes per entry, then the data.
function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach((png, i) => {
    const entry = 6 + 16 * i;
    header.writeUInt8(png.readUInt32BE(16) % 256, entry); // width from IHDR (256 is written as 0)
    header.writeUInt8(png.readUInt32BE(20) % 256, entry + 1); // height
    header.writeUInt16LE(1, entry + 4); // colour planes
    header.writeUInt16LE(32, entry + 6); // bits per pixel
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...pngs]);
}
