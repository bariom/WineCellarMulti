// Fails when a CSS custom property is read with var(--x) but never declared
// in a stylesheet or set from TS/TSX (style props, setProperty).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dirs = [join(root, "src")];
const extraFiles = [join(root, "index.html")];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (/\.(css|tsx?|html)$/.test(entry.name)) out.push(path);
  }
  return out;
}

// Optional hooks: read with a fallback on purpose, nothing sets them yet.
const optionalHooks = new Set(["--app-header-offset", "--status-color", "--wine-side-panel-height"]);

const files =[...dirs.flatMap((dir) => walk(dir)), ...extraFiles];
const declared = new Set();
const used = new Map();

for (const file of files) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  // CSS declarations `--x:`; in TS/TSX also quoted keys like "--x" (style props, setProperty).
  for (const m of text.matchAll(/(--[\w-]+)\s*:/g)) declared.add(m[1]);
  if (!file.endsWith(".css")) {
    for (const m of text.matchAll(/["'`](--[\w-]+)["'`]/g)) declared.add(m[1]);
  }
  for (const m of text.matchAll(/var\(\s*(--[\w-]+)/g)) {
    if (!used.has(m[1])) used.set(m[1], relative(root, file));
  }
}

const missing = [...used].filter(([name]) => !declared.has(name) && !optionalHooks.has(name)).sort();
if (missing.length) {
  console.error(`CSS variables used but never declared (${missing.length}):`);
  for (const [name, file] of missing) console.error(`  ${name}  (first use: ${file})`);
  process.exit(1);
}
console.log(`check-css-vars: ${used.size} used variables, all declared.`);
