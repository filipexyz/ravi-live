import type { ComponentChild } from "preact";
import { clock } from "../../core/budget.js";
import { type Language, money, type Words } from "../lib/words.js";

/** `m:ss` since a moment, never negative. */
export function since(now: number, from: number | undefined): string {
  return clock(from === undefined ? 0 : Math.max(0, (now - from) / 1000));
}

/** How long a finished step took: `<1 s`, `3 s`, and `m:ss` from a minute up. */
export function stepTime(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 0.95) return "<1 s";
  if (seconds < 59.5) return `${Math.round(seconds)} s`;
  return clock(Math.round(seconds));
}

/** Costs are estimates, and say so. */
export function estimate(language: Language, usd: number): string {
  return `~${money(language, usd)}`;
}

/** The number alone, for "1,72 de 2,00". */
export function amount(language: Language, usd: number): string {
  const text = Math.max(0, usd).toFixed(2);
  return language === "en" ? text : text.replace(".", ",");
}

/** `127.0.0.1:4211` from the saved address. */
export function hostOf(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return address;
  }
}

/** When a call ended, the way a person would say it: today, yesterday, days ago, then the date. */
export function whenEnded(words: Words, language: Language, endedAt: number, now: number): string {
  const day = (at: number) => {
    const date = new Date(at);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  };
  const days = Math.round((day(now) - day(endedAt)) / 86_400_000);
  if (days <= 0) return words("recent.today");
  if (days === 1) return words("recent.yesterday");
  if (days < 7) return words("recent.daysAgo", { n: days });
  return new Intl.DateTimeFormat(language, { day: "numeric", month: "short" }).format(new Date(endedAt));
}

/**
 * A sentence from the catalog with something that is not plain text in the middle: `{name}` in the
 * sentence is replaced by the element given for it.
 */
export function rich(text: string, parts: Record<string, ComponentChild>): ComponentChild[] {
  return text.split(/(\{\w+\})/g).map((piece) => {
    const name = /^\{(\w+)\}$/.exec(piece)?.[1];
    return name && name in parts ? parts[name] : piece;
  });
}

/** Names longer than this are cut in the middle, not at the end. */
const LONG_NAME = 24;

/**
 * A long device name in two pieces: the first gives way, the second always shows. Two inputs of
 * one interface differ at the end ("Scarlett 18i20 … 1+2"), which a cut at the right throws away.
 */
export function splitName(name: string): { head: string; tail: string } {
  if (name.length <= LONG_NAME) return { head: name, tail: "" };
  const space = name.lastIndexOf(" ");
  // The last word when it is short; else the last few letters.
  const cut = space > 0 && name.length - space <= 9 ? space : name.length - 5;
  return { head: name.slice(0, cut), tail: name.slice(cut) };
}
