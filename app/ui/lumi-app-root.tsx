"use client";
import {PlanningReadContext} from "./target-planning-context";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { TargetSidebarContext } from "./target-sidebar-context";
import { LegacyWritesContext } from "./legacy-writes-context";
import { useLumiApp } from "./use-lumi-app";
import { closeTargetDetail, expectFocusReturn, focusPendingRow, useTargetSearch } from "./target-detail-state";
import { writeTargetReadingScope } from "../../lib/target-reading-scope-nav";
import { scopeFromSearch } from "../../lib/view-url";
import { detailActivation, detailRouteKey, isParentOf, isTargetAddress, viewOfSearch, type DetailActivation } from "../../lib/target-detail-route";
import { activeTargetViewFor, detailsActive, targetViewsFor, targetShellNavigationFor } from "../../lib/target-shell-views";
import { detailCopy } from "../../lib/target-detail-copy";
import type { TargetUiEdits } from "../../lib/target-ui-config";
import { mobileDesignV1Preview } from "./navigation";
import { mainTitleSearchLegacySurfaces } from "../../lib/target-main-title-search-ui";
import { archiveReadView } from "../../lib/task-views";
import { projectSyncNoticeLabel } from "../../lib/project-sync-notice";
import { AuthScreen } from "./views/auth-screen";
import { Sidebar } from "./views/sidebar";
import { Topbar } from "./views/topbar";
import { CalendarView } from "./views/calendar-view";
import { HomeView } from "./views/home-view";
import { TodayFooter, TodayHeaderMeta, TodayTop } from "./views/today-view";
import { SearchResults } from "./views/search-results";
import { ContextView } from "./views/context-view";
import { AgentsView } from "./views/agents-view";
import { SettingsView } from "./views/settings-view";
import { EntityList } from "./views/entity-list";
import { GmailReader } from "./views/gmail-reader";
import { MobileNav } from "./views/mobile-nav";
import { DesktopCaptureFab } from "./views/desktop-capture-fab";
import { CaptureDialog } from "./views/capture-dialog";
import { DetailPanel } from "./views/detail-panel";
import { AssistantPanel } from "./views/assistant-panel";
import { TargetAssistantPanel } from "./views/target-assistant-panel";
import { ConfirmDialog } from "./views/confirm-dialog";
import { DeferPopover } from "./views/defer-popover";
import { HeldBack } from "./views/held-back";
import { LegacyDeviceRescueNotice } from "./legacy-device-rescue-notice";
import { OfflineRecoveryDialog } from "./views/offline-recovery-dialog";

// R3-FE-2: loaded (with its CSS) only when the server page enabled the target My Plan.
const TargetMyPlan = dynamic(() => import("./target-my-plan"), { ssr: false });
const TargetScopeBand = dynamic(() => import("./target-scope-band"), { ssr: false });
const TargetOverview = dynamic(() => import("./target-overview"), { ssr: false });
const TargetInbox = dynamic(() => import("./target-inbox"), { ssr: false });

// R3-FE-3: the scope switcher and the server-backed Projects / Notes lists load only
// when the server page enabled target scopes; otherwise they are never fetched.
const TargetScopeSwitcher = dynamic(() => import("./target-scope-switcher"), { ssr: false });
const TargetScopeLists = dynamic(() => import("./target-scope-lists"), { ssr: false });

// R3-FE-05: search in the main shell only when the target backend and UI opt in.
const TargetMainTitleSearch = dynamic(() => import("./target-main-title-search"), { ssr: false });

// R3-FE-4a: authorized details inside the main app; loaded only when a detail flag is on.
const TargetDetailPanel = dynamic(() => import("./target-detail-panel"), { ssr: false });
// R3-CAPTURE-1: read-only, real actor-private Area catalogue in target Notes.
const TargetPrivateNoteAreaChooser = dynamic(() => import("./target-private-note-area-chooser"), { ssr: false });
const TargetPrivateQuickCapture = dynamic(() => import("./target-private-quick-capture"), { ssr: false });
const TargetPrivateTaskCreatedNotice = dynamic(() => import("./target-private-task-created-notice"), { ssr: false });

export type TargetDetailsProps = { task: boolean; project: boolean; note: boolean };
export type TargetScopesProps = { enabled: boolean; projects: boolean; notes: boolean };
export type TargetEditsProps = TargetUiEdits;
export type TargetCreatesProps = { projects:boolean; projectTasks:boolean };
export type TargetMyPlanProps = { enabled: boolean; statusWrite: boolean; whenWrite: boolean };

