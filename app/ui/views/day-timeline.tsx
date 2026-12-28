"use client";
import { eventTaskSpan, linkedEventTasks } from "../../../lib/calendar-decisions";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useState } from "react";
import { calendarOverviewIntersects } from "../../../lib/calendar-overview";
import { mobileCalendarEventsForDay } from "../../../lib/mobile-calendar-day";
import { calendarEventDisplay } from "../../../lib/calendar-event-display";
import {
  layoutDayTimeline, timelineNowOffset, TIMELINE_PX_PER_MINUTE, TIMELINE_PX_PER_MINUTE_NARROW, untimedRowHeight, type OverflowGroup, type PlacedTimelineItem, type TimelineSource,
} from "../../../lib/day-timeline";
import type { Entity } from "../../../lib/db";
import { planSlotsByTask } from "../../../lib/today-plan";
import { taskPreviewCompletionTone, taskPreviewStateText } from "../../../lib/lumi-completion-state";
import { mobileDesignV1Preview } from "../navigation";
import { LumiCompletionControl } from "./lumi-completion-control";
import type { CalendarEvent, DayPlanItem } from "../types";
import type { LumiApp } from "../use-lumi-app";
import { CalendarEventActions } from "./calendar-event-actions";
import { DeferChip } from "./defer-popover";
import { PopoverMenu } from "./popover-menu";
import { TodayTimeCell } from "./today-time-cell";

// One local day as a vertical time axis: every item is as tall as it lasts (1 px per minute, 0.8 on a
// narrow screen), so a 90-minute meeting is visibly longer than a 30-minute one. Events, accepted and
// proposed work blocks and tasks made from events sit at their time; overlapping items stand side by
// side. Items open a small panel with the details and the owner's actions (the same controls the lists
// carry). The axis itself is decorative: the items are a list in start order.

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (match, name: string) => name in values ? String(values[name]) : match);
const MINUTE = 60_000;

type Kind = "event" | "task" | "plan";
interface Entry extends TimelineSource {
  kind: Kind;
  title: string;
  event?: CalendarEvent;
  task?: Entity;
  block?: DayPlanItem;
  proposal?: boolean;
  hidden?: boolean;
  busy?: boolean;
  done?: boolean;
  allDay?: boolean;
  conflict?: boolean;
  underlay?: boolean;
  /** Length used when the item is not drawn from clock times (all-day items have none). */
  minutes?: number;
}

