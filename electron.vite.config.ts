import { resolve } from "node:path";
import preact from "@preact/preset-vite";
import { defineConfig } from "electron-vite";

export default defineConfig({
  main: {
    build: {
      outDir: "out/main",
      lib: { entry: resolve("src/main/index.ts"), formats: ["es"] },
    },
  },
  preload: {
    build: {
      outDir: "out/preload",
      // A sandboxed preload must be CommonJS.
      lib: { entry: resolve("src/preload/index.ts"), formats: ["cjs"], fileName: () => "index.cjs" },
    },
  },
  renderer: {
    root: resolve("src/renderer"),
    plugins: [preact()],
    build: {
      outDir: resolve("out/renderer"),
      rollupOptions: {
        input: { panel: resolve("src/renderer/panel.html"), settings: resolve("src/renderer/settings.html") },
      },
    },
  },
});
