import { render } from "preact";
import { App } from "./lib/app.js";
import { NoShell } from "./lib/no-shell.js";
import { nativeShell } from "./lib/shell.js";
import { Panel } from "./panel/Panel.js";
import "./styles/fonts.css";
import "./styles/tokens.css";

/** The panel's window. It holds the call, so it is created once and lives as long as the app. */
const WIDTH = 440;
const root = document.getElementById("root")!;
const shell = nativeShell();

if (!shell) {
  // Opened outside the app: there is nothing to call with, and a pretend call would be a lie.
  render(<NoShell />, root);
} else {
  const app = new App({ shell });
  render(<Panel app={app} />, root);
  void app.init().then(() => {
    const panel = root.querySelector<HTMLElement>("[data-panel]");
    if (!panel) return;
    // The window follows the panel's own height; the shell holds the edge it is anchored at.
    const report = () =>
      void shell.resizePanel({ width: WIDTH, height: Math.ceil(panel.getBoundingClientRect().height) });
    new ResizeObserver(report).observe(panel);
    report();
  });
  // Reached by tests to read the two levels, which never go through the DOM.
  (window as unknown as { __raviApp: App }).__raviApp = app;
}
