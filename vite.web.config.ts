import { resolve } from "node:path";
import preact from "@preact/preset-vite";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/**
 * The demo on the web: the app's real panel and settings window, driven by a scripted call and a
 * stand-in shell, on a drawn desktop. Nothing in it reaches a server. Each page is built into one
 * self-contained HTML file (scripts, styles and fonts inside), so it can be published as a single
 * file anywhere.
 *
 *   npm run web:dev                 the demo with hot reload
 *   npm run web:build               dist-web/index.html and dist-web/settings.html
 *
 * A single-file build takes one page at a time; DEMO_PAGE picks it (index by default).
 */
const page = process.env.DEMO_PAGE === "settings" ? "settings" : "index";

export default defineConfig({
  root: resolve("src/demo"),
  base: "./",
  plugins: [preact(), viteSingleFile({ removeViteModuleLoader: true })],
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
