import { describe, expect, it } from "vitest";
import { describeTool, plainToolName } from "../../src/core/tools.js";

describe("describeTool", () => {
  it.each([
    ["Bash", "command"],
    ["Read", "read"],
    ["Grep", "search"],
    ["Glob", "search"],
    ["Edit", "edit"],
    ["Write", "edit"],
    ["WebSearch", "web"],
    ["WebFetch", "web"],
    ["mcp__calendar__list_events", "calendar"],
    ["mcp__whatsapp__search", "messages"],
    ["mcp__gmail__send", "mail"],
    ["TodoWrite", "tasks"],
    ["Agent", "helper"],
    ["update_plan", "plan"],
    ["apply_patch", "edit"],
    ["shell", "command"],
    ["mcp__ravi__pages_ship", "page"],
    ["SomethingNew", "other"],
  ])("%s is %s", (name, activity) => {
    expect(describeTool(name).activity).toBe(activity);
  });

  it("handles a missing name", () => {
    expect(describeTool(undefined)).toEqual({ activity: "other", plain: "" });
    expect(describeTool("  ")).toEqual({ activity: "other", plain: "" });
  });
});

describe("plainToolName", () => {
  it("reads like words", () => {
    expect(plainToolName("mcp__calendar__list_events")).toBe("calendar list events");
    expect(plainToolName("WebSearch")).toBe("Web Search");
    expect(plainToolName("Bash")).toBe("Bash");
  });
});
