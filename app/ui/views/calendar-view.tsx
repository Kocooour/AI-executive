"use client";
import { useEffect, useRef, useState } from "react";
import { mobileDesignV1Preview } from "../navigation";
import { mobileCalendarDateParts, mobileCalendarEventsForDay, mobileCalendarReadWindow } from "../../../lib/mobile-calendar-day";
import { calendarV1RefreshFailureVisible, calendarV1SurfaceState, type CalendarV1RefreshFailure } from "../../../lib/calendar-ui04d";
import { MobileCalendarDateStrip } from "./mobile-calendar-date-strip";
import { calendarEventDisplay } from "../../../lib/calendar-event-display";
import { connectedScopeQuery } from "../../../lib/connected-scope";
import { calendarSourceCapacity } from "../../../lib/calendar-source-capacity";
import { zonedDateTimeToIso } from "../../../lib/local-dates";
import type { CalendarEvent } from "../types";
import { CalendarEventActions, CalendarEventNotice } from "./calendar-event-actions";
import type { LumiApp } from "../use-lumi-app";
import { CalendarEventTaskAction, CalendarEventTaskOutcome, useCalendarEventTasks } from "../target-calendar-tasks";
import { CalendarDayTaskList, CalendarDayTasksReader, CalendarTaskCard, type CalendarDayTasks } from "../target-calendar-day-tasks";
import { calendarTasksOn, mergeCalendarDays } from "../../../lib/target-calendar-day-tasks";
import { addDays } from "../../../lib/target-defer-suggestion";
import { localDay } from "../../../lib/calendar-decisions";
import { DayTimeline } from "./day-timeline";

const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);

