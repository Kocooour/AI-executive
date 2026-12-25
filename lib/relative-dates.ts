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

export interface ResolvedPeriod {
  phrase: string;
  from: string; // YYYY-MM-DD, inclusive
  to: string;
}

// Nominative and oblique forms used in "v listopadu", "za listopad", "od 1. listopadu", "4. listopadem".
const MONTHS = [
  "led(?:en|na|nu|nem)", "únor(?:a|u|em)?", "břez(?:en|na|nu|nem)", "dub(?:en|na|nu|nem)",
  "květ(?:en|na|nu|nem)", "červ(?:en|na|nu|nem)", "červen(?:ec|ce|ci|cem)", "srp(?:en|na|nu|nem)",
  "září(?:m)?", "říj(?:en|na|nu|nem)", "listopad(?:u|em)?", "prosin(?:ec|ce|ci|cem)",
];
const MONTH = MONTHS.join("|");
const MONTH_FORMS = MONTHS.map((form) => new RegExp(`^(?:${form})$`, "iu"));
// "loni v listopadu" and "v listopadu loňského roku" name the year as well as a number does.
const YEAR_NAME = "v?loni|letos|(?:minulého|loňského|letošního|tohoto)\\s+roku|(?:minulý|loňský|tento|letošní)\\s+rok|(?:minulém|loňském|tomto|letošním)\\s+roce";
const YEAR = `(?:\\s*(20\\d{2}|(?:${YEAR_NAME})${R}))?`;
const YEAR_BEFORE = new RegExp(`${L}(${YEAR_NAME})\\s+(?:(?:v|ve|za|od|mezi|během)\\s+)?$`, "iu");
const ANY_YEAR = new RegExp(`${L}(?:(?:19|20)\\d{2}|předloni|v?loni|letos|loňsk\\p{L}+|letošn\\p{L}+|rok(?:u|em)?|roce)${R}`, "iu");
// Words that change what the following period means: "do listopadu", "koncem listopadu", "na leden".
const BEFORE = new RegExp(`${L}(od|do|až|po|před|na|kon(?:ec|ce|ci|cem)|začát\\p{L}+|polovin\\p{L}+|půl\\p{L}*|týd\\p{L}+)\\s+$`, "iu");
const UNTIL_NOW = new RegExp(`^\\s+do\\s+(?:dnes(?:ka)?|dneška|teď|současnosti)${R}`, "iu");
// A day with its month in words or digits: "4. listopadu 2025", "4. 11. 2025".
const DAY_MONTH = `(\\d{1,2})\\.\\s*(?:(${MONTH})${R}|(\\d{1,2})\\.)${YEAR}`;
const RANGE = new RegExp(
  `${L}(?<![-–])(?:(od|mezi)\\s+)?(\\d{1,2})(?:\\.(?:\\s*(?:(${MONTH})${R}|(\\d{1,2})\\.)${YEAR})?|(?=\\s*(?:do|až|[-–])))\\s*(do|a|až|[-–])\\s*${DAY_MONTH}${R}`, "giu");
const MONTH_RANGE = new RegExp(
  `${L}(?:(od|mezi)\\s+)?(${MONTH})${R}${YEAR}\\s*(do|a|až|[-–])\\s*(${MONTH})${R}${YEAR}${R}`, "giu");
const SINGLE_DAY = new RegExp(`${L}${DAY_MONTH}${R}`, "giu");
const WHOLE_MONTH = new RegExp(`${L}(${MONTH})${R}${YEAR}${R}`, "giu");
const NAMED = new RegExp(
  `${L}(tento|tohoto|tomto|minul(?:ý|ého|ém)|posledních?\\s+(\\d{1,3}))\\s+(týden|týdne|týdnu|měsíc|měsíce|měsíci|rok|roku|roce|dní|dnů|dny)${R}`, "giu");
const YEAR_WORD = new RegExp(`${L}(letos|loni|vloni)${R}`, "giu");

type Period = [from: string, to: string];

/**
 * Periods and absolute dates in a question about the past ("minulý měsíc", "od 1. do 30. listopadu 2025").
 * The local model mistakes Czech month names, so it gets finished ISO dates for tool arguments.
 * A date without a year is resolved to its last occurrence, and only in a past-tense sentence.
 * The model is told to use the result as it is, so one unclear phrase drops all of them.
 * `pastYear`: the text follows up on a past period of that year ("a v říjnu?"), so it needs no past-tense verb.
 */
