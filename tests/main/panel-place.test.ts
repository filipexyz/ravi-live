import { describe, expect, it } from "vitest";
import {
  anchorOf,
  EDGE,
  heldPoint,
  panelRoom,
  resizedBounds,
  restoredOrigin,
  TALLEST,
} from "../../src/main/panel-place.js";

const area = { x: 0, y: 25, width: 1440, height: 850 };

describe("the edge the panel holds", () => {
  it("is the top edge in the upper half of the screen and the bottom edge in the lower half", () => {
    expect(anchorOf({ x: 900, y: 40, width: 440, height: 96 }, area, "top")).toBe("top");
    expect(anchorOf({ x: 900, y: 600, width: 440, height: 96 }, area, "top")).toBe("bottom");
    expect(anchorOf({ x: 900, y: 100, width: 440, height: 96 }, area, "bottom")).toBe("top");
    expect(anchorOf({ x: 900, y: 600, width: 440, height: 200 }, area, "bottom")).toBe("bottom");
  });

  it("does not flip because the panel grew from the edge it holds", () => {
    // Held by the top at y 300: growing to 560 puts its middle below the middle of the screen.
    const tall = resizedBounds({ x: 900, y: 300, width: 440, height: 96 }, { width: 440, height: 560 }, area, "top");
    expect(tall.y).toBe(300);
    expect(anchorOf(tall, area, "top")).toBe("top");
    // Held by the bottom at 760: growing takes its top edge above the middle.
    const low = resizedBounds({ x: 900, y: 664, width: 440, height: 96 }, { width: 440, height: 560 }, area, "bottom");
    expect(low.y + low.height).toBe(760);
    expect(anchorOf(low, area, "bottom")).toBe("bottom");
  });
});

describe("a new size", () => {
  it("keeps the top edge where it is when the panel is held by the top", () => {
    const next = resizedBounds({ x: 986, y: 39, width: 440, height: 96 }, { width: 440, height: 320 }, area, "top");
    expect(next).toEqual({ x: 986, y: 39, width: 440, height: 320 });
  });

  it("keeps the bottom edge where it is when the panel is held by the bottom", () => {
    const next = resizedBounds({ x: 500, y: 700, width: 440, height: 96 }, { width: 440, height: 320 }, area, "bottom");
    expect(next.y + next.height).toBe(796);
    expect(next.y).toBe(476);
  });

  it("stays on the screen: up from the bottom, down from the top, left from the right edge", () => {
    const sinks = resizedBounds({ x: 500, y: 700, width: 440, height: 96 }, { width: 440, height: 400 }, area, "top");
    expect(sinks.y + sinks.height).toBe(area.y + area.height - EDGE);
    const rises = resizedBounds({ x: 500, y: 60, width: 440, height: 96 }, { width: 440, height: 400 }, area, "bottom");
    expect(rises.y).toBe(area.y + 4);
    const wide = resizedBounds({ x: 1100, y: 60, width: 300, height: 96 }, { width: 440, height: 96 }, area, "top");
    expect(wide.x + wide.width).toBe(area.x + area.width - EDGE);
  });
});

