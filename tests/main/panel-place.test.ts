import { describe, expect, it } from "vitest";
import { anchorOf, EDGE, heldPoint, resizedBounds, restoredOrigin } from "../../src/main/panel-place.js";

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

describe("the remembered place", () => {
  it("is the corner on the held edge, so a panel of another height lands on the same edge", () => {
    const held = heldPoint({ x: 500, y: 476, width: 440, height: 320 }, "bottom");
    expect(held).toEqual({ x: 500, y: 796, anchor: "bottom" });
    expect(restoredOrigin(held, { width: 440, height: 96 }, area)).toEqual({ x: 500, y: 700 });
    expect(heldPoint({ x: 986, y: 39, width: 440, height: 320 }, "top")).toEqual({ x: 986, y: 39, anchor: "top" });
    expect(restoredOrigin({ x: 986, y: 39 }, { width: 440, height: 96 }, area)).toEqual({ x: 986, y: 39 });
  });

  it("is dropped when it is no longer on a screen", () => {
    expect(restoredOrigin({ x: 4000, y: 39 }, { width: 440, height: 96 }, area)).toBeNull();
    expect(restoredOrigin({ x: 500, y: 2000, anchor: "bottom" }, { width: 440, height: 96 }, area)).toBeNull();
  });
});
