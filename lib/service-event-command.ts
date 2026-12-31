/** "Přidej do kalendáře zubaře v úterý ve 14:00": the owner's own words become one new event, by fixed rules and
 * without the model. What the rules do not read for certain is asked about, never guessed. The caller shows the
 * event and writes it only after a yes. */
import { commandWords, dayOf, DAYS, E, EDGES, HOUR_WORDS, OPENING, REPEATS, showDay, unreadInside, VAGUES } from "./service-command-words";
import { foldText } from "./owner-memory";

/** `end` of an all-day event is the day after, as in iCalendar. Times are in ms, days are "YYYY-MM-DD". */
export type NewEvent = { title: string; allDay: true; day: string } | { title: string; allDay: false; start: number; end: number };
export type EventCommand = { event: NewEvent } | { say: string };

const EXAMPLE = "Napiš to prosím znovu celé, například „přidej do kalendáře zubaře v úterý ve 14:00“.";
const SAY = {
  title: `Co mám přidat do kalendáře? ${EXAMPLE}`,
  day: `Potřebuju přesný den. ${EXAMPLE} Když den patří do názvu, dej název do uvozovek.`,
  time: "Čas nebo délku jsem nepřečetla s jistotou. Napiš to prosím znovu a čas dej na konec, například „zubaře v úterý ve 14:00“, „od 14 do 15:30“ nebo „ve 14 na 2 hodiny“. Když číslo patří do názvu, dej název do uvozovek.",
  half: "Ráno, nebo odpoledne? Napiš to prosím znovu celé, například „ve 3 odpoledne“ nebo „v 15:00“.",
  past: "Ten čas už byl. Napiš to prosím znovu s jiným.",
  repeat: "Opakované události neumím, přidej je prosím v kalendáři.",
  days: "Událost umím jen na jeden den, vícedenní přidej prosím v kalendáři.",
  gone: "Tahle hodina ten den kvůli změně času není. Napiš to prosím znovu s jinou.",
  alarm: "Upozornění k události nastavit neumím. Přidej ji prosím bez něj, a když chceš připomenout, napiš „připomeň mi…“.",
  one: "Zadej to prosím po jednom.",
  place: "Přidávám jen do kalendáře vybraného v Nastavení. Napiš to prosím znovu jen s „do kalendáře“.",
  long: "Název události je moc dlouhý nebo má znaky, které neumím uložit. Napiš ho prosím jinak.",
};

const COMMAND = new RegExp(OPENING + "(?:pridej|pridat|zaloz|zalozit|vytvor|vytvorit|zapis|zapsat|dej|dat|naplanuj|naplanovat)" +
  "(?:\\s+(?:mi|si|prosim))*" + E, "u");
const CALENDAR = new RegExp(`(?<![\\p{L}\\p{N}])do\\s+(?:(?:meho|sveho)\\s+)?kalendare${E}`, "u");
/** Only one calendar may be written to, so a named one is not taken for it. */
const OTHER_CALENDAR = new RegExp(`(?<![\\p{L}\\p{N}])do\\s+\\p{L}+\\s+kalendare${E}|(?<![\\p{L}\\p{N}])do\\s+kalendare\\s+(?:prace|rodina|rodiny|google)${E}`, "u");
const EVENT = new RegExp(`^(?:novou\\s+)?udalost${E}`, "u");
const MEETING = new RegExp(`^(?:novou\\s+|novy\\s+)?(?:schuzku|poradu|sraz)${E}`, "u");
/** "Dej mi vědět…", "přidej Petra do schůzky": about events that are already there, and a task is not an event. */
const NOT_NEW = new RegExp(`^(?:vedet|seznam|prehled|vypis|zmenu|zmeny|(?:(?:novy|soukromy)\\s+)*ukol)${E}|(?<![\\p{L}\\p{N}])(?:do|k|ke)\\s+(?:schuz|porad|udalost)`, "u");

