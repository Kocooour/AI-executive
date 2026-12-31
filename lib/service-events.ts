/** New events in the owner's iCloud calendar, asked for in the service assistant. Lumi only ever adds an event, into the
 * one calendar the owner has chosen in Settings: it changes and deletes nothing and invites nobody. */
import { randomUUID } from "node:crypto";
import { calendarTaskTitle } from "./calendar-task-suggestions";
import { calendarKey, createCalendarObject, type CalDavCredentials } from "./caldav";
import {
  calDavAccountRow, calDavCredentials, calDavOptions, calendarWindow, decrypt, effectiveBusyEventsFor, listConnectedCalendarEvents, refreshCalDavAccount,
} from "./calendar";
import { currentRestoreGeneration, getDatabase } from "./server-store";
import { describeEvent, showTime, type NewEvent } from "./service-event-command";

export const serviceEventsEnabled = () => process.env.AI_EXECUTIVE_SERVICE_EVENTS_ENABLED === "true";
export type OwnerEvent = { uid: string; sourceId: string; restore: number; event: NewEvent };
export const NO_CALENDAR = "Do kalendáře zatím zapisovat nesmím. Vyber prosím kalendář v Nastavení, v části Kalendář.";
export const EVENT_NOT_ADDED = "Událost jsem nepřidala, zápis do kalendáře je vypnutý nebo ho iCloud odmítl.";
export const EVENT_OVER = "Událost jsem nepřidala, její čas už byl.";
const UNCERTAIN = "Nevím, jestli se událost uložila, radši to zkontroluj v kalendáři.";