export function resolvePeriods(text: string, now: Date = new Date(), timeZone = "Europe/Prague", pastYear?: number): ResolvedPeriod[] {
  const { y, m, d } = localToday(now, timeZone);
  const iso = (year: number, month: number, day: number) =>
    new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
  const today = iso(y, m, d);
  const monthOf = (word?: string, digits?: string) =>
    word ? MONTH_FORMS.findIndex((form) => form.test(word)) + 1 : Number(digits);
  const valid = (year: number, month: number, day: number) =>
    month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
  const before = (index: number) => text.slice(Math.max(0, index - 40), index);

  let unclear = false;
  const found: Array<{ start: number; end: number; item: ResolvedPeriod | null }> = [];
  // The year next to the date, else the last one in which `month`/`day` is not in the future.
  const yearOf = (given: string | undefined, month: number, day: number, match: RegExpExecArray): number | null => {
    const named = given ? null : YEAR_BEFORE.exec(before(match.index));
    if (named) {
      const start = match.index - named[0].length;
      found.push({ start, end: start + named[1].length, item: null });
    }
    const year = given ?? named?.[1];
    if (year) return /^\d/.test(year) ? Number(year) : /^(?:letos|to)/iu.test(year) ? y : y - 1;
    if (pastYear === undefined && !PAST.test(sentenceAt(text.replace(/(\d)\./g, "$1 "), match.index))) return null;
    // "v listopadu víc než loni", "4. 11. 25": some year is there, but not one we can assign.
    if (ANY_YEAR.test(text) || /^\s*\d/.test(text.slice(match.index + match[0].length)) ||
        /(?:^|\s)na\s+$/iu.test(before(match.index))) unclear = true;
    if (pastYear !== undefined && pastYear < y) return pastYear;
    return iso(y, month, day) <= today ? y : y - 1;
  };
  const each = (re: RegExp, resolve: (match: RegExpExecArray) => Period | null, single = true) => {
    re.lastIndex = 0;
    for (let match = re.exec(text); match; match = re.exec(text)) {
      const start = match.index, end = start + match[0].length;
      // Patterns run from the longest, so a part of a phrase already taken is not reported again.
      if (found.some((f) => start < f.end && end > f.start)) continue;
      let period = resolve(match);
      const word = single && period ? BEFORE.exec(before(start))?.[1].toLowerCase() : undefined;
      if (period && word) {
        // "od listopadu" runs until today; other words before a period change it in ways we do not resolve.
        const after = text.slice(end);
        if (word === "od" && period[0] <= today && (UNTIL_NOW.test(after) || !/^\s*(?:do|až|[-–])(?!\p{L})/iu.test(after))) {
          period = [period[0], today];
        } else if (word !== "na") unclear = true;
      }
      const phrase = (word === "od" ? "od " : "") + match[0].replace(/\s+/g, " ");
      // An unresolved phrase is taken too: half of an invalid range must not become a date.
      found.push({ start, end, item: period && { phrase, from: period[0], to: period[1] } });
    }
  };
  // The start and end year of a range; a year given once belongs to both ends.
  const years = (fromYear: string | undefined, toYear: string | undefined, fromMonth: number, toMonth: number,
    toDay: number, match: RegExpExecArray): [number, number] | null => {
    const wraps = fromMonth > toMonth ? 1 : 0;
    if (fromYear && !toYear) {
      const from = yearOf(fromYear, fromMonth, 1, match);
      return from === null ? null : [from, from + wraps];
    }
    const to = yearOf(toYear, toMonth, toDay, match);
    if (to === null) return null;
    const from = fromYear ? yearOf(fromYear, fromMonth, 1, match) : to - wraps;
    return from === null ? null : [from, to];
  };
  const ordered = (from: string, to: string): Period | null => (from <= to ? [from, to] : null);
  // "1. listopadu a 2. prosince" are two dates, only "mezi … a …" is a range.
  const isList = (opening: string | undefined, joint: string) => joint.toLowerCase() === "a" && !/^mezi$/iu.test(opening ?? "");

  each(RANGE, (match) => {
    const [, opening, fromDay, fromWord, fromDigits, fromYear, joint, toDay, toWord, toDigits, toYear] = match;
    if (isList(opening, joint)) {
      unclear = true;
      return null;
    }
    const toMonth = monthOf(toWord, toDigits);
    const fromMonth = fromWord || fromDigits ? monthOf(fromWord, fromDigits) : toMonth;
    const range = years(fromYear, toYear, fromMonth, toMonth, Number(toDay), match);
    if (!range || !valid(range[0], fromMonth, Number(fromDay)) || !valid(range[1], toMonth, Number(toDay))) return null;
    return ordered(iso(range[0], fromMonth, Number(fromDay)), iso(range[1], toMonth, Number(toDay)));
  }, false);
  each(MONTH_RANGE, (match) => {
    const [, opening, fromWord, fromYear, joint, toWord, toYear] = match;
    if (isList(opening, joint)) {
      unclear = true;
      return null;
    }
    const fromMonth = monthOf(fromWord), toMonth = monthOf(toWord);
    const range = years(fromYear, toYear, fromMonth, toMonth, 1, match);
    return range && ordered(iso(range[0], fromMonth, 1), iso(range[1], toMonth + 1, 0));
  }, false);
  each(SINGLE_DAY, (match) => {
    const month = monthOf(match[2], match[3]), day = Number(match[1]);
    const year = yearOf(match[4], month, day, match);
    return year !== null && valid(year, month, day) ? [iso(year, month, day), iso(year, month, day)] : null;
  });
  each(WHOLE_MONTH, (match) => {
    const month = monthOf(match[1]);
    const year = yearOf(match[2], month, 1, match);
    return year === null ? null : [iso(year, month, 1), iso(year, month + 1, 0)];
  });
  each(NAMED, (match) => {
    const past = /^minul/iu.test(match[1]) ? 1 : 0;
    const unit = match[3].toLowerCase();
    if (match[2]) return /^d/.test(unit) && Number(match[2]) > 0 ? [iso(y, m, d - Number(match[2]) + 1), today] : null;
    if (/^d/.test(unit)) return null;
    if (/^m/.test(unit)) return [iso(y, m - past, 1), iso(y, m - past + 1, 0)];
    if (/^r/.test(unit)) return [iso(y - past, 1, 1), iso(y - past, 12, 31)];
    const monday = d - ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) - 7 * past;
    return [iso(y, m, monday), iso(y, m, monday + 6)];
  });
  each(YEAR_WORD, (match) => {
    const year = /^letos$/iu.test(match[1]) ? y : y - 1;
    return [iso(year, 1, 1), iso(year, 12, 31)];
  });
  if (unclear) return [];
  return found.sort((a, b) => a.start - b.start).flatMap((f) => f.item ?? []).slice(0, 10);
}