const PART = "(?:\\s+(rano|dopoledne|odpoledne|vecer))?";
const CLOCK = `(\\d{1,2}|${HOUR_WORDS})(?:\\s*[:.]\\s*(\\d{2}))?(?:\\s*(?:hodin\\p{L}*|hod|h))?${PART}(?!\\s*\\.\\s*\\d|\\s*\\.\\s*\\p{L})`;
const RANGES = EDGES(`(?:(od|v|ve)\\s+)?${CLOCK}\\s*(?:-|–|do|az)\\s*(?:do\\s+)?${CLOCK}`);
const LENGTH = "(?:\\s+na\\s+(?:(hodinu\\s+a\\s+pul)|(hodinu)|(pul\\s+hodiny)|(\\d{1,3})\\s*(hodin\\p{L}*|h|minut\\p{L}*|min)))?";
const STARTS = EDGES(`(?:v|ve|od)\\s+${CLOCK}${LENGTH}`);
/** What may still be a time, a length or a second day. Without a question it would be lost in the name. */
const NUMBER = "(?:\\d+|pul|ctvrt|tri\\s+ctvrte|jedn[aeu]|jedno|dve|dvou|dva|druhe|tri|tri?ech|treti|ctyri|ctyrech|ctvrte|pet|peti|pate|sest|sesti|seste|sedm|sedmi|sedme|osm|osmi|osme|devet|deviti|devate|deset|deseti|desate|" +
  "jedenact\\p{L}*|dvanact\\p{L}*|trinact\\p{L}*|ctrnact\\p{L}*|patnact\\p{L}*|sestnact\\p{L}*|sedmnact\\p{L}*|osmnact\\p{L}*|devatenact\\p{L}*|dvacet\\p{L}*|tricet|ctyricet|padesat|devatou|desatou|osmou|sedmou|sestou|patou|ctvrtou|druhou)";
const alone = (rule: string) => `(?<![\\p{L}\\p{N}])(?:${rule})${E}`;
const UNREAD = new RegExp([
  alone(`(?:v|ve|od|do|na|o|po|pred|mezi|kolem|okolo|za|zacatek|konec|trva)\\s+${NUMBER}`),
  alone(`(?:${NUMBER}|par|hodinu|hodinku)\\s*(?:h|hod|hodin\\p{L}*|min|minut\\p{L}*)|hodin(?:a|u|y|ku)?|pul\\s?hodin\\p{L}*|pulhodin\\p{L}*|ctvrthodin\\p{L}*|minut\\p{L}*`),
  "\\d\\s*[:.,–/-]\\s*\\d", alone("\\d{1,2}\\s*(?:az|do)\\s*\\d{1,2}"),
  alone("rano|dopoledne|odpoledne|vecer|(?:v|pres|do|od)\\s+(?:noci|noc|poledne|pulnoci)|o\\s+pulnoci|poledne|pulnoc|dopo"),
  `^(?:${NUMBER}|a|nebo|az|asi|ci|do|od|cca)${E}`, `(?:^|\\s)(?:a|nebo|az|asi|od|do|na|v|ve|presne|cca|zhruba|–|-)$`,
  // "Schůzka 14", but not "let OK 123".
  `(?:^|\\s)(?:[01]?\\d|2[0-4])$`,
].join("|"), "u");
const WEEKDAYS = "(?:pondeli|utery|stred[auy]|ctvrtek|patek|sobot[auy]|nedel[ei])";
const MORE_DAYS = new RegExp([
  alone(`(?:na|po|pres)\\s+(?:(?:\\d+|\\p{L}+)\\s+)?(?:den|dny|dni|dnu|noc|noci|tyden|tydny|tydnu|vikend)`), alone(`(?:a|az|do|-|–)\\s+(?:(?:v|ve|na)\\s+)?${WEEKDAYS}`), `^${WEEKDAYS}${E}`,
  "^[\\s,–-]*\\d{1,2}\\s*\\.", "(?<!\\p{N})\\d{1,2}\\s*(?:\\.\\s*(?:[-–]|az|a)?|[-–]|az|a)$", alone("\\d{1,2}\\s*\\.\\s*(?:-|–|az|a)"),
].join("|"), "u");
const REPEATED = new RegExp(alone("obden|obtyden"), "u");
const ALARM = new RegExp(alone("upozorni|upozornit|upozorneni|pripomen|pripomenout|pripominka|pripominku"), "u");
const SECOND = new RegExp(alone("pridej|zaloz|vytvor|naplanuj|zrus|smaz"), "u");
/** "Kino v osm" is hardly in the morning. */
const EVENING = /(?<!\p{L})(?:vecer|kin[oa]|divadl|koncert|oper[auy]|oslav|part[yi]|vecirek|pivo)/u;
const HOURS = HOUR_WORDS.slice(3, -1).split("|");

