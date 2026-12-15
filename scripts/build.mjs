// Builds the deployable site into dist/ (the Worker's static assets directory, see wrangler.jsonc).
//   - minifies index.html, index.css and index.js
//   - names CSS/JS by content hash under /assets/ so they can be cached forever
// Usage: node scripts/build.mjs <repoDir> <outDir>
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as esbuild from "esbuild";
import { minify as minifyHtml } from "html-minifier-terser";
import { transform as transformCss } from "lightningcss";

const [src = ".", out = "dist"] = process.argv.slice(2);
const read = (path) => readFileSync(join(src, path), "utf8");
const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 10);

// Copy public files
const PRIVATE =
  /^(\.|README\.md$|package\.json$|pnpm-(lock|workspace)\.yaml$|scripts\/|worker\/|wrangler\.jsonc$|index\.(html|css|js)$)/;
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

console.log(`built ${out}/ with ${cssPath} and ${jsPath}`);