/** One sentence for the system prompt, or "" when the text names no period. */
export function periodsHint(text: string, now: Date = new Date(), timeZone = "Europe/Prague"): string {
  return periodsSentence(resolvePeriods(text, now, timeZone));
}

function periodsSentence(items: readonly ResolvedPeriod[]): string {
  if (!items.length) return "";
  const list = items.map((i) => `„${i.phrase}“ = od ${i.from} do ${i.to}`).join(", ");
  return `Období z dotazu jsou už přepočtená: ${list}. Použij přesně tato data, nepočítej je znovu.`;
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "");
// Forms of a follow-up we understand. Any other wording gets no period: the model still sees the conversation.
const TOPIC = "(?:za|na|o|u|v|ve|pro|s|z)\\s+(?!(?:co|čem|cem|čeho|ceho|čím|cim|kolik|koho|kom|kým|kym)(?!\\p{L}))\\p{L}+(?:\\s+\\p{L}+)?";
const END = "\\s*[?.!]*\\s*$";
// "A za dopravu?", "A kolik jsem utratil za dopravu?", "Zkontroluj to znovu." (without diacritics)
const SAME_PERIOD = new RegExp(`^\\s*(?:a\\s+(?:co\\s+|kolik\\s+)?${TOPIC}|(?:prosim\\s+)?(?:zkus|zkontroluj|over|prepocitej)\\s+(?:to\\s+)?(?:prosim\\s+)?(?:znovu|jeste\\s+jednou))${END}`, "iu");
const SAME_PAST = /^\s*a\s+kolik\s/iu;
// "A v říjnu?", "A od 1. do 15. října?"
const OTHER_MONTH = new RegExp(`^\\s*a\\s+(?:co\\s+)?(?:(?:v|ve|za)\\s+)?(?:(?:od|mezi)\\s+)?(?:\\d|(?:${MONTH})${R})`, "iu");
const ONLY_TOPIC = new RegExp(`^\\s*a\\s+(?:co\\s+)?(?:(?:v|ve|za)\\s+)?#(?:\\s+${TOPIC})?${END}`, "iu"); // "#" stands for the period
const MONTH_OR_DAY = new RegExp(`\\d\\.|${L}(?:${MONTH})${R}`, "iu");
// "A loni?", "A co loni za dopravu?" after a question about November mean last November.
const OTHER_YEAR = new RegExp(`^\\s*(?:a\\s+)?(?:co\\s+)?(?:v?loni|letos)(?:\\s+${TOPIC})?${END}`, "iu");
const YEAR_PHRASE = /^(?:v?loni|letos)$/iu;
const WHOLE = /(?<!\p{L})(?:celkem|celkov\p{L}+|cel(?:y|eho|em|ou|e))(?!\p{L})/iu;
// Now or the future: never about an earlier period.
const NOT_PAST = /(?<!\p{L})(?:zbyv\p{L}*|zustat\p{L}*|mam|mame|je|jsou|bud\p{L}+|ceka)(?!\p{L})/iu;
// Any mention of time, without diacritics. An unresolved one must not be replaced by an older period.
const TIME = new RegExp("\\d|(?<!\\p{L})(?:" +
  "led(?:en|n)\\p{L}*|unor\\p{L}*|brez(?:en|n)\\p{L}*|dub(?:en|n)\\p{L}*|kvet(?:en|n)\\p{L}*|maj[ie]?|cerv(?:en|n)\\p{L}*|" +
  "srp(?:en|n)\\p{L}*|zari\\p{L}*|rij(?:en|n)\\p{L}*|listopad\\p{L}*|prosin\\p{L}*|" +
  "dnes\\p{L}*|vcer\\p{L}*|predevcirem|zitr\\p{L}*|pozitri|ted|nyni|aktualn\\p{L}+|soucasn\\p{L}+|" +
  "pristi\\p{L}*|minul\\p{L}*|posledn\\p{L}+|predchoz\\p{L}+|predlon\\p{L}*|v?loni|lonsk\\p{L}+|letos\\p{L}*|" +
  "den|dne|dni|dnu|dny|dnech|tyd\\p{L}+|vikend\\p{L}*|mesi\\p{L}+|rok\\p{L}*|roce|rocni|let|ctvrt\\p{L}*|kvartal\\p{L}*|polo[lv]\\p{L}+|" +
  "jar[aoeun]\\p{L}*|let[aeno]\\p{L}*|podzim\\p{L}*|zim\\p{L}+|vanoc\\p{L}*|velikono\\p{L}+|silvestr\\p{L}*|prazdnin\\p{L}*|svat[ce]\\p{L}+|svatk\\p{L}+|" +
  "ponde\\p{L}+|uter\\p{L}+|stred[auyo]\\p{L}*|pat(?:ek|k\\p{L}+)|sobot\\p{L}*|nedel\\p{L}*|rano|dopoledne|odpoledne|vecer|" +
  "kdy|naposled\\p{L}*|poprve|nedavno|driv\\p{L}*|predtim|potom|pak|dosud|zatim|jindy|dob[aeuy]|tento|tenhle|zacat\\p{L}+|kon(?:ec|ce|cem)|" +
  "dalsi\\p{L}*|nasleduj\\p{L}*|predesl\\p{L}*|tamt\\p{L}+|prvni\\p{L}*|druh[yeao]\\p{L}*|treti\\p{L}*|pat[yeao]\\p{L}*|sest\\p{L}+|sedm\\p{L}+|osm\\p{L}+|devat\\p{L}+|desat\\p{L}+|" +
  "jedenact\\p{L}*|dvanact\\p{L}*|pulro\\p{L}+|advent\\p{L}*|mikulas\\p{L}*|valentyn\\p{L}*|covid\\p{L}*|dote[dc]|doposud|tenkrat|tehdy|" +
  "narozenin\\p{L}*|zivot\\p{L}*|dovolen\\p{L}+" +
  ")(?!\\p{L})", "iu");