type Clock = { minutes: number; sure: boolean };
/** Minutes since midnight. Not sure: "ve 3" without a part of the day. */
function clock(hour: string, minute: string | undefined, part: string | undefined): Clock | null {
  const spoken = HOURS.indexOf(hour) + 1, h = spoken || Number(hour), m = Number(minute ?? 0);
  if (h > 24 || m > 59 || (h === 24 && m)) return null;
  if (h === 12 && (part === "rano" || part === "vecer")) return null;
  const afternoon = part === "odpoledne" || part === "vecer";
  if (part && !afternoon && h > 12) return null;
  return { minutes: ((afternoon && h < 12 ? h + 12 : h) * 60 + m), sure: Boolean(part) || Boolean(minute) || h === 0 || h > 6 };
}

/** The instant of a civil time in Prague. A time the spring change skips moves an hour on, a doubled one is the first. */
export function pragueInstant(day: string, minutes: number): number {
  const wanted = Date.parse(day + "T00:00:00Z") + minutes * 60_000;
  const format = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Prague", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const shownAs = (at: number) => {
    const part = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, value]));
    return Date.parse(`${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}:00Z`);
  };
  // Prague is one or two hours ahead: the summer reading comes first when both fit.
  for (const ahead of [2, 1]) if (shownAs(wanted - ahead * 3_600_000) === wanted) return wanted - ahead * 3_600_000;
  return wanted - 3_600_000;
}

/** Both hours of a range, or null when it does not give one clear length of less than twelve hours. An end without a
 * part of the day is the nearest one ("od 9 do 5:30"), a start takes it from the end when only that fits ("od 7 do 10 večer"). */
function readRange(from: Clock, partFrom: string | undefined, to: Clock, partTo: string | undefined): { from: Clock; to: Clock } | null {
  const half = 720, other = ({ minutes }: Clock) => minutes >= 60 && minutes < half ? [minutes, minutes + half] : [minutes];
  const ends = partTo ? [to.minutes] : other(to);
  const fits = (start: number) => ends.find(end => end > start && end - start < half);
  let { minutes } = from;
  if (partTo && !partFrom && fits(minutes) === undefined && other(from).length === 2) minutes += half;
  const sure = from.sure || Boolean(partTo);
  const end = fits(minutes);
  if (end !== undefined) return { from: { minutes, sure }, to: { minutes: end, sure: true } };
  // Past midnight only from an evening to a night or an early morning.
  return minutes >= 17 * 60 && ends[0] <= 8 * 60 && ends[0] + 1440 - minutes < half ? { from: { minutes, sure }, to: { minutes: ends[0] + 1440, sure: true } } : null;
}

