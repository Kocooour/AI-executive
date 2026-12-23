/**
 * Deterministic resolution of Czech relative dates ("zítra", "příští úterý", "za týden").
 * Local models miscount days in a calendar list, so the server resolves these phrases
 * itself and hands the model the finished date (issue #553).
 */

export interface ResolvedRelativeDate {
  phrase: string;
  date: string; // YYYY-MM-DD
  weekday: string;
}

export const CZ_WEEKDAYS = ["neděle", "pondělí", "úterý", "středa", "čtvrtek", "pátek", "sobota"];

// Stems of weekday forms used after "v/ve" and "příští" (nominative and accusative).
const WEEKDAY_FORMS: Array<[RegExp, number]> = [
  [/^pondělí$/, 1],
  [/^úterý$/, 2],
  [/^střed[auy]$/, 3],
  [/^čtvrtek$/, 4],
  [/^pátek$/, 5],
  [/^sobot[auy]$/, 6],
  [/^neděl[ei]$/, 0],
];
const WEEKDAY = "pondělí|úterý|střed[auy]|čtvrtek|pátek|sobot[auy]|neděl[ei]";
const SMALL_NUMBERS: Record<string, number> = { jeden: 1, jednu: 1, dva: 2, dvě: 2, tři: 3, čtyři: 4, pět: 5 };

// Letters on either side mean the phrase is part of another word.
const L = "(?<![\\p{L}\\p{N}])";
const R = "(?![\\p{L}\\p{N}])";
// Not followed by an explicit day-and-month date.
const NO_DATE = "(?!\\s*,?\\s*\\d{1,2}\\s*\\.)";

type Rule = { re: RegExp; offset: (m: RegExpExecArray, todayDow: number, text: string) => number | null };

// Past-tense markers: "V úterý jsem byl u lékaře" must not become next Tuesday.
// "jsem" can also be present tense ("v úterý jsem v Praze"); skipping then only drops a hint.
const PAST = new RegExp(`${L}(?:jsem|jsi|jsme|jste|byl[aoiy]?|minul\\p{L}*)${R}`, "iu");

function sentenceAt(text: string, index: number): string {
  const start = Math.max(text.lastIndexOf(".", index), text.lastIndexOf("!", index), text.lastIndexOf("?", index), text.lastIndexOf("\n", index)) + 1;
  const ends = [".", "!", "?", "\n"].map((c) => text.indexOf(c, index)).filter((i) => i >= 0);
  return text.slice(start, ends.length ? Math.min(...ends) : text.length);
}

const RULES: Rule[] = [
  { re: new RegExp(`${L}(?:dnes|dneska|dnešek|dnešní den)${R}`, "giu"), offset: () => 0 },
  { re: new RegExp(`${L}(?:zítra|zítřek)${R}`, "giu"), offset: () => 1 },
  { re: new RegExp(`${L}pozítří${R}`, "giu"), offset: () => 2 },
  { re: new RegExp(`${L}včera${R}`, "giu"), offset: () => -1 },
  { re: new RegExp(`${L}předevčírem${R}`, "giu"), offset: () => -2 },
  // Not when a weekday follows: "za týden v úterý" is handled (or deliberately skipped) as a whole.
  { re: new RegExp(`${L}za\\s+týden${R}(?!\\s+(?:v|ve)\\s+(?:${WEEKDAY})${R})`, "giu"), offset: () => 7 },
  {
    re: new RegExp(`${L}za\\s+(\\d{1,3}|jeden|dva|dvě|tři|čtyři|pět)\\s+(?:týden|týdny|týdnů)${R}`, "giu"),
    offset: (m) => 7 * count(m[1]),
  },
  {
    re: new RegExp(`${L}za\\s+(\\d{1,3}|jeden|dva|dvě|tři|čtyři|pět)\\s+(?:den|dny|dní|dnů)${R}`, "giu"),
    offset: (m) => count(m[1]),
  },
  // "příští týden v úterý", "za týden ve středu": that day in next calendar week (Monday–Sunday).
  {
    re: new RegExp(`${L}(?:příští|za)\\s+týden\\s+(?:v|ve)\\s+(${WEEKDAY})${NO_DATE}${R}`, "giu"),
    offset: (m, todayDow) => {
      const dow = weekdayOf(m[1]);
      if (dow === null) return null;
      const toNextMonday = ((8 - todayDow) % 7) || 7;
      return toNextMonday + ((dow + 6) % 7);
    },
  },
  // "příští úterý", "v úterý", "ve středu": the nearest such day after today (1–7 days ahead).
  // Same reading as the accepted eval (T7a/T7c): on Thursday, "příští úterý" is 5 days ahead.
  // A weekday followed by an explicit date ("ve čtvrtek 25. 12.") is left to that date.
  {
    re: new RegExp(`${L}(příští|přístí|v|ve)\\s+(${WEEKDAY})${NO_DATE}${R}`, "giu"),
    offset: (m, todayDow, text) => {
      const dow = weekdayOf(m[2]);
      if (dow === null) return null;
      // "v úterý" in a past-tense sentence is a past day: leave it to the model.
      if (!/^př/i.test(m[1]) && PAST.test(sentenceAt(text, m.index))) return null;
      return ((dow - todayDow + 6) % 7) + 1;
    },
  },
];