/** Longer questions are not matched against the others, to bound the work on six of them. */
const MAX_FOLLOW_UP = 500;

/** periodsHint for the last question of a conversation: its own period, else the one it follows up on.
 * In doubt there is no hint, as for a single question. */
export function conversationPeriods(
  earlier: readonly { question: string; at: Date }[], question: string, now: Date, timeZone = "Europe/Prague",
): { hint: string; inherited: boolean } {
  // `known` is what a follow-up may refer to; `vague` says that a time was mentioned, but we lost track of it.
  let known: ResolvedPeriod[] = [], periods: ResolvedPeriod[] = [], past = false, vague = false, inherited = false;
  for (const [index, { question: asked, at }] of [...earlier, { question, at: now }].entries()) {
    if (earlier.length && asked.length > MAX_FOLLOW_UP) { // too long to be a follow-up, or to refer to one
      periods = index === earlier.length ? resolvePeriods(asked, at, timeZone) : [];
      known = [];
      vague = true;
      past = inherited = false;
      continue;
    }
    const text = asked.trim().replace(/\s+/g, " "), plain = fold(text);
    const without = (items: readonly ResolvedPeriod[]) => items.reduce((left, { phrase }) => left.replace(phrase, "#"), text);
    const hasTime = TIME.test(plain), follows = /^a /iu.test(text) && !NOT_PAST.test(plain);
    const own = resolvePeriods(asked, at, timeZone);
    const monthOnly = !ANY_YEAR.test(text) && own.every(({ phrase }) => MONTH_OR_DAY.test(phrase));
    let continues = false;
    inherited = false;
    periods = own;
    if (own.length === 1 && YEAR_PHRASE.test(own[0].phrase) && (known.length || vague) &&
        (follows || OTHER_YEAR.test(text)) && !WHOLE.test(plain)) {
      periods = OTHER_YEAR.test(text) && !TIME.test(fold(without(own))) ? inYear(known, own[0]) : [];
      continues = true;
    } else if (known.length && !hasTime && !NOT_PAST.test(plain) &&
        (SAME_PERIOD.test(plain) || (past && SAME_PAST.test(plain) && PAST.test(text)))) {
      periods = known;
      inherited = continues = true;
    } else if (past && known.length && follows && monthOnly && (own.length || OTHER_MONTH.test(text))) {
      periods = sameYear(known, asked, at, timeZone);
      // Without a past-tense verb only "A v říjnu?" or "A v říjnu za dopravu?" is surely about the past.
      if (TIME.test(fold(without(periods))) || (!own.length && !ONLY_TOPIC.test(without(periods)))) periods = [];
      continues = true;
    } else if (own.length && (known.length || vague) &&
        ((follows && vague && monthOnly) || ((monthOnly || YEAR_PHRASE.test(own[0].phrase)) && /(?<!\p{L})to(?!\p{L})/iu.test(text) && !WHOLE.test(plain)))) {
      periods = []; // "Kolik to bylo v říjnu?" refers to something we cannot place in time.
    }
    const partial = !inherited && TIME.test(fold(without(periods)));
    vague = partial || (!periods.length && (vague || known.length > 0));
    known = partial ? [] : periods;
    past = PAST.test(text.replace(/minul\p{L}*/giu, " ")) || (continues && past);
  }
  return { hint: periodsSentence(periods), inherited: inherited && periods.length > 0 };
}