export function DayTimeline({ app, mode, empty, day, dayEvents, eventsOnly = false, eventAction }: {
  app: LumiApp; mode: "today" | "calendar"; empty?: ReactNode; day?: string; dayEvents?: CalendarEvent[]; eventsOnly?:boolean;
  /** Replaces the legacy event actions in the target-only Calendar; `onAct` closes the panel. */
  eventAction?: (event: CalendarEvent, onAct?: () => void) => ReactNode;
}) {
  const { applyDayPlanAction, activeWorkspaceId, writeWorkspaceId, busyCalendarDayEvents, calendarDayEvents, calendarDayEventsAll, calendarEvents, calendarEventTasks, calendarTimezone, calendarToday, createCalendarEventTask,
    dayPlanBusy, dayPlanNow, todayTimelineTaskIds, inspect, isCalendarEventHidden, items, language, notificationState, todayTasks, tr, unhideCalendarEvent, visibleDayPlan, calendarEventNeedsQuestion, effectiveBusyCalendarEvents } = app;
  // Today retains its existing semantics. The new mobile-only Calendar prop
  // selects one civil day from the same connected legacy feed.
  const shownDay = mode === "calendar" && day ? day : calendarToday;
  const isCurrentDay = shownDay === calendarToday;
  const selectedDayEvents = useMemo(() =>
    dayEvents
      // The server filters UTC timestamp intersections, not VALUE=DATE civil
      // days: an adjacent all-day event can overlap the queried local midnight
      // in either direction. Apply the shared civil-date predicate here too.
      ? mobileCalendarEventsForDay(dayEvents, shownDay, calendarTimezone)
      : mode === "calendar" && !isCurrentDay
        ? mobileCalendarEventsForDay(calendarEvents, shownDay, calendarTimezone)
        : calendarDayEventsAll,
    [dayEvents, mode, isCurrentDay, calendarEvents, calendarDayEventsAll, shownDay, calendarTimezone]);
  const calendarWorkspaceId = activeWorkspaceId === "all" ? writeWorkspaceId : activeWorkspaceId;
  // Day-specific API results are separate from Today's global event feed.
  // Re-resolve converted tasks against their current workspace, or the same
  // event would reappear as a second standalone event in the selected day.
  const fetchedLinkedTasks = useMemo(() => dayEvents
    ? linkedEventTasks(items, calendarWorkspaceId, selectedDayEvents)
    : null, [dayEvents, items, calendarWorkspaceId, selectedDayEvents]);
  const dayLinkedTasks = fetchedLinkedTasks ?? calendarEventTasks;
  const selectedBusyEvents = useMemo(() =>
    mode === "calendar" && !isCurrentDay ? effectiveBusyCalendarEvents(selectedDayEvents) : busyCalendarDayEvents,
    [mode, isCurrentDay, effectiveBusyCalendarEvents, selectedDayEvents, busyCalendarDayEvents]);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 560px)");
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const pxPerMinute = narrow ? TIMELINE_PX_PER_MINUTE_NARROW : TIMELINE_PX_PER_MINUTE;
  const locale = language === "cs" ? "cs-CZ" : "en-GB";
  const clock = useMemo(() => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: calendarTimezone }), [locale, calendarTimezone]);

  const entries = useMemo<Entry[]>(() => {
    // Today shows what the agenda shows (no hidden events, no events that became tasks); Calendar shows all.
    const agendaIds = new Set(calendarDayEvents.map((event) => event.id));
    const result: Entry[] = [];
    const taskIds = new Set<string>();
    for (const event of selectedDayEvents) {
      const task = eventsOnly ? null : dayLinkedTasks.get(event.id);
      if (task) {
        // Today shows the task only where it is a Today task (same predicate as the list leaving it out).
        if (mode === "today" && !todayTimelineTaskIds.has(task.id)) continue;
        // The same span the Today predicate checks (lib/calendar-decisions.ts).
        const { end, minutes: estimate } = eventTaskSpan(event, task);
        taskIds.add(task.id);
        result.push({ id: `event:${event.id}`, kind: "task", title: task.title || event.title, start: event.start, end: Number.isFinite(end) ? new Date(end).toISOString() : event.end,
          event, task, done: task.status !== "open", allDay: event.allDay, minutes: estimate || undefined });
        continue;
      }
      // The current target Calendar must not inherit an irreversible legacy hide.
      // Legacy Today and the off-profile Calendar keep their original decisions.
      const hidden = !eventsOnly && isCalendarEventHidden(event);
      if (mode === "today" ? !agendaIds.has(event.id) : false) continue;
      result.push({ id: `event:${event.id}`, kind: "event", title: event.title, start: event.start, end: event.end, event, hidden, busy: event.busy, allDay: event.allDay, underlay: hidden });
    }
    if (!eventsOnly && visibleDayPlan && isCurrentDay) {
      const blocks = [
        ...visibleDayPlan.existingBlocks.map((block) => ({ block, proposal: false })),
        ...visibleDayPlan.planBlocks.map((block) => ({ block, proposal: true })),
      ];
      for (const { block, proposal } of blocks) {
        if (!block.start || !block.end || taskIds.has(block.taskId)) continue;
        result.push({ id: `${proposal ? "proposal" : "existing"}:${block.taskId}:${block.start}`, kind: "plan", title: block.title, start: block.start, end: block.end, block, proposal,
          task: items.find((item) => item.id === block.taskId && item.type === "task") });
      }
    }
    // A conflict is a plan block over a busy event or over another plan block (events beside each other are normal).
    const busyIds = new Set(selectedBusyEvents.map((event) => event.id));
    const occupying = result.filter((entry) => !entry.allDay && (entry.kind === "plan" || (entry.kind === "event" && entry.event && busyIds.has(entry.event.id))));
    for (let left = 0; left < occupying.length; left += 1) {
      for (let right = left + 1; right < occupying.length; right += 1) {
        const a = occupying[left], b = occupying[right];
        if (a.kind !== "plan" && b.kind !== "plan") continue;
        if (!calendarOverviewIntersects(a, b, calendarTimezone)) continue;
        a.conflict = true;
        b.conflict = true;
      }
    }
    return result;
  }, [mode, todayTimelineTaskIds, calendarDayEvents, selectedDayEvents, dayLinkedTasks, calendarTimezone, selectedBusyEvents, isCalendarEventHidden, items, visibleDayPlan, isCurrentDay, eventsOnly]);

  const allDay = useMemo(() => entries.filter((entry) => entry.allDay), [entries]);
  const timed = useMemo(() => entries.filter((entry) => !entry.allDay), [entries]);
  const layout = useMemo(() => layoutDayTimeline(timed, {
    day: shownDay, timezone: calendarTimezone, pxPerMinute, fitToItems: mode === "today", maxColumns: narrow ? 3 : 4,
    workdayStart: notificationState?.preferences.workdayStart, workdayEnd: notificationState?.preferences.workdayEnd,
  }), [timed, mode, narrow, shownDay, calendarTimezone, pxPerMinute, notificationState?.preferences.workdayStart, notificationState?.preferences.workdayEnd]);
  const nowTop = isCurrentDay ? timelineNowOffset(layout, dayPlanNow) : null;

  // Calendar only: today's open tasks that have no time on the axis, each as tall as its estimate.
  // (Today lists them right below, in the working list.)
  const placedTaskIds = new Set(entries.flatMap((entry) => entry.task ? [entry.task.id] : []));
  const scheduledTasks = isCurrentDay ? todayTasks : items.filter((item) =>
    item.type === "task" && item.workspaceId === calendarWorkspaceId && item.properties.when === shownDay);
  const untimed = mode === "calendar" && !eventsOnly ? scheduledTasks.filter((task) =>
    task.type === "task" && task.status === "open" && !placedTaskIds.has(task.id)) : [];
  const planSlots = isCurrentDay ? planSlotsByTask(visibleDayPlan) : new Map();

  if (entries.length === 0 && untimed.length === 0) return <>{empty}</>;

  const minutesText = (minutes: number) => fill(tr("timelineMinutes"), { n: minutes });
  const timeText = (item: PlacedTimelineItem<Entry>) =>
    `${clock.format(new Date(layout.dayStartMs + item.startMinute * MINUTE))}–${clock.format(new Date(layout.dayStartMs + item.endMinute * MINUTE))}`;
  const kindText = (entry: Entry) => tr(entry.kind === "event" ? "timelineKindEvent" : entry.kind === "task" ? "timelineKindTask" : "timelineKindPlan");
  const flags = (entry: Entry) => [
    entry.kind === "event" && entry.hidden && tr("calEventHiddenLabel"),
    entry.kind === "event" && !entry.hidden && (entry.busy ? tr("busy") : tr("freeTime")),
    entry.kind === "plan" && tr(entry.proposal ? "dayPlanProposed" : entry.block?.planningSource === "albert-day-plan" ? "dayPlanApproved" : "dayPlanExisting"),
    entry.done && tr("Completed"),
    entry.conflict && tr("calendarConflict"),
  ].filter(Boolean).join(", ");

  const panel = (entry: Entry, when: string, close: (returnFocus?: boolean) => void) => {
    const event = entry.event;
    const display = event ? calendarEventDisplay(event, { language, timezone: calendarTimezone, day: shownDay }) : null;
    const continuation = display ? [display.continuesFromPreviousDay && tr("calendarContinuesFromPreviousDay"), display.continuesIntoNextDay && tr("calendarContinuesIntoNextDay")].filter(Boolean).join(" · ") : "";
    return (
      <div className="dayTimelinePanel" data-timeline-panel={entry.id}
        onClick={(click) => { if (click.target instanceof Element && click.target.closest("[data-event-answer='yes'], [data-event-create-task]")) close(true); }}>
        <p className="timeMenuHead"><strong>{entry.title}</strong><span>{[when, kindText(entry), flags(entry)].filter(Boolean).join(" · ")}</span></p>
        {continuation && <p className="dayTimelineNote">{continuation}</p>}
        {entry.kind === "event" && event && (entry.hidden ? (
          <div className="calendarEventRow"><button type="button" className="calendarEventHide" data-event-unhide={event.id} disabled={app.legacyWritesDisabled} title={app.legacyReadOnlyHint} aria-label={fill(tr("calEventUnhideLabel"), { title: event.title })}
            onClick={() => { close(false); void unhideCalendarEvent(event); }}>{tr("calEventUnhide")}</button></div>
        ) : (
          <>
            <p className="dayTimelineNote">{event.allDay ? `${tr("allDay")} · ${display?.detail}` : display?.detail} · {tr("calendarReadOnlyEvent")}</p>
            {!eventsOnly && <CalendarEventActions app={app} event={event}
              linkedTask={fetchedLinkedTasks ? dayLinkedTasks.get(event.id) ?? null : undefined} />}
            {eventAction?.(event, () => close(true))}
            {!eventsOnly && !calendarEventNeedsQuestion(event) && (
              <button type="button" data-event-create-task={event.id} disabled={app.legacyWritesDisabled} title={app.legacyReadOnlyHint} onClick={() => void createCalendarEventTask(event)}>{tr("calEventCreateTask")}</button>
            )}
          </>
        ))}
        {!eventsOnly && entry.kind === "task" && event && <CalendarEventActions app={app} event={event}
          linkedTask={fetchedLinkedTasks ? dayLinkedTasks.get(event.id) ?? null : undefined} />}
        {entry.kind === "task" && entry.task?.status === "open" && app.activeWorkspaceId !== "all" && <DeferChip app={app} task={entry.task} />}
        {entry.kind === "plan" && (
          <div className="timeMenuActions">
            {entry.proposal && <p className="dayTimelineNote">{tr("calendarProposalNeedsApproval")}</p>}
            {entry.task && <button type="button" onClick={() => { close(false); void inspect(entry.task as Entity); }}>{tr("timelineOpenTask")}</button>}
            {entry.proposal && entry.block && (
              <button type="button" className="primaryAction" disabled={dayPlanBusy || app.legacyWritesDisabled} title={app.legacyReadOnlyHint} onClick={() => { close(true); void applyDayPlanAction(entry.block as DayPlanItem, "accepted"); }}>{tr("calendarReviewProposal")}</button>
            )}
          </div>
        )}
      </div>
    );
  };

  const classes = (entry: Entry) => [
    "dayTimelineBlock", `is-${entry.kind}`,
    entry.kind === "event" && !entry.hidden ? (entry.busy ? "busy" : "free") : "",
    entry.hidden ? "isHidden" : "", entry.proposal ? "isProposal" : "", entry.done ? "isDone" : "", entry.conflict ? "isConflict" : "",
  ].filter(Boolean).join(" ");

  const stale = mode === "today" && !app.calendarFresh && app.calendarDayEvents.length > 0;
  const body = (
    <div className="dayTimeline" data-day-timeline={mode} style={{ "--tl-scale": pxPerMinute } as CSSProperties}>
      {allDay.length > 0 && (
        <ul className="dayTimelineAllDay" aria-label={tr("timelineAllDay")}>
          {allDay.map((entry) => {
            const label = `${entry.title}, ${tr("timelineAllDay")}${flags(entry) ? `, ${flags(entry)}` : ""}`;
            return (
              <li key={entry.id}>
                <PopoverMenu role="group" className="dayTimelineItemMenu" label={fill(tr("timelineItemMenu"), { title: entry.title })} triggerLabel={label}
                  triggerClassName={classes(entry) + " isAllDay"} triggerData={{ "data-timeline-item": entry.id }}
                  triggerContent={<>{mode === "today" && mobileDesignV1Preview && app.mobilePlanPreviewActive && entry.kind === "event" &&
                    <span className="myPlanV1EventIcon" aria-hidden="true">▦</span>}<span className="dtTitle">{entry.title}</span><span className="dtMeta">{tr("timelineAllDay")}</span></>}>
                  {(close) => panel(entry, tr("timelineAllDay"), close)}
                </PopoverMenu>
              </li>
            );
          })}
        </ul>
      )}
      {layout.items.length > 0 && (
        <div className="dayTimelineBody" style={{ height: layout.height }}>
          <div className="dayTimelineAxis" aria-hidden="true">
            {layout.hours.map((hour) => <div key={hour.minute} className={`dayTimelineHour ${nowTop !== null && Math.abs(hour.top - nowTop) < 16 ? "isUnderNow" : ""}`.trim()} style={{ top: hour.top }}><span>{hour.label}</span></div>)}
          </div>
          <ol className="dayTimelineItems" aria-label={tr("timelineTitle")}>
            {/* One list in time order: single items and "+N" groups, so Tab and screen readers follow the day. */}
            {[...layout.items.map((placed) => ({ start: placed.startMinute, placed, group: null as OverflowGroup<Entry> | null })),
              ...layout.overflow.map((group) => ({ start: group.startMinute, placed: null as PlacedTimelineItem<Entry> | null, group }))]
              .sort((a, b) => a.start - b.start || (a.group ? 1 : 0) - (b.group ? 1 : 0))
              .map(({ placed, group }) => {
              if (group) return (
                <li key={group.id} className="dayTimelineItem" style={{ top: group.top, height: group.height, "--col": group.column, "--cols": group.columns } as CSSProperties}>
                  <PopoverMenu role="group" className="dayTimelineItemMenu" label={fill(tr("timelineMoreLabel"), { n: group.items.length })} triggerLabel={fill(tr("timelineMoreLabel"), { n: group.items.length })}
                    triggerClassName="dayTimelineBlock dayTimelineMore" triggerData={{ "data-timeline-more": group.id }}
                    triggerContent={<span className="dtTitle">+{group.items.length}</span>}>
                    {(close) => <OverflowList group={group} when={timeText} minutesText={minutesText} panel={panel} close={close} />}
                  </PopoverMenu>
                </li>
              );
              if (!placed) return null;
              const entry = placed.source;
              const when = timeText(placed);
              const minutes = entry.minutes ?? placed.durationMinutes;
              const continues = [placed.continuesFromPreviousDay && tr("calendarContinuesFromPreviousDay"), placed.continuesIntoNextDay && tr("calendarContinuesIntoNextDay")].filter(Boolean).join(", ");
              const label = `${entry.title}, ${when}, ${minutesText(minutes)}, ${kindText(entry)}${flags(entry) ? `, ${flags(entry)}` : ""}${continues ? `, ${continues}` : ""}`;
              return (
                <li key={entry.id} className={`dayTimelineItem ${placed.underlay ? "isUnderlay" : ""}`.trim()} style={{ top: placed.top, height: placed.height, "--col": placed.column, "--cols": placed.columns } as CSSProperties}>
                  <PopoverMenu role="group" className="dayTimelineItemMenu" label={fill(tr("timelineItemMenu"), { title: entry.title })} triggerLabel={label}
                    triggerClassName={`${classes(entry)} ${placed.height < 40 ? "isCompact" : ""}`.trim()}
                    triggerData={{ "data-timeline-item": entry.id, "data-timeline-minutes": String(minutes), "data-timeline-kind": entry.kind }}
                    triggerContent={<>{mode === "today" && mobileDesignV1Preview && app.mobilePlanPreviewActive && entry.kind === "event" &&
                      <span className="myPlanV1EventIcon" aria-hidden="true">▦</span>}<span className="dtTitle">{entry.title}</span><span className="dtMeta">{when} · {minutesText(minutes)}</span><span className="dtDur" aria-hidden="true">· {minutesText(minutes)}</span></>}>
                    {(close) => panel(entry, `${when} · ${minutesText(minutes)}`, close)}
                  </PopoverMenu>
                </li>
              );
            })}
          </ol>
          {nowTop !== null && <div className="dayTimelineNow" style={{ top: nowTop }} aria-hidden="true"><span>{tr("timelineNow")}</span></div>}
        </div>
      )}
      {untimed.length > 0 && (
        <section className="dayTimelineUntimed" aria-labelledby="day-timeline-untimed-title">
          <h4 id="day-timeline-untimed-title">{tr("timelineUntimed")}</h4>
          <ul>
            {untimed.map((task) => {
              const estimate = typeof task.properties.estimatedMinutes === "number" && task.properties.estimatedMinutes > 0 ? task.properties.estimatedMinutes : null;
              return (
                <li key={task.id} className="dayTimelineUntimedRow" data-untimed-task={task.id}
                  style={mobileDesignV1Preview ? undefined : { minHeight: untimedRowHeight(estimate, pxPerMinute) }}>
                  {mobileDesignV1Preview ? (
                    <LumiCompletionControl className="check" kind="task" tone={taskPreviewCompletionTone(task, app.today)} complete={false}
                      stateLabel={taskPreviewStateText(taskPreviewCompletionTone(task, app.today), language)}
                      actionLabel={`${tr("complete")} ${task.title || tr("untitledItem")}`}
                      blockedReason={language === "cs" ? "Zvolte konkrétní prostor a vyčkejte na synchronizaci." : "Select a workspace and finish synchronization."}
                      disabled={app.activeWorkspaceId === "all" || app.unsent.has(task.id) || app.heldReasons.has(task.id)}
                      onClick={() => void app.done(task.id)} />
                  ) : (
                    <button type="button" className="check" aria-label={`${tr("complete")} ${task.title || tr("untitledItem")}`}
                       disabled={app.legacyWritesDisabled} title={app.legacyReadOnlyHint}
                      onClick={() => void app.done(task.id)}>○</button>
                  )}
                  <span className="dayTimelineUntimedMain">
                    <button type="button" className="taskRowOpen" onClick={() => void inspect(task)}>{task.title || tr("untitledItem")}</button>
                    {(!mobileDesignV1Preview || estimate) && <small data-timeline-estimate>{estimate ? minutesText(estimate) : tr("timelineNoEstimate")}</small>}
                  </span>
                  {/* Today's plan feedback must not appear on a different selected day. */}
                  {isCurrentDay && <TodayTimeCell app={app} task={task} slot={planSlots.get(task.id)} />}
                  {app.activeWorkspaceId !== "all" && <DeferChip app={app} task={task} />}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
  if (mode === "calendar") return body;
  // Today: the day overview above the working list; the stale-calendar note is said once, here.
  return (
    <section className="todayCalendarCommitments dayTimelineSection" aria-labelledby="today-calendar-title">
      <h2 id="today-calendar-title">{tr("timelineTitle")}</h2>
      {stale && <p role="status">{tr("dayPlanStale")}</p>}
      {body}
    </section>
  );
}

// The items that did not fit beside each other: a list; choosing one shows its panel, with a way back.
function OverflowList({ group, when, minutesText, panel, close }: {
  group: OverflowGroup<Entry>;
  when: (item: PlacedTimelineItem<Entry>) => string;
  minutesText: (minutes: number) => string;
  panel: (entry: Entry, when: string, close: (returnFocus?: boolean) => void) => ReactNode;
  close: (returnFocus?: boolean) => void;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const picked = group.items.find((item) => item.id === chosen);
  if (picked) return <>{panel(picked.source, `${when(picked)} · ${minutesText(picked.source.minutes ?? picked.durationMinutes)}`, close)}<button type="button" onClick={() => setChosen(null)}>←</button></>;
  return (
    <ul className="dayTimelineMoreList">
      {group.items.map((item) => (
        <li key={item.id}><button type="button" data-timeline-more-item={item.id} onClick={() => setChosen(item.id)}>{item.source.title} · {when(item)} · {minutesText(item.source.minutes ?? item.durationMinutes)}</button></li>
      ))}
    </ul>
  );
}
