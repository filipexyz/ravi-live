#!/usr/bin/env node
/**
 * Writes resources/THIRD-PARTY-NOTICES.txt: the licences of what is bundled into the app (the
 * typefaces and the libraries the windows are built with). Electron ships its own licence files
 * beside the binary. Run it after changing a bundled dependency.
 *
 *   node tools/notices.mjs                  writes the file
 *   node tools/notices.mjs --check          fails when the file on disk is not what would be written
 *   node tools/notices.mjs [--check] <dir>  either, for a project laid out the same way under another folder
 */
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function fail(message) {
  console.error(message);
  process.exit(1);
}

// `bun run` starts this with the `node` it finds on PATH. When there is none it answers to the name
// itself and says nothing. `dist` checks the notices before it builds, so this is where it stops
// rather than package an app built on a runtime it was never built or tested on.
if (process.versions.bun) {
  fail(`tools/notices.mjs runs on Node, and bun ${process.versions.bun} took its place: put Node 22 or newer on PATH.`);
}

const args = process.argv.slice(2);
const checking = args.includes("--check");
const elsewhere = args.find((arg) => !arg.startsWith("--"));
const root = elsewhere ? resolve(elsewhere) : join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "resources", "THIRD-PARTY-NOTICES.txt");

/** A package without a licence file of its own takes the text of the repository it is built from. */
const RAVI_MIT = `MIT License

Copyright (c) 2026 FILIPE LABS LTDA

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

/**
 * Everything that ends up inside the app. A bundled dependency that is missing here is a bug.
 * `from` names the bundled package that brings one the project does not ask for itself.
 */
const BUNDLED = [
  { name: "@fontsource-variable/literata", what: "Literata, the typeface of what is said" },
  { name: "@fontsource/ibm-plex-sans", what: "IBM Plex Sans, the typeface of the controls" },
  { name: "@fontsource/ibm-plex-mono", what: "IBM Plex Mono, the typeface of the session's work" },
  { name: "preact", what: "the library the windows are drawn with" },
  { name: "@preact/signals", what: "state for the windows" },
  { name: "@preact/signals-core", what: "state for the windows", from: "@preact/signals" },
  { name: "@ravi-os/voice", what: "the Ravi voice kit", fallback: RAVI_MIT },
];

function read(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * The folder of a package as the code in `from` gets it: the nearest node_modules at or above that
 * folder that holds one. That is the copy the bundler takes, and it is not always at the top: an
 * install may keep what a package asks for beside that package, each behind a link.
 */
function packageDir(name, from) {
  for (let at = realpathSync(from); ; at = dirname(at)) {
    const dir = join(at, "node_modules", name);
    if (existsSync(join(dir, "package.json"))) return dir;
    if (dirname(at) === at) return null;
  }
}

function bundledDir(entry) {
  const from = entry.from ? packageDir(entry.from, root) : root;
  const dir = from && packageDir(entry.name, from);
  if (!dir) fail(`${entry.name} is not installed${entry.from ? ` for ${entry.from}` : ""}: run \`bun install\`.`);
  return dir;
}

function section(entry) {
  const dir = bundledDir(entry);
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const text = read(join(dir, "LICENSE")) ?? read(join(dir, "LICENSE.md")) ?? entry.fallback;
  if (!text) throw new Error(`${entry.name} has no licence text to ship`);
  const rule = "=".repeat(78);
  return [
    rule,
    `${entry.name} ${manifest.version} (${manifest.license})`,
    entry.what,
    rule,
    "",
    text.replace(/\r\n/g, "\n").trim(),
    "",
  ].join("\n");
}

const body = [
  "Ravi Live includes the work of others, under the licences below.",
  "Electron and Chromium carry their own licence files beside the app's binary.",
  "",
  ...BUNDLED.map(section),
].join("\n");

if (checking) {
  if (read(target) !== body) fail("resources/THIRD-PARTY-NOTICES.txt is out of date: run `bun run notices`.");
} else {
  writeFileSync(target, body);
  console.log(`${target}: ${BUNDLED.length} packages, ${body.length} characters`);
}
