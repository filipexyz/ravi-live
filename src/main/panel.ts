import { BrowserWindow, screen, type WebContents } from "electron";
import type { PanelAnchor, ShellCommand } from "../shared/shell.js";
import { IPC } from "../shared/shell.js";
import {
  anchorOf,
  EDGE,
  heldPoint,
  panelRoom,
  type Rect,
  resizedBounds,
  restoredOrigin,
  TALLEST,
} from "./panel-place.js";

export interface PanelOptions {
  preload: string;
  url: string;
  position?: { x: number; y: number; anchor?: PanelAnchor };
  onMoved(position: { x: number; y: number; anchor: PanelAnchor }): void;
  /** The edge the panel holds changed: its page lays itself out the other way round. */
  onAnchor(anchor: PanelAnchor): void;
  onVisibility(visible: boolean): void;
  /** The room the panel has where it sits changed: its page keeps what it shows within it. */
  onRoom(room: number): void;
  /** The page that held the call is gone: it crashed, or it was loaded again. */
  onGone(): void;
}

const INITIAL = { width: 440, height: 96 };
const LIMITS = { minWidth: 280, maxWidth: 480, minHeight: 48, maxHeight: TALLEST };

/**
 * The floating panel: a small window that stays above the others and never takes the front from
 * the app the person is working in. It also hosts the call, so hiding it never ends anything.
 *
 * The keyboard follows the call. With no call the panel is a picker: opened by the shortcut it
 * takes the keyboard, like any search field. During a call it cannot take it at all, so a click on
 * Mute does not send the next keystrokes of whatever the person was typing into the panel.
 */
export class Panel {
  private readonly window: BrowserWindow;
  private moveTimer: ReturnType<typeof setTimeout> | null = null;
  private placed = false;
  private quitting = false;
  private keyboard = true;
  private held: PanelAnchor;
  private toldRoom = 0;

