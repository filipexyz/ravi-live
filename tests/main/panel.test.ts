import { beforeEach, describe, expect, it, vi } from "vitest";

/** The screen and the windows of a stand-in Electron: only what the panel asks of the real one. */
const world = vi.hoisted(() => ({
  area: { x: 0, y: 25, width: 1440, height: 850 },
  windows: [] as Array<{ getBounds(): { x: number; y: number; width: number; height: number } }>,
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class BrowserWindow extends EventEmitter {
    private bounds: { x: number; y: number; width: number; height: number };
    private shown = false;
    readonly webContents = Object.assign(new EventEmitter(), { send: () => undefined, reload: () => undefined });
    constructor(options: { width: number; height: number }) {
      super();
      // Electron puts a new window in the middle of the screen.
      this.bounds = {
        x: Math.round(world.area.x + (world.area.width - options.width) / 2),
        y: Math.round(world.area.y + (world.area.height - options.height) / 2),
        width: options.width,
        height: options.height,
      };
      world.windows.push(this);
    }
    isDestroyed = () => false;
    isVisible = () => this.shown;
    isFocused = () => false;
    getBounds = () => ({ ...this.bounds });
    setBounds(next: { x: number; y: number; width: number; height: number }) {
      this.bounds = { ...next };
    }
    setPosition(x: number, y: number) {
      this.bounds = { ...this.bounds, x, y };
    }
    show() {
      this.shown = true;
    }
    showInactive() {
      this.shown = true;
    }
    hide() {
      this.shown = false;
    }
    moveTop() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    async loadURL() {}
  }
  const display = () => ({ workArea: world.area });
  const screen = {
    getDisplayMatching: display,
    getDisplayNearestPoint: display,
    getCursorScreenPoint: () => ({ x: 100, y: 100 }),
  };
  return { BrowserWindow, screen };
});

import { Panel, type PanelOptions } from "../../src/main/panel.js";

function build(position?: PanelOptions["position"]) {
  const rooms: number[] = [];
  const panel = new Panel({
    preload: "",
    url: "app://ravi/panel.html",
    position,
    onMoved: () => undefined,
    onAnchor: () => undefined,
    onVisibility: () => undefined,
    onRoom: (room) => rooms.push(room),
    onGone: () => undefined,
  });
  const bounds = () => world.windows.at(-1)!.getBounds();
  return { panel, rooms, bounds, bottom: () => bounds().y + bounds().height };
}

beforeEach(() => {
  world.area = { x: 0, y: 25, width: 1440, height: 850 };
  world.windows.length = 0;
});

describe("the panel's window and the end of the screen", () => {
  it("is as tall as the page asks where the screen has the room", () => {
    const { panel, bounds } = build();
    panel.show("tray");
    panel.resize({ width: 440, height: 640 });
    expect(bounds()).toEqual({ x: 986, y: 39, width: 440, height: 640 });
  });

  it("stops where a short screen ends, however tall the page asks to be", () => {
    // 600 px of work area under the menu bar: the panel's cap of 640 does not fit below its top edge.
    world.area = { x: 0, y: 25, width: 1024, height: 600 };
    const { panel, rooms, bounds, bottom } = build();
    panel.show("tray");
    panel.resize({ width: 440, height: 640 });
    // The held edge stays where it was put, and the far end is still on the screen.
    expect(bounds().y).toBe(39);
    expect(bottom()).toBe(621);
    // The page was told that height, so it lays itself out within it.
    expect(rooms.at(-1)).toBe(582);
    expect(panel.room).toBe(bounds().height);
  });

  it("keeps the bottom edge it holds and stops at the top of a short screen", () => {
    world.area = { x: 0, y: 25, width: 1024, height: 600 };
    const { panel, bounds, bottom } = build({ x: 500, y: 600, anchor: "bottom" });
    panel.show("tray");
    panel.resize({ width: 440, height: 640 });
    expect(bottom()).toBe(600);
    expect(bounds().y).toBe(29);
  });

  it("is made shorter when the screen shrinks under it", () => {
    const { panel, rooms, bounds, bottom } = build();
    panel.show("tray");
    panel.resize({ width: 440, height: 640 });
    expect(bottom()).toBe(679);
    // The Dock comes up, or the window's display goes: 600 px are left.
    world.area = { x: 0, y: 25, width: 1440, height: 600 };
    panel.screenChanged();
    expect(bounds().y).toBe(39);
    expect(bottom()).toBe(621);
    expect(rooms.at(-1)).toBe(582);
  });
});
