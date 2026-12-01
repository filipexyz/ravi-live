/**
 * The session reports each tool by its raw name (`Bash`, `Read`, `mcp__calendar__list_events`).
 * `describeTool` turns the common ones into a short activity a person understands and keeps the
 * raw name available for anyone who wants it.
 */

export type ToolActivity =
  | "command"
  | "read"
  | "edit"
  | "search"
  | "web"
  | "page"
  | "calendar"
  | "messages"
  | "mail"
  | "tasks"
  | "contacts"
  | "data"
  | "media"
  | "helper"
  | "plan"
  | "other";

export interface ToolDescription {
  activity: ToolActivity;
  /** Readable form of the raw name, for the "other" case and for tooltips. */
  plain: string;
}

const RULES: Array<[RegExp, ToolActivity]> = [
  [/calendar|agenda|event|meeting/, "calendar"],
  [/whatsapp|slack|telegram|discord|sessions?[_ ]send|message|inbox/, "messages"],
  [/mail|gmail|outlook/, "mail"],
  [/web[_ ]?search|websearch|browser|web[_ ]?fetch|webfetch|fetch[_ ]?url|url/, "web"],
  [/pages?[_ ](ship|publish|read)|ravi[_ ]pages/, "page"],
  [/bases?[_ ]|rows|sql|query|database/, "data"],
  [/contact/, "contacts"],
  [/task|todo/, "tasks"],
  [/update[_ ]plan|plan/, "plan"],
  [/image|audio|video|transcri|tts|speech/, "media"],
  [/^agent$|subagent|spawn|delegate/, "helper"],
  [/bash|shell|exec|command|terminal/, "command"],
  [/apply[_ ]patch|write|edit|patch/, "edit"],
  [/grep|glob|search|find|list[_ ]dir|^ls$/, "search"],
  [/read|view|open|cat/, "read"],
];

export function describeTool(rawName: string | undefined): ToolDescription {
  const raw = (rawName ?? "").trim();
  if (!raw) return { activity: "other", plain: "" };
  const plain = plainToolName(raw);
  const key = plain.toLowerCase();
  for (const [pattern, activity] of RULES) {
    if (pattern.test(key)) return { activity, plain };
  }
  return { activity: "other", plain };
}

/** `mcp__calendar__list_events` -> `calendar list events`; `WebSearch` -> `Web Search`. */
export function plainToolName(raw: string): string {
  let name = raw.trim();
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) name = `${mcp[1]} ${mcp[2]}`;
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.:/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