  constructor(private readonly options: PanelOptions) {
    const mac = process.platform === "darwin";
    this.held = options.position?.anchor === "bottom" ? "bottom" : "top";
    this.window = new BrowserWindow({
      ...INITIAL,
      show: false,
      frame: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      acceptFirstMouse: true,
      hasShadow: true,
      title: "Ravi Live",
      ...(mac
        ? {
            // An NSPanel that does not activate the app: the app in front stays in front.
            type: "panel",
            vibrancy: "popover" as const,
            visualEffectState: "active" as const,
            backgroundColor: "#00000000",
            hiddenInMissionControl: true,
          }
        : { backgroundColor: "#16181d" }),
      webPreferences: {
        preload: options.preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // The call lives here and keeps running while the panel is hidden.
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    this.window.setAlwaysOnTop(true, "floating");
    if (mac) this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    this.window.on("close", (event) => {
      if (this.quitting) return;
      event.preventDefault();
      this.hide();
    });
    this.window.on("moved", () => {
      if (this.moveTimer) clearTimeout(this.moveTimer);
      this.moveTimer = setTimeout(() => {
        if (this.window.isDestroyed()) return;
        const bounds = this.window.getBounds();
        const anchor = anchorOf(bounds, screen.getDisplayMatching(bounds).workArea, this.held);
        if (anchor !== this.held) {
          this.held = anchor;
          this.options.onAnchor(anchor);
        }
        this.options.onMoved(heldPoint(bounds, anchor));
        this.tellRoom();
      }, 400);
    });
    const contents = this.window.webContents;
    contents.on("render-process-gone", () => {
      this.options.onGone();
      // A dead page is a blank window that hangs up nothing: bring it back.
      if (!this.quitting && !this.window.isDestroyed()) contents.reload();
    });
    let loaded = false;
    contents.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      if (loaded) this.options.onGone();
      loaded = true;
    });
    void this.window.loadURL(options.url);
  }

  /** The edge that stays put when the panel changes height. */
  get anchor(): PanelAnchor {
    return this.held;
  }

  get visible(): boolean {
    return !this.window.isDestroyed() && this.window.isVisible();
  }

  /**
   * The tallest the panel can be where it sits, or where it will be put when it was not shown yet.
   * The window is never made taller, so its far end never goes under the Dock or off the screen.
   */
  get room(): number {
    if (this.window.isDestroyed()) return LIMITS.maxHeight;
    const bounds = this.window.getBounds();
    if (this.placed) return panelRoom(bounds, screen.getDisplayMatching(bounds).workArea, this.held);
    const spot = this.spot(bounds);
    return panelRoom({ ...bounds, x: spot.x, y: spot.y }, spot.area, spot.restored ? this.held : "top");
  }

  /** The screen changed under the panel (a display, the Dock): the room it has may be another. */
  screenChanged(): void {
    if (this.window.isDestroyed()) return;
    const bounds = this.window.getBounds();
    const room = this.room;
    if (this.placed && bounds.height > room) {
      const area = screen.getDisplayMatching(bounds).workArea;
      this.window.setBounds(resizedBounds(bounds, { width: bounds.width, height: room }, area, this.held), false);
    }
    this.tellRoom();
  }

  show(by: "hotkey" | "tray" | "app"): void {
    if (this.window.isDestroyed()) return;
    // Already there: nothing to announce, and nothing for the page to load again.
    if (this.window.isVisible()) return;
    if (!this.placed) this.place();
    // Asked for by the person with no call on: ready to type in. Otherwise it only appears.
    if (this.keyboard && by !== "app") this.window.show();
    else this.window.showInactive();
    this.window.moveTop();
    this.send({ type: "shown", by });
    this.options.onVisibility(true);
  }

  /** Whether the panel may take the keyboard. Off for as long as a call is open. */
  setKeyboard(allowed: boolean): void {
    if (this.keyboard === allowed || this.window.isDestroyed()) return;
    this.keyboard = allowed;
    // Elsewhere a window that cannot be focused stops behaving like a window.
    if (process.platform !== "darwin") return;
    const held = !allowed && this.window.isFocused();
    this.window.setFocusable(allowed);
    if (held) {
      // The click that started the call left the keyboard here: hand it back to the app in front.
      this.window.blur();
      this.window.moveTop();
    }
  }

  hide(): void {
    if (this.window.isDestroyed() || !this.window.isVisible()) return;
    this.window.hide();
    this.send({ type: "hidden" });
    this.options.onVisibility(false);
  }

  toggle(by: "hotkey" | "tray" | "app"): void {
    if (this.visible) this.hide();
    else this.show(by);
  }

  /** The panel sizes itself to what it shows; the window follows, holding the edge it is anchored at. */
  resize(size: { width: number; height: number }): void {
    if (this.window.isDestroyed()) return;
    const width = clamp(Math.round(size.width), LIMITS.minWidth, LIMITS.maxWidth);
    const height = clamp(Math.round(size.height), LIMITS.minHeight, Math.max(LIMITS.minHeight, this.room));
    const bounds = this.window.getBounds();
    if (bounds.width === width && bounds.height === height) return;
    const area = screen.getDisplayMatching(bounds).workArea;
    this.window.setBounds(resizedBounds(bounds, { width, height }, area, this.held), false);
    // Only a panel the end of the screen pushed has another room now.
    this.tellRoom();
  }

  private tellRoom(): void {
    const room = this.room;
    if (room === this.toldRoom) return;
    this.toldRoom = room;
    this.options.onRoom(room);
  }

  send(command: ShellCommand): void {
    if (!this.window.isDestroyed()) this.window.webContents.send(IPC.command, command);
  }

  /**
   * Whether a message came from the panel's own page. A message can still arrive after the window
   * is gone (sent just before the app quit): it is from no page that counts any more, and asking a
   * destroyed window for its page throws.
   */
  holds(sender: WebContents): boolean {
    return !this.window.isDestroyed() && this.window.webContents === sender;
  }

  destroy(): void {
    this.quitting = true;
    if (!this.window.isDestroyed()) this.window.destroy();
  }

  /** Where it was left, if that is still on a screen; otherwise the top right of the screen in use. */
  private place(): void {
    const spot = this.spot(this.window.getBounds());
    this.placed = true;
    this.window.setPosition(spot.x, spot.y, false);
    // Not where it was left: back to the default corner, which is held by its top edge.
    if (!spot.restored && this.held !== "top") {
      this.held = "top";
      this.options.onAnchor("top");
    }
    this.tellRoom();
  }

  private spot(size: { width: number; height: number }): { x: number; y: number; area: Rect; restored: boolean } {
    const saved = this.options.position;
    if (saved) {
      const area = screen.getDisplayNearestPoint(saved).workArea;
      const origin = restoredOrigin(saved, size, area);
      if (origin) return { ...origin, area, restored: true };
    }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    return { x: area.x + area.width - size.width - EDGE, y: area.y + EDGE, area, restored: false };
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}
