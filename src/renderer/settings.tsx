import { render } from "preact";
import { NoShell } from "./lib/no-shell.js";
import { nativeShell } from "./lib/shell.js";
import { SettingsWindow } from "./settings/SettingsWindow.js";
import "./styles/fonts.css";
import "./styles/tokens.css";

/** The ordinary window: pairing, audio, general. The only place of the app with a keyboard. */
const root = document.getElementById("root")!;
const shell = nativeShell();
render(shell ? <SettingsWindow shell={shell} /> : <NoShell />, root);