describe("the room the panel has where it sits", () => {
  // A 13-inch screen set to larger text, with the Dock up: less room than the panel's own cap.
  const short = { x: 0, y: 25, width: 1024, height: 600 };
  const corner = (within: typeof area) => ({ x: within.x + within.width - 440 - EDGE, y: within.y + EDGE });

  it("is the panel's own cap on a screen with room to spare", () => {
    expect(panelRoom({ ...corner(area), width: 440, height: 96 }, area, "top")).toBe(TALLEST);
    expect(panelRoom({ x: 500, y: 700, width: 440, height: 96 }, area, "bottom")).toBe(TALLEST);
  });

  it("ends where the screen ends, so a panel that tall is whole and its held edge has not moved", () => {
    const at = { ...corner(short), width: 440, height: 96 };
    const room = panelRoom(at, short, "top");
    expect(room).toBe(short.height - EDGE - 4);
    // The page asks for all it would like; the window gives the room there is.
    const next = resizedBounds(at, { width: 440, height: Math.min(TALLEST, room) }, short, "top");
    expect(next.y).toBe(at.y);
    expect(next.y + next.height).toBeLessThanOrEqual(short.y + short.height - 4);

    const low = { x: 500, y: 480, width: 440, height: 96 };
    const above = panelRoom(low, short, "bottom");
    expect(above).toBe(576 - short.y - 4);
    const grown = resizedBounds(low, { width: 440, height: Math.min(TALLEST, above) }, short, "bottom");
    expect(grown.y + grown.height).toBe(576);
    expect(grown.y).toBeGreaterThanOrEqual(short.y + 4);
  });

  it("is never more than the screen itself, whichever edge is held", () => {
    for (const anchor of ["top", "bottom"] as const) {
      for (const y of [25, 29, 200, 400, 529]) {
        const at = { x: 500, y, width: 440, height: 96 };
        const room = panelRoom(at, short, anchor);
        const next = resizedBounds(at, { width: 440, height: Math.min(TALLEST, room) }, short, anchor);
        expect(next.y, `${anchor} ${y}`).toBeGreaterThanOrEqual(short.y + 4);
        expect(next.y + next.height, `${anchor} ${y}`).toBeLessThanOrEqual(short.y + short.height - 4);
      }
    }
  });

  it("is still half the screen when the held edge sits near the far end: the panel moves, as before", () => {
    // Held by the top, far down: room for half the screen, and the panel rises to have it.
    const room = panelRoom({ x: 500, y: 800, width: 440, height: 96 }, area, "top");
    expect(room).toBe(Math.floor((area.height - 8) / 2));
    const next = resizedBounds({ x: 500, y: 800, width: 440, height: 96 }, { width: 440, height: room }, area, "top");
    expect(next.y + next.height).toBe(area.y + area.height - EDGE);
  });
});

describe("the remembered place", () => {
  it("is the corner on the held edge, so a panel of another height lands on the same edge", () => {
    const held = heldPoint({ x: 500, y: 476, width: 440, height: 320 }, "bottom");
    expect(held).toEqual({ x: 500, y: 796, anchor: "bottom" });
    expect(restoredOrigin(held, { width: 440, height: 96 }, area)).toEqual({ x: 500, y: 700 });
    expect(heldPoint({ x: 986, y: 39, width: 440, height: 320 }, "top")).toEqual({ x: 986, y: 39, anchor: "top" });
    expect(restoredOrigin({ x: 986, y: 39 }, { width: 440, height: 96 }, area)).toEqual({ x: 986, y: 39 });
  });

  it("is kept when only the height no longer fits above a bottom edge that is still on the screen", () => {
    // Left held by the bottom a little below mid-screen; at the next launch the panel is taller than
    // the room above that edge. It starts at the top of the screen instead of forgetting its place.
    expect(restoredOrigin({ x: 500, y: 500, anchor: "bottom" }, { width: 440, height: 520 }, area)).toEqual({
      x: 500,
      y: area.y,
    });
    // An edge that is itself off the top of the screen is not a place any more.
    expect(restoredOrigin({ x: 500, y: 30, anchor: "bottom" }, { width: 440, height: 96 }, area)).toBeNull();
    expect(restoredOrigin({ x: 500, y: -200, anchor: "bottom" }, { width: 440, height: 96 }, area)).toBeNull();
  });

  it("is dropped when it is no longer on a screen", () => {
    expect(restoredOrigin({ x: 4000, y: 39 }, { width: 440, height: 96 }, area)).toBeNull();
    expect(restoredOrigin({ x: 500, y: 2000, anchor: "bottom" }, { width: 440, height: 96 }, area)).toBeNull();
  });
});