export function LumiAppRoot({ targetAssistant = false, targetHomeSummary = false, targetHomeAttention = false, targetInboxRead = false, targetInboxC3b = false, targetMyPlan, targetScopes, targetDetails, targetEdits, targetCreates, targetNoteEdit = false, targetProjectEdit = false, targetPrivateNoteAreas = false, targetPrivateNoteCreate = false, targetPrivateTaskCreate = false, targetSearch = false, humanWikiSourceStatusEnabled = false, targetPlanning }: { targetAssistant?:boolean; targetPlanning?: { deferLoad: boolean; projectComplete: boolean; calendarTasks: boolean }; targetHomeSummary?:boolean; targetHomeAttention?:boolean; targetInboxRead?:boolean; targetInboxC3b?:boolean; targetMyPlan?: TargetMyPlanProps; targetScopes?: TargetScopesProps; targetDetails?: TargetDetailsProps; targetEdits?: TargetEditsProps; targetCreates?: TargetCreatesProps; targetNoteEdit?: boolean; targetProjectEdit?: boolean; targetPrivateNoteAreas?: boolean; targetPrivateNoteCreate?: boolean; targetPrivateTaskCreate?: boolean; targetSearch?: boolean; humanWikiSourceStatusEnabled?: boolean } = {}) {
  // Owner decision 2026-11-09: with target scopes on, the single global scope governs the
  // sidebar projects, the inspector and quick capture (see docs/R3-FE-04A-DETAILS.md).
  const scopesOn = Boolean(targetScopes?.enabled);
  const [planDateHost, setPlanDateHost] = useState<HTMLDivElement | null>(null);
  const [planAccentHost, setPlanAccentHost] = useState<HTMLDivElement | null>(null);
  // All staging, Area and write flags must be on before the global FAB opens
  // the R3 private-note creator; no implicit legacy-write fallback.
  const targetCapture=Boolean(scopesOn&&targetScopes?.notes&&targetPrivateNoteAreas&&
    targetPrivateNoteCreate&&mobileDesignV1Preview);
  const [areaChooserOpen,setAreaChooserOpen]=useState(false);
  const [captureKind,setCaptureKind]=useState<"choose"|"note">("choose");
  const [captureAfterDetailClose,setCaptureAfterDetailClose]=useState(false);
  const areaChooserOpener=useRef<HTMLElement|null>(null);
  const [noteListRevision,setNoteListRevision]=useState(0);
  const detailGates = { task: Boolean(targetDetails?.task), project: Boolean(targetDetails?.project), note: Boolean(targetDetails?.note) };
  // The Task branch is only useful with the authorized task detail/plan.
  // No standalone task may be created into an otherwise undiscoverable target store.
  const taskCaptureReady=Boolean(targetPrivateTaskCreate&&targetCapture&&
    targetMyPlan?.enabled&&detailGates.task);
  const shellInput = { scopesOn, projectsList: Boolean(targetScopes?.projects), notesList: Boolean(targetScopes?.notes),
    myPlan: Boolean(targetMyPlan?.enabled), v1Shell: mobileDesignV1Preview, homeRead:targetHomeSummary, inboxRead:targetInboxRead };
  // C-1: the fully enabled personal-v1 profile has a target-only primary
  // navigation and a separate archive. Partial/off profiles keep old UI.
  const shellNavigation=targetShellNavigationFor({...shellInput,targetSearch,quickCapture:targetCapture});
  // Details act only on views that really render target data (never on legacy views).
  const targetViews = targetViewsFor({...shellInput,personalV1:shellNavigation.personalV1});
  const detailsOn = detailsActive(detailGates, targetViews);
  const targetInboxEnabled=shellNavigation.personalV1&&shellNavigation.byView.Inbox==="primary";
  const app = useLumiApp({ targetDetails: detailsOn, targetUnified: scopesOn, targetViews: detailsOn ? targetViews : [], preferTargetPlan: shellNavigation.personalV1, targetInboxEnabled });
  const {
    activeWorkspace,
    activeWorkspaceId,
    authState,
    language,
    restore,
    tr,
    undo,
    view,
    workspaceName,
  } = app;
  const planActive = mobileDesignV1Preview && app.mobilePlanPreviewActive && view === "Today";
  const { scopeList, targetPlan, active: activeTargetView } = activeTargetViewFor({ ...shellInput, view, planActive, personalV1:shellNavigation.personalV1 });
  // Read-only Notes chooser remains view-scoped; a gated global capture does not.
  useEffect(()=>{
    if(!targetCapture)setAreaChooserOpen(false);
  },[view,scopesOn,targetPrivateNoteAreas,targetCapture]);
  function openAreaChooser(fromTargetDetail=false,kind:"choose"|"note"="choose"){
    if(!targetPrivateNoteAreas||areaChooserOpen||captureAfterDetailClose||
      app.offlineView||app.capture||app.moreOpen||app.assistantOpen||
      app.confirmRequest||document.visibilityState!=="visible"||!navigator.onLine)return;
    // Other dialogs must never be bypassed. The target detail is the one
    // exception: first close it as a history step, THEN mount capture.
    if(document.querySelector('[aria-modal="true"]:not([data-testid="target-detail"])'))return;
    if(detailPanel){
      if(!fromTargetDetail||!targetCapture)return;
      areaChooserOpener.current=null; // its button unmounts; use the live FAB on dismiss
      setCaptureKind(kind);
      setCaptureAfterDetailClose(true);
      closeTargetDetail(detailRoute);
      return;
    }
    if(document.querySelector('[aria-modal="true"]'))return;
    areaChooserOpener.current=document.activeElement instanceof HTMLElement
      ?document.activeElement:null;
    setCaptureKind(kind);
    setAreaChooserOpen(true);
  }
  function closeAreaChooser(){
    setAreaChooserOpen(false);
    window.requestAnimationFrame(()=>{
      const opener=areaChooserOpener.current;
      const focusable=(element:HTMLElement)=>element.isConnected&&
        element.getClientRects().length>0;
      const fabCandidates=document.querySelectorAll<HTMLElement>(
        '[data-target-private-capture-fab]:not([disabled])');
      const fallback=Array.from(fabCandidates).find(focusable) ??
        Array.from(document.querySelectorAll<HTMLElement>(
          '[data-testid="target-private-area-open"]:not([disabled])')).find(focusable);
      if(opener&&focusable(opener))opener.focus();
      else fallback?.focus();
      areaChooserOpener.current=null;
    });
  }
  function createdPrivateNote(){
    closeAreaChooser();
    setNoteListRevision(v=>v+1);
    // Write Area is always explicit/private. If the user was reading only
    // Shared, show the authorized Personal read scope after successful CREATE
    // rather than an empty Shared Notes list. A scope is never write consent.
    if(targetCapture&&scopeFromSearch(window.location.search)==="shared")
      writeTargetReadingScope("personal");
    // Never append a client-fabricated row. Re-read the authorized Notes index.
    if(targetCapture&&view!=="Notes")app.setView("Notes");
  }
  const detailSearch = useTargetSearch(detailsOn);
  const activation: DetailActivation = detailsOn
    ? detailActivation({ search: detailSearch, gates: detailGates, activeTargetView }) : { state: "none" };
  const detailPanel = detailsOn && activation.state !== "none";
  const detailRoute = activation.state === "route" ? activation.route : null;
  const detailKey = detailRoute !== null ? detailRouteKey(detailRoute) : activation.state;
  useEffect(()=>{
    if(!captureAfterDetailClose||detailPanel)return;
    setCaptureAfterDetailClose(false);
    if(targetCapture&&document.visibilityState==="visible"&&navigator.onLine&&
      !app.offlineView&&!app.capture&&!app.moreOpen&&!app.assistantOpen&&
      !app.confirmRequest&&!document.querySelector('[aria-modal="true"]'))
      setAreaChooserOpen(true);
  },[captureAfterDetailClose,detailPanel,targetCapture,app.offlineView,app.capture,
    app.moreOpen,app.assistantOpen,app.confirmRequest]);
  // After a detail closed (Close, Back, Forward), focus returns to the row that opened it;
  // opening a deeper detail (project -> its task) never returns focus to the list.
  const previousRoute = useRef<typeof detailRoute>(null);
  useEffect(() => {
    if (!detailsOn) return;
    const previous = previousRoute.current;
    previousRoute.current = detailRoute;
    // Capture is taking ownership of focus. Do not schedule the detail's old
    // row-focus restoration into the new private modal (rAF may run later).
    if(captureAfterDetailClose)return;
    if (previous !== null && !isParentOf(previous, detailRoute)) expectFocusReturn(previous);
    const frame = window.requestAnimationFrame(() => {
      // A successful refresh can also remove the originating row (e.g. revoked
      // access). When the detail has fully closed, offer its list status as a
      // neutral fallback regardless of ready/loading/error; the row wins if
      // still present. Do not consume a pending nested-detail return here.
      const listStatus = activation.state === "none"
        ? document.querySelector<HTMLElement>(".targetScopeList .targetScopeStatus")
        : null;
      focusPendingRow(listStatus ?? document.querySelector<HTMLElement>(".appPane .pageTitleRow h1"), Boolean(listStatus));
    });
    return () => window.cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailsOn, detailKey]);
  // A legitimate typed link to ANOTHER active target view (e.g. ?view=Notes&noteId=... while Projects is
  // shown) switches the shell to that view and opens it; the address is kept (never rewritten).
  useEffect(() => {
    if (!detailsOn || !isTargetAddress(detailSearch, targetViews)) return;
    const wanted = viewOfSearch(detailSearch);
    if (wanted === null || wanted === activeTargetView) return;
    if (wanted === "MyPlanPreview") app.setView("Today", { previewMyPlan: true, keepAddress: true });
    else app.setView(wanted, { keepAddress: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailsOn, detailSearch, activeTargetView]);
  if (authState !== "ready" && !app.offlineView) {
    return (
      <AuthScreen app={app} />
    );
  }
  const targetOverview=shellNavigation.personalV1&&targetHomeSummary&&(view==="Home"||view==="Upcoming");
  // A target Inbox address may never fall through to EntityList (legacy tasks/mail).
  // Keep fail-closed until its authorized HTTP reader and UI are connected.
  const targetInboxActive=targetInboxEnabled&&view==="Inbox";
  const scopeSwitcher = scopeList !== null || (scopesOn && (targetPlan || targetOverview || (targetSearch && view==="Search")));
  // The legacy inspector is never fed legacy records in a target view.
  const targetView = scopeList !== null || targetPlan || targetOverview || targetInboxActive || (targetSearch && view==="Search");
  const legacyInspector = Boolean(app.selected) && !(scopesOn && targetView);
  // Unified target mode: views that still show legacy data are read-only (no target create/edit API yet).
  // The router internally represents target My Plan as Today; it is *not* archival.
  const archiveView=shellNavigation.personalV1&&!targetPlan&&
    shellNavigation.byView[view as keyof typeof shellNavigation.byView]==="archive";
  const legacyReadOnly = app.legacyWritesDisabled &&
    (archiveView||(!targetView&&["Home","Inbox","Today"].includes(view)));
  // A navigable My Plan requires both its target feature gate and the v1 shell.
  const legacyMyPlanAvailable = Boolean(targetMyPlan?.enabled && mobileDesignV1Preview);
  // Do not mount legacy task rows or local held-back titles underneath
  // server-authorized Search, including before the first explicit query.
  const legacySearchSurfaces = mainTitleSearchLegacySurfaces(targetSearch,view);
  const homeAppearance = archiveReadView(view) === "Home";
  return (
    <LegacyWritesContext.Provider value={{ disabled: app.legacyWritesDisabled, hint: app.legacyReadOnlyHint }}>
    <main className={`appShell view-${view.toLowerCase()}${legacyInspector || detailPanel ? " inspectorOpen" : ""}${view === "Projects" && app.openProject ? " projectPageOpen" : ""}`} data-design-system={mobileDesignV1Preview ? "lumi-v1" : undefined} data-workspace-tone={shellNavigation.personalV1 ? undefined : app.activeWorkspaceTone} data-nav-tint={shellNavigation.personalV1 ? "scope" : undefined}
      data-my-plan-preview={mobileDesignV1Preview && app.mobilePlanPreviewActive && view === "Today" ? "true" : undefined}>
      {scopesOn && <TargetScopeBand />}
      <TargetSidebarContext.Provider value={scopesOn && targetScopes?.projects ? { projects: true, openable: detailsOn && detailGates.project } : undefined}>
        <Sidebar app={app} navigation={shellNavigation} targetPlan={Boolean(targetMyPlan?.enabled)}
          onTargetCapture={targetCapture?()=>openAreaChooser():undefined} />
      </TargetSidebarContext.Provider>
      <section className="appPane">
        {app.offlineView && (
          <div className="offlineStart" role="status">
            <p><b>{tr("offlineStartTitle")}</b> {tr("offlineStartDetail")}{app.offlineRetry === "failed" && <> <b>{tr("offlineStillNoConnection")}</b></>}</p>
            <button type="button" disabled={app.offlineRetry === "checking"} onClick={() => void app.retryAccess()}>{tr(app.offlineRetry === "checking" ? "checking" : "retry")}</button>
          </div>
        )}
        {app.restoredNotice && (
          <div className="offlineStart restoredNotice" role="status">
            <p><b>{tr("restoredNoticeTitle")}</b> {tr("restoredNoticeDetail")}</p>
            <button type="button" onClick={app.dismissRestoredNotice}>{tr("restoredNoticeOk")}</button>
          </div>
        )}
        <Topbar app={app} targetSearch={targetSearch} targetPlan={targetPlan || planActive} workspaceMenu={!shellNavigation.personalV1} />
        {mobileDesignV1Preview && app.projectSyncNotices.map((notice) => (
          <div key={notice.projectId} className="navigationUnavailableNotice" role="alert"
            data-testid="project-sync-warning">
            <p><strong>{projectSyncNoticeLabel(notice, app.projectSyncNotices, language)}</strong>: {language === "cs"
              ? (notice.kind === "delete"
                ? "Projekt byl odstraněn v tomto zařízení, ale server zatím nepotvrdil smazání. Změna může čekat na synchronizaci; zkontrolujte připojení."
                : "Stav projektu byl změněn v tomto zařízení, ale server zatím nepotvrdil uložení. Změna může čekat na synchronizaci; zkontrolujte připojení.")
              : (notice.kind === "delete"
                ? "The project was deleted on this device, but the server has not confirmed the deletion. The change may be pending sync; check your connection."
                : "The project status changed on this device, but the server has not confirmed the save. The change may be pending sync; check your connection.")}</p>
            <button type="button"
              aria-label={language === "cs"
                ? `Skrýt upozornění projektu ${projectSyncNoticeLabel(notice, app.projectSyncNotices, language)}`
                : `Dismiss notice for project ${projectSyncNoticeLabel(notice, app.projectSyncNotices, language)}`}
              onClick={() => app.dismissProjectSyncNotice(notice.projectId)}>
              {language === "cs" ? "Skrýt upozornění" : "Dismiss notice"}
            </button>
          </div>
        ))}
        {app.navigationUnavailable && !scopeList && (
          <div className="navigationUnavailableNotice" role="status" data-testid="navigation-unavailable">
            <p>{language === "cs"
              ? "Odkaz nelze otevřít. Položka není v aktuálních datech dostupná."
              : "This link cannot be opened. The item is not available in the current data."}</p>
            <button type="button" onClick={app.dismissNavigationUnavailable}>
              {language === "cs" ? "Skrýt upozornění" : "Dismiss notice"}
            </button>
          </div>
        )}
        {!targetPlan && mobileDesignV1Preview && app.mobilePlanPreviewActive && view === "Today" && (
          <p className="mobileV1PreviewNotice" role="status" data-plan-source="legacy-today">
            {language === "cs"
              ? "Náhled Mého plánu: zobrazuje dosavadní seznam Dnes v tomto prostoru. Nový Můj plán tu zatím není dostupný."
              : "My Plan preview: shows the existing Today list in this workspace. The new My Plan is not available here yet."}
          </p>
        )}
        <div className="content">
          {legacyReadOnly && (
            <p className="navigationUnavailableNotice legacyReadOnlyNotice" role="status" data-testid="legacy-read-only-notice">
              {legacyMyPlanAvailable ? detailCopy[language].legacyReadOnlyNotice
                : language === "cs"
                  ? "Tady vidíte dřívější data jen pro čtení. Můj plán zde zatím není dostupný."
                  : "This view shows earlier data, read-only. My Plan is not available here yet."}
              {legacyMyPlanAvailable && <>{" "}
                <button type="button" className="textAction" onClick={() => {
                  app.closeDetail();
                  app.setView("Today", { previewMyPlan: true });
                }}>{language === "cs" ? "Otevřít Můj plán" : "Open My Plan"}</button>
              </>}
            </p>
          )}
          {legacyReadOnly && <LegacyDeviceRescueNotice language={language} />}
          {app.legacyWritesDisabled && app.legacyWriteAttempt && (
            <div className="navigationUnavailableNotice legacyReadOnlyNotice" role="alert" data-testid="legacy-write-blocked">
              <p>{detailCopy[language].legacyWriteBlocked}</p>
              <button type="button" onClick={app.dismissLegacyWriteAttempt}>{detailCopy[language].dismiss}</button>
            </div>
          )}
          <div className="pageIntro">
            {!shellNavigation.personalV1 && !homeAppearance && !targetOverview && (
              <p className="eyebrow">
                {workspaceName.toUpperCase()} · {activeWorkspaceId === "all" ? "AGGREGATE" : String(activeWorkspace?.properties.kind || "PERSONAL").toUpperCase()}
              </p>
            )}
            <div className="pageTitleRow">
              <h1 tabIndex={mobileDesignV1Preview ? -1 : undefined}>{mobileDesignV1Preview && app.mobilePlanPreviewActive && view === "Today"
                ? (language === "cs" ? "Můj plán" : "My Plan") : tr(archiveReadView(view))}</h1>
              {targetPlan && <div className="targetPlanDateHost" ref={setPlanDateHost} />}
              {!targetPlan && (view === "Today" || homeAppearance) && <time>{new Intl.DateTimeFormat(language === "cs" ? "cs-CZ" : "en-GB", { weekday: "short", day: "numeric", month: "short" }).format(new Date())}</time>}
              {view === "Today" && !targetPlan && <TodayHeaderMeta app={app} />}
            </div>
            {targetPlan && <div className="v2PlanAccentHost" ref={setPlanAccentHost} />}
          </div>
          {scopeSwitcher && <TargetScopeSwitcher language={language} variant={targetPlan ? "plan" : "lists"} />}
          {scopeList==="note"&&targetPrivateNoteAreas&&<div className="targetNoteCreateAction">
            <button type="button" className="targetScopeCreateAction" data-testid="target-private-area-open"
              onClick={()=>openAreaChooser(false,"note")}>{targetPrivateNoteCreate
                ?(language==="cs"?"Nová soukromá poznámka":"New private note")
                :(language==="cs"?"Oblasti pro novou poznámku":"Areas for a new note")}</button>
          </div>}
          {legacySearchSurfaces.heldBack && !targetOverview && <HeldBack app={app} />}
          {taskCaptureReady&&<TargetPrivateTaskCreatedNotice language={language}
            onCreated={closeAreaChooser}
            undoEnabled={Boolean(targetEdits?.taskDelete&&detailGates.task)} />}
          <CalendarView app={app} eventsOnly={shellNavigation.personalV1}
            eventTasks={shellNavigation.personalV1 && Boolean(targetPlanning?.calendarTasks)} dayTasks={shellNavigation.personalV1 && targetHomeSummary} openTasks={detailGates.task} />
          {!targetOverview && <HomeView app={app} />}
          {targetInboxActive && <>
            {/* #501: preserve the LIVE Gmail reader on current Inbox after
                removing LegacyInbox and every Archive navigation route.
                This does not expose old legacy task rows or write APIs. */}
            <div className="inboxTabs" role="group" aria-label={tr("inboxSource")}
              data-testid="target-inbox-mail-tabs">
              {(["tasks", "mail"] as const).map(tab=>(
                <button key={tab} type="button" data-inbox-tab={tab}
                  aria-pressed={app.inboxTab===tab}
                  onClick={()=>{if(app.inboxTab!==tab){app.closeDetail();app.setInboxTab(tab);}}}>
                  {tr(tab==="tasks"?"inboxTabTasks":"inboxTabMail")}
                </button>
              ))}
            </div>
            {app.inboxTab==="mail"
              ? <GmailReader key={`${app.calendarScope}:${app.offlineView}:${authState}:Inbox`}
                  app={app} readOnly />
              : <TargetInbox language={language} taskDetail={detailGates.task}
                  suggestionsEnabled={targetInboxC3b} />}
          </>}
          {targetOverview && <TargetOverview kind={view==="Home"?"home":"upcoming"}
            language={language} taskDetail={detailGates.task} attentionEnabled={targetHomeAttention}
            statusWrite={Boolean(targetMyPlan?.statusWrite)} whenWrite={Boolean(targetMyPlan?.whenWrite)} planningRead={Boolean(targetPlanning?.deferLoad)}
            calendarFeed={{fresh:app.calendarFresh,sourceCount:app.calendarSources.length,events:app.calendarEvents}} />}
          {view === "Today" && !targetPlan && <TodayTop app={app} />}
          {view==="Search" && targetSearch
            ? <TargetMainTitleSearch query={app.query} language={language} details={detailGates} detailViews={targetViews} />
            : <SearchResults app={app} />}
          <ContextView app={app} humanWikiSourceStatusEnabled={humanWikiSourceStatusEnabled} />
          <AgentsView app={app} />
          <SettingsView app={app} />
          {targetPlan && targetMyPlan
            ? <TargetMyPlan gates={targetMyPlan} calendarTasks={Boolean(targetPlanning?.calendarTasks)} planningRead={Boolean(targetPlanning?.deferLoad)} calendarFeed={{fresh:app.calendarFresh,sourceCount:app.calendarSources.length,events:app.calendarEvents}} language={language} scopeDriven={scopesOn} taskDetail={detailGates.task} titleAccentHost={planAccentHost} dateHost={planDateHost} />
            : scopeList
              ? <TargetScopeLists key={scopeList==="note"?scopeList+":"+noteListRevision:scopeList} kind={scopeList} language={language}
                detail={scopeList === "project" ? detailGates.project : detailGates.note}
                createProject={Boolean(targetCreates?.projects&&scopeList==="project")} projectComplete={Boolean(targetPlanning?.projectComplete)} />
              : !targetOverview && !targetInboxActive && legacySearchSurfaces.entityList
                ? <EntityList app={app} />
                : null}
          {view === "Today" && !targetPlan && <TodayFooter app={app} />}
        </div>
      </section>
      <MobileNav app={app} navigation={shellNavigation} targetPlan={Boolean(targetMyPlan?.enabled)}
        onTargetCapture={targetCapture?()=>openAreaChooser():undefined} targetIncludesTasks={taskCaptureReady} />
      <DesktopCaptureFab app={app} onTargetCapture={targetCapture?()=>openAreaChooser():undefined}
        targetCaptureOpen={areaChooserOpen} targetIncludesTasks={taskCaptureReady} />
      <CaptureDialog app={app} />
      {targetPrivateNoteAreas&&areaChooserOpen&&(scopeList==="note"||targetCapture)&&
        (taskCaptureReady
          ?<TargetPrivateQuickCapture language={language} initialKind={captureKind}
            onClose={closeAreaChooser} onNoteCreated={createdPrivateNote}/>
          :<TargetPrivateNoteAreaChooser language={language} createEnabled={targetPrivateNoteCreate}
            onClose={closeAreaChooser} onCreated={createdPrivateNote}/>)}
      {!(scopesOn && targetView) && <DetailPanel app={app} />}
      {detailPanel && <PlanningReadContext.Provider value={Boolean(targetPlanning?.deferLoad)}><TargetDetailPanel route={detailRoute} language={language} gates={detailGates} edits={targetEdits} noteEdit={targetNoteEdit && detailGates.note} projectEdit={targetProjectEdit && detailGates.project} createTask={Boolean(targetCreates?.projectTasks && detailGates.project && detailGates.task)} onPrivateCapture={targetCapture?()=>openAreaChooser(true):undefined} quickActions={{statusWrite:Boolean(targetMyPlan?.statusWrite),whenWrite:Boolean(targetMyPlan?.whenWrite)}} /></PlanningReadContext.Provider>}
      {(scopesOn||targetMyPlan?.enabled||targetAssistant||app.legacyWritesDisabled)
        ? <TargetAssistantPanel app={app} enabled={targetAssistant} /> : <AssistantPanel app={app} />}
      <DeferPopover app={app} />
      <ConfirmDialog app={app} />
      <OfflineRecoveryDialog app={app} />
      {app.signingOutElsewhere && <div className="tabNotice" role="status">{app.tr("signingOutElsewhere")}</div>}
      {undo && (
        <div className="undo">
          {tr("itemChanged")} <button onClick={restore}>{tr("undo")}</button>
        </div>
      )}
    </main>
    </LegacyWritesContext.Provider>
  );
}
