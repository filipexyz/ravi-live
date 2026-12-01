# Ravi Live

Talk to a Ravi session from the Mac, in real time. A menu-bar app with a small floating panel, built on
[`@ravi-os/voice`](https://www.npmjs.com/package/@ravi-os/voice) and focused on live mode.

The voice is only a mouth and ears. When you ask for real work, the voice hands it to the Ravi session
behind it, which works with its own tools and reports back. The panel keeps the two apart: the conversation
happening now, and the work happening behind it. Approvals are always a deliberate hold on the exact
request, read to its end, never a spoken yes. Hanging up never cancels work that is already running.

## What it needs

- A Ravi server with the HTTP gateway on (`RAVI_HTTP_PORT`) and live voice configured
  (`ravi voice engines check`).
- A device key for this Mac, created on the server by its operator:

  ```bash
  ravi voice devices pair --contact <contact> --label "Mac" --session main --execute
  ```

  The key is shown once and lasts 30 days. The app asks for the server address and the key the first time it
  opens, and keeps the key encrypted with the macOS keychain. The key never reaches a window: the app's main
  process adds it to each request.

## Run it

[bun](https://bun.sh) installs the dependencies and runs the scripts. Node 22 or newer is still needed, on
your `PATH`: electron-vite, Vitest, Playwright and the tools under `tools/` run on Node, and bun only
starts them. Where bun finds no `node` it takes the name itself and says nothing: `bun run dist`,
`bun run test` and the notices scripts then stop with a line that says so, and the other scripts do not notice.

```bash
bun install
bun run dev        # the app, with reload
bun run build      # out/
bun run start      # the built app
bun run web:dev    # the windows in a browser, on scripted calls; /showcase.html is the page that shows the app
bun run web:build  # dist-web/: each page as one self-contained file (showcase.html is the one to publish)
bun run dist       # on a Mac: release/mac-arm64/Ravi Live.app, signed ad hoc
```

The app bundles three typefaces and a few libraries. Their licences ship in
`resources/THIRD-PARTY-NOTICES.txt`; after changing a bundled dependency, run `bun run notices`.
`bun run dist` runs two checks first and packages nothing when one fails: that file against `node_modules`,
and the icon PNGs as a set (their sizes, glyphs of pure black, one drawing at 1x and at 2x). Neither compares
a PNG with its SVG source, so render the icons again after changing a drawing.

## Check it

```bash
bun run typecheck
bun run lint
bun run test                          # unit tests (the call, the reducer, the shell's relay and stores)
bun run build && bun run test:e2e     # the built app against a fake gateway and a real WebRTC peer
bun run test:web                      # the settings window and the page that shows the app, in a real browser
```

Keep the `run`: `bun test` and `bun build` are bun's own test runner and bundler, not these scripts.
The end-to-end tests need a display; on Linux run them under `xvfb-run -a`.

## The icons

The app icon and the five menu-bar glyphs are drawn as SVG in `design/icons/`. The PNGs the app ships
(`build/icon.png`, `resources/tray/`) are rendered from them and committed:

```bash
node tools/icons.mjs            # render the PNGs, and a preview sheet in shots/icons/
node tools/icons.mjs --check    # that the PNGs on disk are the drawn set (the unit tests run it)
```

Each glyph is drawn once in points, for a 2x screen (`call.svg`), and once more with its brackets on
whole pixels for a 1x screen (`call@1x.svg`). Which glyph the menu bar shows is decided by `trayGlyph`
in `src/main/badge.ts`.

## How it is put together

```
src/core/       the call, with no Electron in it: microphone, offer, reconnect, mute, approvals, and
                the reducer that turns the voice/{call} stream into what the screen shows
src/demo/       the windows in a browser, with no server: one scene per state, a stand-in shell, and
                the page that shows the app (showcase)
src/main/       the shell: menu-bar item, floating panel, hotkeys, the key store, and the app://ravi
                scheme that serves the windows and relays an allowlist of voice commands to the server
src/preload/    the bridge between a window and the shell
src/renderer/   the windows
src/shared/     types and names both sides use
tests/          unit, main-process and end-to-end tests
design/icons/   the SVG sources of the app icon and of the menu-bar glyphs
```
