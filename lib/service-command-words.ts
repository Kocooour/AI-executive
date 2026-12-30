/** How the fixed rules of the service assistant (such as a new task) read a day at the edge of a message. */
import { calendarTaskTitle } from "./calendar-task-suggestions";
import { foldText } from "./owner-memory";

export const E = "(?![\\p{L}\\p{N}])";
const POLITE = /[\s,.!?]*(?<![\p{L}\p{N}])(?:(?:prosim(?:\s+te)?|diky(?:\s+moc)?|dekuj[iu](?:\s+moc)?)[\s,.!?]*)+$/u;
/** The polite opening of a command, up to its verb. */
export const OPENING = "^(?:(?:ahoj|hej|tak|a|lumi|dobry\\s+den|dobre\\s+rano|dobry\\s+vecer)[\\s,:.!]+)*(?:prosim(?:\\s+te)?[\\s,]+)?" +
  "(?:(?:muzes|mohl[ay]?\\s+bys|chci|potrebuju|chtela?\\s+bych)\\s+)?(?:(?:mi|si|prosim(?:\\s+te)?)[\\s,]+)*";
const WEEKDAYS = [/^nedel/, /^pondel/, /^uter/, /^stred/, /^ctvrt/, /^pat/, /^sobot/];
const WEEKDAY = "(?:pondeli|pondelka|utery|uterka|stred[auy]|ctvrtek|ctvrtka|patek|patku|sobot[auy]|nedel[ei])";
const MONTHS = ["led", "unor", "brez", "dub", "kvet", "cervn", "cervenc", "srp", "zari", "rij", "listopad", "prosin"];
const NUMBER: Record<string, number> = { dva: 2, tri: 3, ctyri: 4, pet: 5, sest: 6, sedm: 7, osm: 8, devet: 9, deset: 10 };
const PLAIN = "(?:dnes(?:ka)?|zitra|zitrek|zitrka|pozitri)";
const AFTER = `za\\s+(?:tyden|(?:\\d{1,3}|${Object.keys(NUMBER).join("|")})\\s+(?:dny|dni|dnu|tydny|tydnu))`;
const DATE = "\\d{1,2}\\s*\\.\\s*(?:(?:0?[1-9]|1[0-2])(?!\\d)\\s*\\.?|(?:ledna|unora|brezna|dubna|kvetna|cervna|cervence|srpna|zari|rijna|listopadu|prosince))(?:\\s*\\d{4})?";
const DAY = `(?:(?:(?<kind>na|v|ve|do)\\s+)?(?:${PLAIN}|${AFTER}|pristi\\s+${WEEKDAY}|(?:${WEEKDAY}\\s+)?${DATE})|(?<kind2>na|v|ve|do)\\s+${WEEKDAY})`;
/** A day the task cannot carry: too vague. */
const VAGUE = "(?:(?:na|do|o)\\s+)?(?:pristi(?:ho|m)?\\s+(?:tyden|tydne|mesic|mesice|rok|roku)|konce\\s+\\p{L}+|vikend(?:u)?|za\\s+(?:mesic|rok|par\\s+\\p{L}+|chvili)|tento\\s+tyden|behem\\s+tydne|do\\s+tydne|v\\s+tydnu)";
export const HOUR_WORDS = "(?:jednu|dve|tri|ctyri|pet|sest|sedm|osm|devet|deset|jedenact|dvanact)";
const TIME = `(?:v|ve|od|do)\\s+(?:\\d{1,2}(?:\\s*[:.]\\s*\\d{2}(?:\\s*(?:h|hod|hodin\\p{L}*))?|\\s*(?:h|hod|hodin\\p{L}*)|)(?!\\s*\\.)|${HOUR_WORDS}(?:\\s+hodin\\p{L}*)?)(?:\\s+(?:rano|dopoledne|odpoledne|vecer))?`;
const REPEAT = "(?:kazd(?:y|ou|e|ych)\\s+\\p{L}+|denne|tydne|mesicne)";
const atEnd = (rule: string) => new RegExp(`(?:^|(?<=[\\s,]))(?:${rule})[\\s,.]*$`, "u");
const atStart = (rule: string) => new RegExp(`^(?:${rule})(?=[\\s,:]|$)`, "u");
/** A rule at either end of the text: inside it the words belong to the name. */
export const EDGES = (rule: string) => [atEnd(rule), atStart(rule)];
export const DAYS = EDGES(DAY), TIMES = [...EDGES(TIME), atEnd("rano|dopoledne|odpoledne|vecer|v\\s+noci")], VAGUES = EDGES(VAGUE), REPEATS = EDGES(REPEAT);