/** "A v říjnu?" in the year the conversation is about, or none when that year is not clear. */
function sameYear(previous: readonly ResolvedPeriod[], text: string, at: Date, timeZone: string): ResolvedPeriod[] {
  const [{ from, to }] = previous, year = Number(to.slice(0, 4));
  if (previous.some((item) => Number(item.from.slice(0, 4)) !== year || Number(item.to.slice(0, 4)) !== year)) return [];
  const periods = resolvePeriods(text, at, timeZone, year);
  if (periods.some((item) => Number(item.from.slice(0, 4)) !== year || Number(item.to.slice(0, 4)) !== year)) return [];
  if (from.endsWith("-01-01") && to.endsWith("-12-31")) return periods;
  // January after December may well be the next one.
  const month = (date: string) => Number(date.slice(5, 7));
  return periods.some((item) => Math.abs(month(item.from) - month(from)) > 6) ? [] : periods;
}

/** The same days in the year named by `named`, or none when a period crosses years. */
function inYear(periods: readonly ResolvedPeriod[], named: ResolvedPeriod): ResolvedPeriod[] {
  const year = Number(named.from.slice(0, 4));
  if (periods.some(({ from, to }) => from.slice(0, 4) !== to.slice(0, 4))) return [];
  const move = (date: string) => {
    const [, month, day] = date.split("-").map(Number);
    const lastDay = (of: number) => new Date(Date.UTC(of, month, 0)).getUTCDate();
    // The end of February stays the end of February.
    const target = day === lastDay(Number(date.slice(0, 4))) ? lastDay(year) : day;
    return new Date(Date.UTC(year, month - 1, target)).toISOString().slice(0, 10);
  };
  return periods.map(({ phrase, from, to }) => ({
    phrase: periods.length > 1 ? `${phrase} ${named.phrase}` : named.phrase, from: move(from), to: move(to),
  }));
}