function count(word: string): number {
  const lower = word.toLowerCase();
  return /^\d+$/.test(lower) ? Number(lower) : SMALL_NUMBERS[lower] ?? 0;
}

function weekdayOf(form: string): number | null {
  const lower = form.toLowerCase();
  for (const [re, dow] of WEEKDAY_FORMS) if (re.test(lower)) return dow;
  return null;
}

function localToday(now: Date, timeZone: string): { y: number; m: number; d: number } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const [y, m, d] = f.format(now).split("-").map(Number);
  return { y, m, d };
}

/** Relative date phrases in `text`, in order of appearance, each resolved against today's date in `timeZone`. */
export function resolveRelativeDates(text: string, now: Date = new Date(), timeZone = "Europe/Prague"): ResolvedRelativeDate[] {
  const { y, m, d } = localToday(now, timeZone);
  const todayDow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const found: Array<{ start: number; end: number; item: ResolvedRelativeDate }> = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    for (let match = rule.re.exec(text); match; match = rule.re.exec(text)) {
      const offset = rule.offset(match, todayDow, text);
      if (offset === null || offset > 366) continue;
      const day = new Date(Date.UTC(y, m - 1, d + offset));
      found.push({
        start: match.index,
        end: match.index + match[0].length,
        // Collapse whitespace: the phrase is echoed into the system prompt.
        item: { phrase: match[0].replace(/\s+/g, " "), date: day.toISOString().slice(0, 10), weekday: CZ_WEEKDAYS[day.getUTCDay()] },
      });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const result: ResolvedRelativeDate[] = [];
  const seen = new Set<string>();
  let lastEnd = -1;
  for (const f of found) {
    if (f.start < lastEnd) continue; // overlaps a longer phrase already taken
    lastEnd = f.end;
    const key = `${f.item.phrase.toLowerCase()}|${f.item.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(f.item);
  }
  return result.slice(0, 10);
}

/** One sentence for the system prompt, or "" when the text has no relative dates. */
export function relativeDatesHint(text: string, now: Date = new Date(), timeZone = "Europe/Prague"): string {
  const items = resolveRelativeDates(text, now, timeZone);
  if (!items.length) return "";
  const list = items.map((i) => `„${i.phrase}“ = ${i.weekday} ${i.date}`).join(", ");
  return `Relativní data z dotazu jsou už přepočtená: ${list}. Použij přesně tato data, nepočítej je znovu.`;
}

// Not inside a word, number, path, query or file name (also "name (date).ext"); a sentence-final "." may follow.
const ISO_DATE = /(?<![\p{L}\p{N}\p{M}\-\/_=.&#])(\d{4})-(\d{2})-(\d{2})(?![\p{L}\p{N}\p{M}\-\/_=&#]|[)\]'"’]*\.[\p{L}\p{N}])/gu;
// A URL token: optional opening punctuation, then a scheme or "www." at the very start of the token.
const URL_START = /^[^\p{L}\p{N}]*(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/iu;

function convertIsoDates(text: string): string {
  return text.replace(ISO_DATE, (match, y: string, m: string, d: string) => {
    const year = Number(y), month = Number(m), day = Number(d);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return match;
    return `${day}. ${month}. ${year}`;
  });
}

/** Formats running prose of a model answer: ISO dates become the Czech form "29. 12. 2026".
 * Guaranteed unchanged: whole URL tokens, timestamps, IDs, paths, queries, hyphen-joined ranges and
 * file names where the date touches the name or extension ("report_2026-12-29.pdf",
 * "report (2026-12-29).pdf"). Any other text, including a file name with words between the date and
 * its extension, is treated as prose. One pass over whitespace-separated tokens (linear time). */
export function czechDates(text: string): string {
  return text.replace(/\S+/gu, (token) => (URL_START.test(token) ? token : convertIsoDates(token)));
}
