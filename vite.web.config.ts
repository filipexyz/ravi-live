import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import preact from "@preact/preset-vite";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { smallPng } from "./tools/small-png.js";

/**
 * The demo on the web: the app's real panel and settings window, driven by a scripted call and a
 * stand-in shell, on a drawn desktop. Nothing in it reaches a server. Each page is built into one
 * self-contained HTML file (scripts, styles, fonts and pictures inside), so it can be published as
 * a single file anywhere.
 *
 *   npm run web:dev                 the demo with hot reload
 *   npm run web:build               dist-web/index.html, settings.html and showcase.html
 *
 * index and settings are the bare pages the tests and the screenshots drive; showcase is the page
 * that shows the app to a person. A single-file build takes one page at a time; DEMO_PAGE picks
 * it (index by default).
 */
const PAGES = ["index", "settings", "showcase"];
const page = PAGES.includes(process.env.DEMO_PAGE ?? "") ? process.env.DEMO_PAGE : "index";

/** `picture.png?small=72` is the picture 72 pixels wide, inside the page: an icon shown at a thumb's size. */
function smallPictures(): Plugin {
  return {
    name: "small-pictures",
    enforce: "pre",
    load(id) {
      const [, file, width] = /^(.+\.png)\?small=(\d+)$/.exec(id) ?? [];
      if (!file) return null;
      const small = smallPng(readFileSync(file), Number(width));
      return `export default "data:image/png;base64,${small.toString("base64")}";`;
    },
  };
}

export default defineConfig({
  root: resolve("src/demo"),
  base: "./",
  plugins: [smallPictures(), preact(), viteSingleFile({ removeViteModuleLoader: true })],
  // Each working copy keeps its own cache: two dev servers sharing one would undo each other's work.
  cacheDir: resolve(".vite/web"),
  // The voice kit loads its optional media library by a name it computes; bundled ahead of time,
  // that name becomes a plain import of a package this app does not have.
  optimizeDeps: { exclude: ["@ravi-os/voice"] },
  build: {
    outDir: resolve("dist-web"),
    emptyOutDir: false,
    // Fonts and images go inside the page.
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    rollupOptions: { input: resolve(`src/demo/${page}.html`) },
  },
  server: { port: 5199, strictPort: true },
});
