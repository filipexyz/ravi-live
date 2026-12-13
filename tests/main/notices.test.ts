import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * The licences of what is bundled ship in resources/THIRD-PARTY-NOTICES.txt, and `tools/notices.mjs
 * --check` stops `dist` when that file is behind node_modules. This runs it on what ships, and on
 * small projects made here, because the tool must say the same whichever way the packages were
 * installed: all at the top of node_modules, or each behind a link with what it asks for beside it.
 */

const FILE = join("resources", "THIRD-PARTY-NOTICES.txt");

/** The packages the shipped file lists: a section opens with a rule, then "name version (licence)". */
const BUNDLED = [...readFileSync(resolve(FILE), "utf8").matchAll(/^={78}\n(\S+) \S+ \(/gm)].map((match) => match[1]!);

/** The bundled package the project does not ask for itself, and the bundled one that brings it. */
const INNER = "@preact/signals-core";
const BRINGS_IT = "@preact/signals";

/** What bun adds to `process.versions` when it runs a script in Node's place. */
const AS_BUN = "data:text/javascript,process.versions.bun='1.3.3'";

function notices(args: string[], before: string[] = []) {
  return spawnSync(process.execPath, [...before, resolve("tools/notices.mjs"), ...args], { encoding: "utf8" });
}

/** A package as the tool reads one: a manifest and a licence. */
function pack(dir: string, name: string, version = "1.0.0") {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version, license: "MIT" }));
  writeFileSync(join(dir, "LICENSE"), `The licence of ${name} ${version}.\n`);
}

describe("the notices that ship", () => {
  const made: string[] = [];

  function project(): string {
    const dir = mkdtempSync(join(tmpdir(), "ravi-live-notices-"));
    made.push(dir);
    mkdirSync(join(dir, "resources"));
    return dir;
  }

  /** Every bundled package at the top of node_modules. */
  function flat(): string {
    const dir = project();
    for (const name of BUNDLED) pack(join(dir, "node_modules", name), name);
    return dir;
  }

  /** Every bundled package in a store of its own, and a link wherever something asks for it. */
  function linked(inner = true): string {
    const dir = project();
    const beside = (name: string) => join(dir, "node_modules", ".store", name.replace("/", "+"), "node_modules");
    const link = (at: string, name: string) => {
      mkdirSync(dirname(at), { recursive: true });
      symlinkSync(join(beside(name), name), at, "dir");
    };
    for (const name of BUNDLED) {
      pack(join(beside(name), name), name);
      if (name !== INNER) link(join(dir, "node_modules", name), name);
    }
    if (inner) link(join(beside(BRINGS_IT), INNER), INNER);
    return dir;
  }

  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("are what the installed packages give", () => {
    const run = notices(["--check"]);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("come out the same whichever way the packages are laid out", () => {
    expect(BUNDLED).toContain(INNER);
    const top = flat();
    expect(notices([top]).status).toBe(0);
    const written = readFileSync(join(top, FILE), "utf8");
    expect(written).toContain(`${INNER} 1.0.0 (MIT)`);

    const behindLinks = linked();
    cpSync(join(top, FILE), join(behindLinks, FILE));
    const run = notices(["--check", behindLinks]);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("name the copy a package brings, not another one at the top", () => {
    const dir = flat();
    pack(join(dir, "node_modules", BRINGS_IT, "node_modules", INNER), INNER, "1.5.0");
    expect(notices([dir]).status).toBe(0);
    const written = readFileSync(join(dir, FILE), "utf8");
    expect(written).toContain(`${INNER} 1.5.0 (MIT)`);
    expect(written).not.toContain(`${INNER} 1.0.0`);
  });

  it("fail when the file is behind what is installed", () => {
    const dir = flat();
    expect(notices([dir]).status).toBe(0);
    pack(join(dir, "node_modules", BRINGS_IT), BRINGS_IT, "2.0.0");
    const run = notices(["--check", dir]);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe("resources/THIRD-PARTY-NOTICES.txt is out of date: run `bun run notices`.\n");
  });

  it("fail by name when a bundled package is not installed", () => {
    const run = notices(["--check", linked(false)]);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(`${INNER} is not installed for ${BRINGS_IT}: run \`bun install\`.\n`);
  });

  it("refuse to be run by bun in Node's place", () => {
    const run = notices(["--check"], ["--import", AS_BUN]);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(
      "tools/notices.mjs runs on Node, and bun 1.3.3 took its place: put Node 22 or newer on PATH.\n",
    );
  });
});
