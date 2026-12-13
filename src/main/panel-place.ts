/**
 * Where the floating panel sits and which of its edges stays put. The panel changes height all the
 * time (a caption arrives, work starts, a request for permission appears); the edge nearer to an
 * edge of the screen is held, and the panel lays its controls along that edge, so nothing a person
 * is about to click moves under the pointer.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Anchor = "top" | "bottom";

/** Space kept between the panel and the edge of the screen. */
export const EDGE = 14;

/**
 * The edge to hold, judged by the edge held now: a panel growing from its held edge never flips
 * itself, only a person dragging it across the middle of the screen does.
 */
export function anchorOf(bounds: Rect, area: Rect, current: Anchor): Anchor {
  const middle = area.y + area.height / 2;
  if (current === "top") return bounds.y > middle ? "bottom" : "top";
  return bounds.y + bounds.height < middle ? "top" : "bottom";
}

/** The panel is never taller than this, however much screen there is. */
export const TALLEST = 640;
/** Space kept between the far end of the panel and the end of the screen it grows towards. */
const FAR = 4;

/**
 * The tallest the panel can be where it sits: from the edge it holds to the far end of the screen.
 * A window taller than that would end under the Dock or off the screen, with whatever the panel
 * shows there; the page is told this height instead, and scrolls within it. Never less than half
 * the screen: a panel whose held edge sits that near the far end moves to have it.
 */
export function panelRoom(bounds: Rect, area: Rect, anchor: Anchor): number {
  const whole = area.height - 2 * FAR;
  const room = anchor === "bottom" ? bounds.y + bounds.height - area.y - FAR : area.y + area.height - FAR - bounds.y;
  return Math.floor(Math.min(TALLEST, whole, Math.max(room, whole / 2)));
}

/** The panel's new place for a new size: the held edge does not move unless the screen ends. */
export function resizedBounds(bounds: Rect, size: { width: number; height: number }, area: Rect, anchor: Anchor): Rect {
  const { width, height } = size;
  // Grows to the left when it sits against the right edge, so it does not leave the screen.
  let x = bounds.x;
  if (x + width > area.x + area.width - 4) x = Math.max(area.x + 4, area.x + area.width - width - EDGE);
  let y = anchor === "bottom" ? bounds.y + bounds.height - height : bounds.y;
  if (y + height > area.y + area.height - FAR) y = area.y + area.height - height - EDGE;
  if (y < area.y + FAR) y = area.y + FAR;
  return { x, y, width, height };
}

/** The point that is remembered: the corner on the held edge, so a panel of another height lands on it. */
export function heldPoint(bounds: Rect, anchor: Anchor): { x: number; y: number; anchor: Anchor } {
  return { x: bounds.x, y: anchor === "bottom" ? bounds.y + bounds.height : bounds.y, anchor };
}

/** The top-left corner for a remembered point, or nothing when it is no longer on a screen. */
export function restoredOrigin(
  saved: { x: number; y: number; anchor?: Anchor },
  size: { width: number; height: number },
  area: Rect,
): { x: number; y: number } | null {
  let y = saved.anchor === "bottom" ? saved.y - size.height : saved.y;
  // Only the height no longer fits above a bottom edge that is itself still on the screen: the
  // place is kept, and the panel starts at the top of the screen.
  if (saved.anchor === "bottom" && saved.y >= area.y + 40) y = Math.max(area.y, y);
  const inside =
    saved.x >= area.x - size.width + 60 &&
    saved.x <= area.x + area.width - 60 &&
    y >= area.y &&
    y <= area.y + area.height - 40;
  return inside ? { x: saved.x, y } : null;
}