const MONTH = "(?:ledn[au]|unor[au]?|brezn[au]|dubn[au]|kvetn[au]|cervn[au]|cervenc[ei]|srpn[au]|zari|rijn[au]|listopadu|prosinc[ei])";
const ORDINAL_HOUR = "(?:jedne|druhe|treti|ctvrte|pate|seste|sedme|osme|devate|desate|jedenacte|dvanacte)";
const anywhere = (rule: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${rule})${E}`, "u");
/** What may still be a day, a repeat or an hour inside a name the owner has not put in quotation marks. */
const DAY_INSIDE = [
  anywhere(`${PLAIN}|(?:na|v|ve|do|od|k|ke|pred|po|tento|tuto|toto|pristi\\p{L}*|vzdy)\\s+(?:pristi\\p{L}*\\s+)?${WEEKDAY}`),
  anywhere(`(?:\\d{1,2}\\.?|\\p{L}+ho)\\s*${MONTH}|(?:do|od|v|ve|koncem|zacatkem|konci|konce|polovine|poloviny)\\s+(?:${MONTH}|mesice|tydne|roku)|v\\s+tydnu|behem\\s+tydne`),
  anywhere("(?:za|do)\\s+(?:(?:\\d+|\\p{L}+)\\s+)?(?:den|dny|dni|dnu|tyden|tydny|tydnu|mesic|mesice|mesicu|rok|roky|let)"),
  /(?<!\p{N})\d{1,2}\s*\.\s*\d{1,2}\s*\.|(?<![\p{L}\p{N}])(?:na|do|od)\s+\d{1,2}\s*\.$/u, new RegExp(`(?:^|\\s)${WEEKDAY}$`, "u"),
];
const REPEAT_INSIDE = [anywhere(`kazd\\p{L}*\\s+(?:\\d|(?:druh|tret|ctvrt)\\p{L}*|den|dny|tyden|mesic|rok|vikend|rano|vecer|${WEEKDAY})|kazdeho\\s+\\d+|jednou\\s+(?:za|denne|tydne|mesicne|rocne)|ob\\s+(?:den|tyden)|rocne|opakovane|pravidelne|vzdy\\s+(?:v|ve|na|po)`),
  /(?<![\p{L}\p{N}])kazd\p{L}*\s+\d/u];
const HOUR_INSIDE = [anywhere(`(?:v|ve|o|od|do|kolem|okolo|mezi|po|pred)\\s+(?:pul|ctvrt|tri\\s+ctvrte)\\s+(?:na\\s+)?(?:${ORDINAL_HOUR}|${HOUR_WORDS})|(?:v|o)\\s+(?:poledne|pulnoci)|(?:kolem|okolo)\\s+(?:\\d{1,2}|${ORDINAL_HOUR})|v[e]?\\s+\\d{1,2}(?:[:.]\\d{2})?\\s*(?:h|hod|hodin\\p{L}*)|v[e]?\\s+\\d{1,2}[:.]\\d{2}`)];
export const unreadInside = (name: string): "repeat" | "day" | "hour" | null => {
  const found = (rules: readonly RegExp[]) => rules.some(rule => rule.test(name));
  return found(REPEAT_INSIDE) ? "repeat" : found(DAY_INSIDE) ? "day" : found(HOUR_INSIDE) ? "hour" : null;
};

const iso = (date: Date) => date.toISOString().slice(0, 10);
/** The day the phrase names, "past", or null when there is no such day. */
export function dayOf(phrase: string, today: string): string | "past" | null {
  phrase = phrase.replace(/[\s,.]+$/u, "");
  const start = new Date(today + "T00:00:00Z");
  const plus = (days: number) => iso(new Date(start.getTime() + days * 86_400_000));
  const date = /(\d{1,2})\s*\.\s*(?:(\d{1,2})|(\p{L}+))\s*\.?\s*(\d{4})?$/u.exec(phrase);
  if (date) {
    const day = Number(date[1]);
    const month = date[2] ? Number(date[2]) : MONTHS.findIndex(stem => date[3].startsWith(stem)) + 1;
    const make = (year: number) => {
      const made = new Date(Date.UTC(year, month - 1, day));
      return made.getUTCMonth() === month - 1 && made.getUTCDate() === day ? iso(made) : null;
    };
    // "Na pátek 23. 1.": both have to name the same day.
    const said = WEEKDAYS.findIndex(stem => stem.test(phrase.replace(/^(?:na|v|ve|do)\s+/u, "")));
    const agrees = (made: string | null) => made !== null && (said < 0 || new Date(made + "T00:00:00Z").getUTCDay() === said);
    if (date[4]) { const made = make(Number(date[4])); return !agrees(made) ? null : made! < today ? "past" : made; }
    const year = start.getUTCFullYear(), made = make(year);
    if (said >= 0) return agrees(made) ? made! < today ? "past" : made : agrees(make(year + 1)) && !(made && made >= today) ? make(year + 1) : null;
    return made && made >= today ? made : make(year + 1);
  }
  const after = /za\s+(?:(tyden)|(\S+)\s+(\S+))$/u.exec(phrase);
  if (after) return plus(after[1] ? 7 : (NUMBER[after[2]] ?? Number(after[2])) * (after[3].startsWith("tyd") ? 7 : 1));
  if (/dnes(?:ka)?$/.test(phrase)) return today;
  if (/pozitri$/.test(phrase)) return plus(2);
  if (/zitr\p{L}+$/u.test(phrase)) return plus(1);
  const name = phrase.split(/\s+/).at(-1)!, weekday = WEEKDAYS.findIndex(stem => stem.test(name));
  // The nearest such day after today, as in the answers of Lumi (relative-dates.ts).
  return weekday < 0 ? null : plus(((weekday - start.getUTCDay() + 6) % 7) + 1);
}

/** The message without its command and polite ending, from which the rules cut what they have read. */
export function commandWords(message: string, command: RegExp) {
  let text = message.normalize("NFC").replace(/\s+/g, " ").trim(), folded = foldText(text);
  const head = command.exec(folded);
  if (!head || folded.length !== text.length) return null;
  const quoted = /[„"“”«»]([^„"“”«»]+)[„"“”«»]/u.exec(text.slice(head[0].length))?.[1].trim() ?? null;
  const words = {
    head: head[0],
    /** The command as it was written, with its accents. */
    headText: text.slice(0, head[0].length),
    /** A name in quotation marks is taken as it is; the rules then read only the words around it. */
    quoted,
    get text() { return text; },
    get folded() { return folded; },
    cut(from: number, to: number) {
      // Nothing but the separators around the removed words is lost with them.
      const left = text.slice(0, from).replace(/[\s,]+$/u, ""), right = text.slice(to).replace(/^[\s,:.]+/u, "");
      text = left && right ? `${left} ${right}` : left + right;
      folded = foldText(text);
    },
    /** Cuts the first of the rules that is there. */
    take(rules: readonly RegExp[]) {
      for (const rule of rules) {
        const found = rule.exec(folded);
        if (found) { words.cut(found.index, found.index + found[0].length); return found; }
      }
      return null;
    },
    has: (rules: readonly RegExp[]) => rules.some(rule => rule.test(folded)),
    /** What is left, as the name. Null when it cannot be saved whole. */
    title(): string | null {
      const left = quoted ?? text.replace(/^[\s,:.–-]+|[\s,:]+$/gu, "");
      const title = quoted ?? left.charAt(0).toUpperCase() + left.slice(1);
      return calendarTaskTitle(title) === title ? title : null;
    },
  };
  words.cut(0, head[0].length);
  if (quoted) {
    const at = /[„"“”«»][^„"“”«»]+[„"“”«»]/u.exec(text)!;
    words.cut(at.index, at.index + at[0].length);
  }
  const please = /^[\s,]*prosim(?:\s+te)?[\s,:]+/u.exec(folded);
  if (please) words.cut(0, please[0].length);
  const polite = POLITE.exec(folded);
  if (polite) words.cut(polite.index, folded.length);
  if (/^\S*\s*(?:muzes|mohl[ay]?)/u.test(head[0]) && folded.endsWith("?")) words.cut(folded.length - 1, folded.length);
  return words;
}

const NAMES = ["neděli", "pondělí", "úterý", "středu", "čtvrtek", "pátek", "sobotu"];
/** "pátek 1. 1. 2027", in the form that follows "na". */
export const showDay = (day: string): string => {
  const date = new Date(day + "T00:00:00Z");
  return `${NAMES[date.getUTCDay()]} ${date.getUTCDate()}. ${date.getUTCMonth() + 1}. ${date.getUTCFullYear()}`;
};