const KEY = "calendar_write_source";
type Source = { id: string; label: string; account_id: string; encrypted_url: string };
/** The chosen calendar while it is still connected. A calendar connected again has to be chosen again. */
export function writeCalendar(): Source | null {
  if (!serviceEventsEnabled()) return null;
  return (getDatabase().prepare(`SELECT s.id, s.label, s.account_id, s.encrypted_url FROM calendar_sources s
    JOIN metadata m ON m.key = ? AND m.value = s.id JOIN calendar_accounts a ON a.id = s.account_id
    WHERE s.provider = 'caldav' AND a.provider = 'icloud'`).get(KEY) as Source | undefined) ?? null;
}
/** The calendar as the browser knows it, or null when Lumi may write nowhere. */
export function writeCalendarKey(): string | null {
  const source = writeCalendar();
  if (!source) return null;
  try { return calendarKey(decrypt(source.encrypted_url)); } catch { return null; }
}
/** Chooses one of the connected calendars; null forbids writing. */
export function chooseWriteCalendar(id: unknown): void {
  if (!serviceEventsEnabled()) throw new Error("Unknown action");
  if (id === null) { getDatabase().prepare("DELETE FROM metadata WHERE key = ?").run(KEY); return; }
  const source = (getDatabase().prepare("SELECT id, encrypted_url FROM calendar_sources WHERE provider = 'caldav'").all() as Source[])
    .find((item) => { try { return calendarKey(decrypt(item.encrypted_url)) === id; } catch { return false; } });
  if (!source) throw new Error("A selected calendar is no longer available in iCloud");
  getDatabase().prepare("INSERT INTO metadata (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(KEY, source.id);
}

/** Called where calendars are removed: the permission ends with the calendar, also for a restore that brings it back. */
export const forgetRemovedWriteCalendar = (): void => {
  getDatabase().prepare("DELETE FROM metadata WHERE key = ? AND value NOT IN (SELECT id FROM calendar_sources)").run(KEY);
};

const nextDay = (day: string) => new Date(Date.parse(day + "T00:00:00Z") + 86_400_000).toISOString().slice(0, 10);
/** True when the event has begun by then; an all-day event only when its day is over. */
export const eventOver = (event: NewEvent, at: number): boolean =>
  event.allDay === true ? new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Prague" }).format(at) > event.day : event.start <= at;
/** What the last read of the calendars knows about the same time. Others may have written the title, so it is cleaned. All-day events do not count: they rarely take the time. */
function clash(event: NewEvent): string {
  if (event.allDay === true) return "";
  if (event.end > calendarWindow().to.getTime()) return "Je to daleko dopředu, překryv s jinými událostmi jsem nezkontrolovala.";
  const found = listConnectedCalendarEvents(event.start, event.end).events;
  const shown = new Set([...new Set(found.map((other) => other.workspaceId))]
    .flatMap((workspace) => effectiveBusyEventsFor(workspace, found.filter((other) => other.workspaceId === workspace))));
  const others = found.filter((other) => shown.has(other) && !other.allDay);
  if (!others.length) return "";
  const [first] = others, title = [...calendarTaskTitle(first.title).replace(/[„“”"«»]/gu, "")].slice(0, 80).join("").trim();
  const name = first.private || !title ? "soukromou událostí" : `„${title}“`;
  return `Kryje se s ${name} (${showTime(Date.parse(first.start))}–${showTime(Date.parse(first.end))})${others.length > 1 ? ` a ještě dalšími: ${others.length - 1}` : ""}.`;
}

/** The event as it would be written, and what to tell the owner before the yes. Null when no calendar is chosen. */
export function prepareEvent(event: NewEvent): { value: OwnerEvent; shown: string; note: string } | null {
  const source = writeCalendar();
  return source && { value: { uid: randomUUID().toUpperCase(), sourceId: source.id, restore: currentRestoreGeneration(), event },
    shown: `přidat do kalendáře „${source.label}“ událost ${describeEvent(event)}`, note: clash(event) };
}

const utc = (at: number) => new Date(at).toISOString().replace(/[-:]|\.\d{3}/g, "");
const plain = (day: string) => day.replaceAll("-", "");
/** Lines of at most 75 bytes, never cut inside a character (RFC 5545, 3.1). */
function fold(line: string): string {
  const parts = [""];
  for (const point of line) {
    if (Buffer.byteLength(parts.at(-1)! + point) > (parts.length === 1 ? 75 : 74)) parts.push("");
    parts[parts.length - 1] += point;
  }
  return parts.join("\r\n ");
}
/** One event without attendees, alarms or repeats. The instants are in UTC, so no time zone definition is needed. */
export function eventCalendar({ uid, event }: OwnerEvent, now = Date.now()): string {
  const title = event.title.replace(/[\\;,]/g, "\\$&");
  const when = event.allDay === true ? [`DTSTART;VALUE=DATE:${plain(event.day)}`, `DTEND;VALUE=DATE:${plain(nextDay(event.day))}`]
    : [`DTSTART:${utc(event.start)}`, `DTEND:${utc(event.end)}`];
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Lumi//Calendar//CS", "BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${utc(now)}`,
    ...when, `SUMMARY:${title}`, "END:VEVENT", "END:VCALENDAR", ""].map(fold).join("\r\n");
}

/** Writes the event and says what happened. A lost answer is asked for once more: the calendar refuses a second event
 * at the same address, so the repeat also tells whether the first one arrived. */
export async function addOwnerEvent(value: OwnerEvent, mayWrite: () => boolean): Promise<string> {
  const body = eventCalendar(value);
  for (let attempt = 0; attempt < 2; attempt++) {
    // Read again each time: the owner may have chosen another calendar, none, or lost access since.
    const source = writeCalendar(), account = source && calDavAccountRow(source.account_id);
    if (!mayWrite() || !source || source.id !== value.sourceId || !account || account.status === "auth_failed" ||
      value.restore !== currentRestoreGeneration()) return attempt ? UNCERTAIN : EVENT_NOT_ADDED;
    if (eventOver(value.event, Date.now())) return attempt ? UNCERTAIN : EVENT_OVER;
    let credentials: CalDavCredentials, url: string;
    try { credentials = calDavCredentials(account); url = decrypt(source.encrypted_url); } catch { return attempt ? UNCERTAIN : EVENT_NOT_ADDED; }
    try {
      const outcome = await createCalendarObject(credentials, url, value.uid, body, calDavOptions());
      if (outcome === "refused") return attempt ? UNCERTAIN : EVENT_NOT_ADDED;
      // The Calendar page shows it after the next read; a failure of that read says nothing about the event.
      void refreshCalDavAccount(source.account_id).catch(() => undefined);
      return `Přidala jsem do kalendáře „${source.label}“ událost ${describeEvent(value.event)}.`;
    } catch { /* nobody knows how it ended: once more at the same address */ }
  }
  return UNCERTAIN;
}