/** Null when the message does not ask for a new event. */
export function readEventCommand(message: string, today: string, now: number): EventCommand | null {
  const words = commandWords(message, COMMAND);
  if (!words) return null;
  if (!words.quoted && NOT_NEW.test(words.folded)) return null;
  if (OTHER_CALENDAR.test(words.folded) && !CALENDAR.test(words.folded.replace(OTHER_CALENDAR, ""))) return { say: SAY.place };
  const calendar = words.take([CALENDAR]), named = words.take([EVENT]);
  if (!calendar && !named && !MEETING.test(words.folded)) return null;
  if (!words.quoted && NOT_NEW.test(words.folded)) return null;
  if (ALARM.test(words.folded)) return { say: SAY.alarm };
  if (SECOND.test(words.folded)) return { say: SAY.one };
  let day: string | null = null, from: Clock | null = null, to: Clock | null = null, length = 60, plainHour = false;
  for (;;) {
    if (!words.quoted && (unreadInside(words.folded) === "repeat" || REPEATED.test(words.folded))) return { say: SAY.repeat };
    if (words.has(VAGUES)) return { say: SAY.day };
    if (words.has(REPEATS)) return { say: SAY.repeat };
    const range = from ? null : words.take(RANGES);
    if (range) {
      const [, prefix, h1, m1, p1, h2, m2, p2] = range, start = clock(h1, m1, p1), end = clock(h2, m2, p2);
      // "Kapitoly 7-9" need not be hours.
      if (!start || !end || !(prefix || m1 || m2)) return { say: SAY.time };
      const read = readRange(start, p1, end, p2);
      if (!read) return { say: SAY.time };
      ({ from, to } = read);
      continue;
    }
    const found = words.take(DAYS);
    if (found) {
      if ((found.groups?.kind ?? found.groups?.kind2) === "do") return { say: SAY.days };
      const read = dayOf(found[0], today);
      if (read === "past") return { say: SAY.past };
      if (!read || day) return { say: SAY.day };
      day = read;
      continue;
    }
    const start = from ? null : words.take(STARTS);
    if (!start) break;
    from = clock(start[1], start[2], start[3]);
    if (!from) return { say: SAY.time };
    plainHour = !start[2] && !start[3] && from.minutes < 720;
    if (start[4]) length = 90;
    if (start[6]) length = 30;
    if (start[7]) length = Number(start[7]) * (start[8].startsWith("h") ? 60 : 1);
    if (!length || length > 1440) return { say: SAY.time };
  }
  const title = words.title()?.replace(/^(?:Novou )?(Schůzk|Porad)u(?!\p{L})/u, "$1a") ?? null;
  if (title === null) return { say: SAY.long };
  // Around a name in quotation marks nothing may be left; a name without them must not hide a day or a time.
  if (words.quoted ? /[\p{L}\p{N}]/u.test(words.folded) : UNREAD.test(words.folded)) return { say: MORE_DAYS.test(words.folded) ? SAY.days : SAY.time };
  if (!words.quoted && MORE_DAYS.test(words.folded)) return { say: SAY.days };
  if (!words.quoted && unreadInside(words.folded) === "day") return { say: SAY.day };
  if (!/[\p{L}\p{N}]/u.test(title)) return { say: SAY.title };
  if (!day) return { say: SAY.day };
  if (!from) return { event: { title, allDay: true, day } };
  if (!from.sure || (plainHour && EVENING.test(foldText(title)))) return { say: SAY.half };
  const start = pragueInstant(day, from.minutes), end = to ? pragueInstant(day, to.minutes) : start + length * 60_000;
  if (!isAt(start, from.minutes) || (to && !isAt(end, to.minutes))) return { say: SAY.gone };
  return start <= now || end <= start ? { say: SAY.past } : { event: { title, allDay: false, start, end } };
}

const TIME = new Intl.DateTimeFormat("cs-CZ", { timeZone: "Europe/Prague", hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Prague", year: "numeric", month: "2-digit", day: "2-digit" });
export const showTime = (at: number): string => TIME.format(at);
/** The spring change skips an hour: then the instant shows another one. */
const isAt = (at: number, minutes: number) => showTime(at) === `${Math.floor(minutes / 60) % 24}:${String(minutes % 60).padStart(2, "0")}`;
/** "„Zubaře“ na úterý 5. 1. 2027, 14:00–15:00", with the second day when it ends on another one */
export const describeEvent = (event: NewEvent): string => `„${event.title}“ na ` + (event.allDay === true ? `${showDay(event.day)}, celý den`
  : `${showDay(DAY.format(event.start))}, ${showTime(event.start)}–${DAY.format(event.start) === DAY.format(event.end) ? "" : `${showDay(DAY.format(event.end))}, `}${showTime(event.end)}`);
