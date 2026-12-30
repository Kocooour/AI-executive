/** "Přidej úkol koupit filtr na pátek": the owner's own words become one private task, by fixed rules and
 * without the model. What the rules do not read for certain is asked about, never guessed. The caller shows the
 * result and saves it only after a yes. */
import { commandWords, dayOf, DAYS, E, OPENING, REPEATS, showDay, TIMES, unreadInside, VAGUES } from "./service-command-words";

export type OwnerTask = { taskId: string; title: string; whenOn: string | null; dueOn: string | null };
export type TaskCommand = { task: Omit<OwnerTask, "taskId">; note: string } | { say: string };

const SAY = {
  title: "Jaký úkol mám přidat? Napiš to prosím celé, například „přidej úkol koupit filtr na pátek“.",
  day: "Potřebuju přesný den. Napiš to prosím znovu celé, například „přidej úkol koupit filtr na pátek“ nebo „do 15. 1.“. Když den patří do názvu, dej název do uvozovek.",
  past: "Ten den už byl. Napiš to prosím znovu s jiným dnem.",
  repeat: "Opakované úkoly neumím, přidej ho prosím na jeden den. Když to patří do názvu, dej název do uvozovek.",
  hour: "Úkol má jen den, bez hodiny. Napiš ho prosím znovu jen se dnem. Když chceš upozornit v přesný čas, napiš „připomeň mi…“.",
  place: "Úkoly přidávám jen mezi tvoje soukromé, do Nezařazeno. Do projektu nebo oblasti ho pak přesuneš v aplikaci.",
  long: "Název úkolu je moc dlouhý nebo má znaky, které neumím uložit. Napiš ho prosím jinak.",
};
const NO_HOUR = "Hodinu si úkol nepamatuje. Když chceš upozornit v přesný čas, napiš „připomeň mi…“.";

const COMMAND = new RegExp(OPENING + "(?:(?:pridej|pridat|zaloz|zalozit|vytvor|vytvorit|zapis|zapsat)" +
  "(?:\\s+(?:mi|si|prosim))*\\s+(?:(?:(?:novy|soukromy)\\s+)*ukol|(?:do|mezi)\\s+(?:ukolu|ukoly))|novy\\s+ukol)" + E, "u");
const IMPERATIVE = /(?:pridej|zaloz|vytvor|zapis)(?!\p{L})/u;
const POLITE_QUESTION = /(?:muzes|mohl[ay]?\s+bys)(?!\p{L})/u;
/** "Nový úkol se mi nezobrazuje", "vytvořit úkol nejde": about tasks, not a new one. */
const ABOUT = new RegExp(`^(?:se|je|neni|jsem|mi|by|uz|ma|nejde|nejdou|nefunguje|od|z|v\\s+aplikaci|jak|kde|proc|nebo)${E}`, "u");
const PLACE = new RegExp(`^(?:do|k|v)\\s+(?:projektu|oblasti|prostoru|seznamu)${E}|(?<![\\p{L}\\p{N}])do\\s+(?:projektu|oblasti|prostoru)${E}`, "u");
const PART = "(?:rano|dopoledne|odpoledne|vecer|v\\s+noci)";
const PART_AT_END = new RegExp(`[\\s,]+${PART}[\\s,.]*$`, "u"), PART_AT_START = new RegExp(`^${PART}(?=[\\s,:]|$)`, "u");
const DEADLINE = /(?:^|\s)(?:s\s+terminem|termin|deadline)[\s,:]*$/u;
/** "Do 5" may be five tickets, "večer" may be what is being prepared. */
const HOURS = TIMES.slice(0, 2);
const NOT_AN_HOUR = /^(?:do|od)\s+(?:\d{1,2}|\p{L}+)[\s,.]*$/u;

/** Null when the message does not ask for a new task. `today` is the owner's civil day. */
export function readTaskCommand(message: string, today: string): TaskCommand | null {
  const words = commandWords(message, COMMAND);
  if (!words) return null;
  // With accents "do úkolu" is one existing task, without them it may be "do úkolů".
  if (/úkolu$/iu.test(words.headText)) return null;
  const polite = POLITE_QUESTION.test(words.head);
  if (!IMPERATIVE.test(words.head) && (ABOUT.test(words.folded) || (!polite && /\?\s*$/.test(message)))) return null;
  if (PLACE.test(words.folded)) return { say: SAY.place };
  let whenOn: string | null = null, dueOn: string | null = null, hour = false;
  for (;;) {
    // Before a day is cut out of it: "jednou za týden", "vždy v pátek".
    if (!words.quoted && unreadInside(words.folded) === "repeat") return { say: SAY.repeat };
    // "Zítra večer": the part of the day goes with the day, elsewhere it belongs to the name.
    const part = PART_AT_END.exec(words.folded);
    if (part && DAYS[0].test(words.folded.slice(0, part.index))) { words.cut(part.index, words.folded.length); hour = true; }
    const time = HOURS.map(rule => rule.exec(words.folded)).find(found => found && !NOT_AN_HOUR.test(found[0]));
    if (time) { words.cut(time.index, time.index + time[0].length); hour = true; continue; }
    // First the vague ones: without accents "do konce týdne" ends like "týdně".
    if (words.has(VAGUES)) return { say: SAY.day };
    if (words.has(REPEATS)) return { say: SAY.repeat };
    const found = words.take(DAYS);
    if (!found) break;
    if (found.index === 0 && PART_AT_START.test(words.folded)) { words.take([PART_AT_START]); hour = true; }
    const kind = found.groups?.kind ?? found.groups?.kind2, deadline = found.index > 0 ? words.take([DEADLINE]) : null;
    // "Kapitolu 5. 3.", "verzi 2.10": a bare number at the end is not surely a day.
    if (!kind && !deadline && !words.quoted && found.index > 0 && /^\s*\d/.test(found[0])) return { say: SAY.day };
    const day = dayOf(found[0], today), due = kind === "do" || deadline !== null;
    if (day === "past") return { say: SAY.past };
    if (!day || (due ? dueOn : whenOn)) return { say: SAY.day };
    if (due) dueOn = day; else whenOn = day;
  }
  if (words.quoted && /[\p{L}\p{N}]/u.test(words.folded)) return { say: SAY.day };
  const unread = words.quoted ? null : unreadInside(words.folded);
  if (unread) return { say: SAY[unread] };
  if (hour && !whenOn && !dueOn) return { say: SAY.hour };
  const title = words.title();
  if (title === null) return { say: SAY.long };
  if (!/[\p{L}\p{N}]/u.test(title)) return { say: SAY.title };
  return { task: { title, whenOn, dueOn }, note: hour ? NO_HOUR : "" };
}

/** "úkol „Koupit filtr“ na pátek 1. 1. 2027" */
export const describeTask = ({ title, whenOn, dueOn }: Omit<OwnerTask, "taskId">): string =>
  `úkol „${title}“${whenOn ? ` na ${showDay(whenOn)}` : dueOn ? "" : " bez dne"}${dueOn ? ` s termínem na ${showDay(dueOn)}` : ""}`;
