/**
 * An approval request reaches the call wrapped for a chat: a "📋 *Permissão solicitada*" header and a
 * "react to approve" footer. A call approves with a tap, so the wrapper is removed and only the
 * request stays.
 *
 * The request itself is never rewritten: it can be a shell command, where `*` and `_` are part of
 * what the person is agreeing to. The digest the server checks is echoed from the event, never
 * recomputed here.
 */

const HEADER = /^\s*📋?\s*\*([^*\n]{1,60})\*(?:\s*\(de\s+_?([^_)\n]{1,80})_?\))?[ \t]*\n+/u;
const FOOTER = /\n+[ \t]*_[^_\n]*(?:reaja|react)[^_\n]*_\s*$/iu;

export interface CleanApproval {
  title: string;
  text: string;
  /** Agent that asked on behalf of the session, when the request was delegated. */
  from?: string;
}

export function cleanApprovalText(raw: string): CleanApproval {
  let text = String(raw ?? "").replace(/\r\n/g, "\n");
  let title = "";
  let from: string | undefined;
  const header = HEADER.exec(text);
  if (header) {
    title = header[1]!.trim();
    from = header[2]?.trim() || undefined;
    text = text.slice(header[0].length);
  }
  text = text.replace(FOOTER, "");
  return { title, text: text.replace(/^\n+|\s+$/g, ""), ...(from ? { from } : {}) };
}