export function CalendarView({ app, eventsOnly = false, eventTasks = false, dayTasks = false, openTasks = false }: {
  app: LumiApp; eventsOnly?:boolean;
  /** #573: the target-only Calendar can turn an event into a private task and open that task. */
  eventTasks?:boolean; openTasks?:boolean;
  /** #601: the owner's open tasks beside the events of their day. */
  dayTasks?:boolean;
}) {
  const { calendarDayEventsAll, calendarEventTasks, calendarFresh, createCalendarEventTask, isCalendarEventHidden, nearbyCalendarEventsAll, unhideCalendarEvent, calendarSources, calendarEvents, calendarStatus, calendarTimezone, dayPlanStatus, freeHours, freeWindows, notificationState,
    calendarScope, calendarScopeSelection, connectedScope, authState, calendarToday, calendarLoadSucceededVersion, getCalendarLoadGeneration,
    language, loadCalendar, setCalendarStatus, setSettingsSection, setView, tr, view } = app;
  const [openEventId, setOpenEventId] = useState<string | null>(null);
  const [mobileViewport, setMobileViewport] = useState(false);
  const [selectedCalendarDay, setSelectedCalendarDay] = useState<string | null>(null);
  const [previewRefreshFailure, setPreviewRefreshFailure] = useState<CalendarV1RefreshFailure | null>(null);
  const refreshContextEpoch = useRef(0);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 700px)");
    const update = () => setMobileViewport(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const previewCalendar = mobileDesignV1Preview;
  const mobileDayMode = previewCalendar && mobileViewport;
  // No pinned day follows calendarToday across midnight and timezone changes.
  const shownDay = selectedCalendarDay ?? calendarToday;
  const [dayReload, setDayReload] = useState(0);
  // C-1: source events determine capacity in the target-only Calendar. Archived
  // task conversions and hidden-event decisions must not make a busy slot free.
  // The legacy calendar keeps its existing calculation when eventsOnly is off.
  const sourceCapacity = eventsOnly ? calendarSourceCapacity(
    calendarEvents.filter((event) => connectedScope || event.workspaceId === calendarScope),
    Date.parse(zonedDateTimeToIso(calendarToday, notificationState?.preferences.workdayStart || "08:00", calendarTimezone)),
    Date.parse(zonedDateTimeToIso(calendarToday, notificationState?.preferences.workdayEnd || "18:00", calendarTimezone)),
  ) : null;
  const shownFreeHours = sourceCapacity?.freeHours ?? freeHours;
  const shownFreeWindows = sourceCapacity?.freeWindows ?? freeWindows;
  // CalendarView remains mounted after navigation. End the previous request's
  // right to show an error on any workspace, auth or screen change.
  useEffect(() => {
    refreshContextEpoch.current += 1;
    setPreviewRefreshFailure(null);
  }, [calendarScope, view, authState]);
  const showPreviewRefreshFailure = calendarV1RefreshFailureVisible(previewRefreshFailure, {
    workspaceId: calendarScope, requestVersion: getCalendarLoadGeneration(),
    successVersion: calendarLoadSucceededVersion,
    contextEpoch: refreshContextEpoch.current,
    view, authenticated: authState === "ready",
  });
  const remoteDay = mobileDayMode && view === "Calendar" && shownDay !== calendarToday;
  const v1Status = calendarV1SurfaceState({
    connectedSources: calendarSources.length, fresh: calendarFresh, selectedOtherDay: remoteDay,
  });
  const dayRange = remoteDay ? mobileCalendarReadWindow(shownDay, calendarToday, calendarTimezone) : null;
  // A source refresh or workspace switch invalidates an earlier loaded day.
  const sourceVersion = calendarSources.map((source) => `${source.id}:${source.revision}:${source.lastSuccessAt}`).join("|");
  const dayKey = remoteDay && dayRange
    ? `${calendarScope}:${shownDay}:${calendarTimezone}:${sourceVersion}:${dayReload}`
    : null;
  const [dayRead, setDayRead] = useState<{
    key: string; status: "loading" | "ready" | "error"; events: CalendarEvent[];
  } | null>(null);
  useEffect(() => {
    if (!dayKey || !dayRange) return;
    const controller = new AbortController();
    setDayRead({ key: dayKey, status: "loading", events: [] });
    // The API reads one workspace or, in personal-v1, every connected calendar. A separate
    // read avoids replacing the main Today/near-term event feed and its capacity.
    void (async () => {
      try {
        const url = `/api/calendar?${connectedScopeQuery(calendarScope)}&from=${dayRange.from}&to=${dayRange.to}`;
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Calendar day read failed");
        const body: unknown = await response.json();
        if (!body || typeof body !== "object" || !Array.isArray((body as { events?: unknown }).events)) {
          throw new Error("Invalid calendar day response");
        }
        // Never accept a late response or events belonging to a previous
        // workspace. The effect cleanup also cancels obsolete requests.
        if (!controller.signal.aborted) {
          setDayRead({ key: dayKey, status: "ready",
            events: (body as { events: CalendarEvent[] }).events.filter((event) => connectedScope || event.workspaceId === calendarScope) });
        }
      } catch {
        if (!controller.signal.aborted) setDayRead({ key: dayKey, status: "error", events: [] });
      }
    })();
    return () => controller.abort();
  }, [dayKey, dayRange?.from, dayRange?.to, calendarScope]);
  const selectedDayRead = dayRead?.key === dayKey ? dayRead : null;
  // #573: whole UTC days around the loaded feed (a day back, 14 ahead), so the range changes once a day.
  const feedDay = Date.parse(`${calendarToday}T00:00:00Z`);
  const taskState = useCalendarEventTasks(eventTasks && view === "Calendar" && calendarSources.length > 0,
    remoteDay ? dayRange : { from: feedDay - 2 * 86_400_000, to: feedDay + 16 * 86_400_000 },
    remoteDay ? selectedDayRead : calendarEvents,
    // The row still shows the old event: read the calendar again as well.
    () => refreshCalendar());
  const eventAction = eventTasks ? (event: CalendarEvent, onAct?: () => void) =>
    <CalendarEventTaskAction state={taskState} eventId={event.id} language={language} canOpen={openTasks} onAct={onAct} /> : undefined;
  // #601: today and the next seven days at once, another day on its own.
  const remoteTaskDay = mobileDayMode && shownDay !== calendarToday;
  const [taskDays, setTaskDays] = useState<CalendarDayTasks | null>(null);
  // Only an event on the screen which opens the task stands in for it.
  const tasksOn = (day: string, shown: readonly CalendarEvent[]) => taskDays?.read?.status === "ready"
    ? calendarTasksOn(taskDays.read.tasks, day, openTasks ? shown : [], taskState.page?.events ?? []) : [];
  const dayTaskList = (day: string) => dayTasks && <CalendarDayTaskList state={taskDays} language={language} canOpen={openTasks}
    tasks={tasksOn(day, day === calendarToday ? calendarDayEventsAll
      : mobileCalendarEventsForDay(selectedDayRead?.events ?? [], day, calendarTimezone))} />;
  const nearbyEvents = nearbyCalendarEventsAll.map((event) => ({ event,
    day: event.allDay ? new Date(Date.parse(event.start) + 43_200_000).toISOString().slice(0, 10) : localDay(Date.parse(event.start), calendarTimezone) }));
  const nearby = mergeCalendarDays(nearbyEvents, mobileDayMode ? [] : [1, 2, 3, 4, 5, 6, 7].flatMap((n) => {
    const day = addDays(calendarToday, n);
    return tasksOn(day, nearbyEvents.filter((item) => item.day === day).map((item) => item.event));
  }));
  const refreshCalendar = () => {
    if (remoteDay) setDayReload((value) => value + 1);
    taskDays?.reload();
    if (!previewCalendar) {
      setCalendarStatus("");
      void loadCalendar().catch(() => setCalendarStatus(tr("calendarCouldNotBe")));
      return;
    }
    setPreviewRefreshFailure(null);
    const contextEpoch = refreshContextEpoch.current;
    const request = loadCalendar(calendarScope);
    // loadCalendar increments this synchronously, before its first await.
    // It is also used by background/Settings reads, not just this button.
    const requestVersion = getCalendarLoadGeneration();
    void request.catch(() => {
      // A newer read, workspace/auth/navigation transition or successful load
      // supersedes this failure. Never attach the error to another workspace.
      if (refreshContextEpoch.current !== contextEpoch ||
          calendarScopeSelection.current !== calendarScope ||
          getCalendarLoadGeneration() !== requestVersion) return;
      setPreviewRefreshFailure({ workspaceId: calendarScope, requestVersion, contextEpoch });
    });
  };
  const eventCard = (event: CalendarEvent, includeDate = false) => {
    const isOpen = openEventId === event.id;
    const display = calendarEventDisplay(event, { language, timezone: calendarTimezone, day: includeDate ? undefined : calendarToday });
    const timeLabel = display.coversWholeDay ? tr("calendarOccupiesWholeDay") : display.time;
    const timing = event.allDay ? `${tr("allDay")} · ${display.date}` : includeDate ? `${display.date} · ${timeLabel}` : timeLabel;
    const continuation = [display.continuesFromPreviousDay && tr("calendarContinuesFromPreviousDay"), display.continuesIntoNextDay && tr("calendarContinuesIntoNextDay")].filter(Boolean).join(" · ");
    const minutes = event.allDay ? 0 : Math.round((Date.parse(event.end) - Date.parse(event.start)) / 60_000);
    const durationText = minutes > 0 ? ` · ${fill(tr("timelineMinutes"), { n: String(minutes) })}` : "";
    const linkedTask = eventsOnly ? null : calendarEventTasks.get(event.id);
    // Historical hide decisions belong to the read-only Archive. The current
    // target Calendar shows the source event normally, with no stranded Unhide.
    if (!eventsOnly && isCalendarEventHidden(event)) {
      return <article key={event.id} className="calendarAgendaItem hiddenEvent" data-event-state="hidden">
        <div className="calendarAgendaOpen"><span>{timing}</span><strong>{event.title}</strong><small>{tr("calEventHiddenLabel")}</small></div>
        <div className="calendarEventActions"><div className="calendarEventRow"><button type="button" className="calendarEventHide" data-event-unhide={event.id} disabled={app.legacyWritesDisabled} title={app.legacyReadOnlyHint} aria-label={fill(tr("calEventUnhideLabel"), { title: event.title })} onClick={() => void unhideCalendarEvent(event)}>{tr("calEventUnhide")}</button></div></div>
      </article>;
    }
    // Became a task: listed once, as that task, at the event's time (no plain copy of the event).
    if (linkedTask) {
      const finished = linkedTask.status !== "open";
      return <article key={event.id} className={`calendarAgendaItem taskEvent ${finished ? "isDone" : ""}`.trim()} data-event-state="task">
        <div className="calendarAgendaOpen"><span>{timing}</span><strong>{linkedTask.title}</strong><small>{tr("calEventTask")}{finished ? ` · ${tr("Completed")}` : ""}</small></div>
        {!eventsOnly && <CalendarEventActions app={app} event={event} />}
      </article>;
    }
    return <article key={event.id} className={`calendarAgendaItem ${event.busy ? "busy" : "free"}`.trim()}>
      <button type="button" className="calendarAgendaOpen" aria-expanded={isOpen} onClick={() => setOpenEventId((current) => current === event.id ? null : event.id)}>
        <span>{timing}</span><strong>{event.title}</strong><small>{event.busy ? tr("busy") : tr("freeTime")}{continuation ? ` · ${continuation}` : ""}{durationText}</small>
      </button>
      {isOpen && <section className="calendarEventInspector" aria-label={`${tr("calendarEventDetails")}: ${event.title}`}>
        <strong>{tr("calendarEvent")}</strong><p>{event.allDay ? `${tr("allDay")} · ${display.detail}` : display.detail}</p>{continuation && <p>{continuation}</p>}<p>{tr("calendarReadOnlyEvent")}</p>{!eventsOnly && <button type="button" data-event-create-task={event.id} disabled={app.legacyWritesDisabled} title={app.legacyReadOnlyHint} onClick={() => void createCalendarEventTask(event)}>{tr("calEventCreateTask")}</button>}{eventAction?.(event)}<button type="button" onClick={() => setOpenEventId(null)}>{tr("calendarCloseEvent")}</button>
      </section>}
      {!eventsOnly && <CalendarEventActions app={app} event={event} />}
    </article>;
  };
  const sourceState = calendarSources.length === 0 ? "disconnected" : !calendarFresh ? "stale" : null;
  const manageCalendar = () => { setSettingsSection("calendar"); setView("Settings"); };
  const failed = showPreviewRefreshFailure || (!previewCalendar && calendarStatus === tr("calendarCouldNotBe"));
  const emptyToday = calendarFresh && !sourceState ? <p className="attentionEmpty">{tr("noBlockingEvent")}</p> : null;
  return view === "Calendar" ? <section className="calendarView homeSection" aria-labelledby="calendar-view-title">
    {dayTasks && <CalendarDayTasksReader onState={setTaskDays} from={remoteTaskDay ? shownDay : calendarToday}
      to={remoteTaskDay ? shownDay : addDays(calendarToday, 7)} />}
    <div className="homeSectionHead">
      <span id="calendar-view-title"><span className="sectionDot todayDot" />{tr("todaySCalendar")}</span>
      {!sourceState && !failed && <button type="button" onClick={refreshCalendar}>{tr("refresh")}</button>}
    </div>
    {failed ? <div className="calendarSourceNotice" data-calendar-v1-refresh-failed>
      <p role="alert">{tr("calendarStale")}</p>
      <button type="button" onClick={refreshCalendar}>{tr("retry")}</button>
    </div> : sourceState ? <div className="calendarSourceNotice">
      <p role="status" className={`calendarFreshness ${sourceState}`}
        data-calendar-v1-status={previewCalendar&&!remoteDay?sourceState:undefined}>
        {tr(sourceState === "disconnected" ? "calendarDisconnected" : app.calendarTruncated ? "calendarPartial" : "calendarStale")}
        <span className="srOnly"> {tr("freeWindowsAreHidden")}</span>
      </p>
      <button type="button" onClick={sourceState === "disconnected" ? manageCalendar : refreshCalendar}>
        {tr(sourceState === "disconnected" ? "calendarConnect" : "retry")}
      </button>
    </div> : !remoteDay && <p role="status" className="calendarFreshness fresh"
      data-calendar-v1-status={previewCalendar?v1Status:undefined}>{shownFreeHours.toFixed(1)} {tr("freeHours")}</p>}
    {!previewCalendar && !sourceState && <p className="attentionMeta">{tr("sourceConnectedReadOnly")} · {calendarTimezone}</p>}
    {!previewCalendar && calendarSources.map(source => <p className="attentionMeta" key={source.id}>
      {source.label} · {source.lastSuccessAt ? `${tr("lastSync")} ${new Date(source.lastSuccessAt).toLocaleString(language === "cs" ? "cs-CZ" : "en-GB")}` : tr("capacityUnknown")}
    </p>)}
    {!eventsOnly&&<CalendarEventNotice app={app} />}
    {eventTasks && <CalendarEventTaskOutcome state={taskState} language={language} />}
    {mobileDayMode ? (
      <section className="mobileCalendarDay" aria-labelledby="mobile-calendar-day-heading">
        <MobileCalendarDateStrip selectedDay={shownDay} today={calendarToday} language={language}
          onSelect={(day) => setSelectedCalendarDay(day === calendarToday ? null : day)} />
        <h3 id="mobile-calendar-day-heading">{mobileCalendarDateParts(shownDay, language).accessibleLabel}</h3>
        {shownDay !== calendarToday && <p role="status" className="attentionMeta">
          {language === "cs"
            ? "Jiný než dnešní den: zobrazeny pouze načtené položky, úplnost kalendáře ani volná kapacita nejsou ověřeny."
            : "Outside today: only loaded items are shown; calendar completeness and free capacity are unverified."}
        </p>}
        {dayTaskList(shownDay)}
        {remoteDay && !dayRange ? (
          <p role="status" className="attentionEmpty" data-calendar-day-state="outside-range">
            {language === "cs"
              ? "Den je mimo období načtené ze zdrojových kalendářů (přibližně 13 dní zpět a 89 dní dopředu)."
              : "This date is outside the calendar source cache (approximately 13 days back and 89 days ahead)."}
          </p>
        ) : remoteDay && selectedDayRead?.status !== "ready" ? (
          selectedDayRead?.status === "error" ? (
            <div role="alert" data-calendar-day-state="error">
              <p>{language === "cs" ? "Události pro vybraný den se nepodařilo načíst." : "Could not load events for the selected day."}</p>
              <button type="button" onClick={() => setDayReload((value) => value + 1)}>{tr("retry")}</button>
            </div>
          ) : <p role="status" data-calendar-day-state="loading">
            {language === "cs" ? "Načítám události vybraného dne…" : "Loading selected day's events…"}
          </p>
        ) : (
          <DayTimeline key={`${calendarScope}:${shownDay}`} app={app} mode="calendar" day={shownDay} eventsOnly={eventsOnly} eventAction={eventAction}
            dayEvents={remoteDay ? selectedDayRead?.events : undefined}
            empty={shownDay !== calendarToday
              ? <p className="attentionEmpty">{language === "cs" ? "Žádné události v dostupných datech pro vybraný den; úplnost není zaručena." : "No events in available data for this day; completeness is not guaranteed."}</p>
              : emptyToday ?? (sourceState ? <p className="attentionEmpty">{tr("capacityUnknown")}</p> : null)} />
        )}
        {shownDay === calendarToday && calendarFresh && !failed && shownFreeWindows.length > 0 &&
          <p>{tr("nearestFree")} {shownFreeWindows.slice(0, 3).map((window) =>
            `${new Date(window[0]).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: calendarTimezone })}–${new Date(window[1]).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: calendarTimezone })}`).join(", ")}</p>}
        {!eventsOnly && shownDay === calendarToday && dayPlanStatus && <p role="status">{dayPlanStatus}</p>}
      </section>
    ) : (
      <>
        <section className="calendarOverview" aria-labelledby="calendar-today-title"><h3 id="calendar-today-title">{tr("calendarTodayOverview")}</h3>
          {dayTaskList(calendarToday)}
          <DayTimeline app={app} mode="calendar" eventsOnly={eventsOnly} eventAction={eventAction}
            empty={emptyToday ?? (sourceState ? <p className="attentionEmpty">{tr("capacityUnknown")}</p> : null)} />
          {calendarFresh && !failed && shownFreeWindows.length > 0 && <p>{tr("nearestFree")} {shownFreeWindows.slice(0, 3).map((window) => `${new Date(window[0]).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: calendarTimezone })}–${new Date(window[1]).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: calendarTimezone })}`).join(", ")}</p>}
          {!eventsOnly && dayPlanStatus && <p role="status">{dayPlanStatus}</p>}</section>
        {/* Without a fresh source an empty week says nothing, so the heading goes too. */}
        {!(sourceState && nearby.length === 0) && <section className="calendarOverview" aria-labelledby="calendar-near-term-title"><h3 id="calendar-near-term-title">{tr("calendarNearTerm")}</h3>{nearby.length === 0 ? <p className="attentionEmpty">{tr("noEventsInThe")}</p> : <div className="calendarAgenda">{nearby.map((item) => "event" in item ? eventCard(item.event, true)
            : <CalendarTaskCard key={item.task.id} task={item.task} language={language} canOpen={openTasks} />)}</div>}</section>}
      </>
    )}
    <button type="button" className="textAction" onClick={() => setView("Today", eventsOnly ? { previewMyPlan: true } : undefined)}>{tr("openTodaySWork")} →</button>
    {sourceState !== "disconnected" && <button type="button" className="textAction" onClick={manageCalendar}>{tr("manageCalendars")} →</button>}
    {!previewCalendar && !failed && calendarStatus && <p role="status">{calendarStatus}</p>}
  </section> : null;
}
