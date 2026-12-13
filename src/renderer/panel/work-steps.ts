import type { ToolStep, TurnView } from "../../core/view.js";

/**
 * The work band always has three step slots, so it never changes height while the session works.
 * This decides what goes in them.
 */

export type Slot =
  /** Steps that no longer fit: "… +4 passos antes". */
  | { kind: "earlier"; count: number }
  | { kind: "tool"; step: ToolStep; running: boolean }
  /** Running with no tool open: the session is thinking. `since` is when that began. */
  | { kind: "thinking"; since: number }
  /** Still in the call's own queue: the session has not taken it. */
  | { kind: "call-queue" }
  /** The session took it and has not started. */
  | { kind: "accepted" }
  | { kind: "empty" };

export const SLOTS = 3;

/** `room` is how many of the three slots the steps may take: one less when a note needs the last. */
export function slotsOf(turn: TurnView, room = SLOTS): Slot[] {
  const items: Slot[] = turn.tools.map((step) => ({ kind: "tool", step, running: step.endedAt === undefined }));
  if (turn.state === "running" && !items.some((item) => item.kind === "tool" && item.running)) {
    const last = turn.tools[turn.tools.length - 1];
    items.push({ kind: "thinking", since: last?.endedAt ?? turn.startedAt ?? turn.queuedAt });
  }
  if (turn.state === "queued" && items.length === 0) items.push({ kind: turn.accepted ? "accepted" : "call-queue" });
  const slots: Slot[] =
    items.length > room
      ? [{ kind: "earlier", count: items.length - (room - 1) }, ...items.slice(-(room - 1))]
      : items.slice();
  while (slots.length < room) slots.push({ kind: "empty" });
  return slots;
}
