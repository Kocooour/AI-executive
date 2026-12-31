"use client";
import {useEffect,useRef,useState,type ReactNode} from "react";
import type { LumiApp } from "../use-lumi-app";
import { WorkspaceTile, workspaceTone } from "../workspace-appearance";
import { ViewIcon } from "./project-icon";
import {TARGET_MAIN_SEARCH_SUBMIT_EVENT} from "../../../lib/target-main-title-search-ui";

export function Topbar({ app, targetSearch = false, workspaceMenu = true, scope }: {
  app: LumiApp; targetSearch?: boolean;
  /** The reading-scope switcher; it sits at the start of the bar on every width. */
  scope?: ReactNode;
  /** #574: false in personal-v1, where Vše / Osobní / Sdílené (`scope`) is the only switcher. */
  workspaceMenu?: boolean;
}) {
  const {
    activeWorkspaceId,
    activeWorkspaceTone,
    query,
    selectWorkspace,
    setAssistantOpen,
    setQuery,
    setView,
    setWorkspaceMenuOpen,
    tr,
    view,
    workspaceMenuOpen,
    workspaceName,
    workspaces,
  } = app;
  const searchInput = useRef<HTMLInputElement>(null);
  const focusSearchInput = useRef(false);
  const [mobile, setMobile] = useState(false);
  // On a phone search is an icon beside Lumi Chat; the field takes its place only while people search.
  const inlineSearch = view === "Search";
  useEffect(() => {
    const media = window.matchMedia("(max-width: 700px)");
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (view === "Search" && focusSearchInput.current) {
      focusSearchInput.current = false;
      searchInput.current?.focus();
    }
  }, [view]);
  const openSearch = () => {
    if (view !== "Search") setView("Search");
  };
  const openSearchFromIcon = () => {
    focusSearchInput.current = true;
    if (view === "Search") searchInput.current?.focus();
    else setView("Search");
  };
  const submitSearch = () => window.dispatchEvent(new Event(TARGET_MAIN_SEARCH_SUBMIT_EVENT));
  const header=useRef<HTMLElement|null>(null);
  const [scrolled,setScrolled]=useState(false);
  useEffect(()=>{
    const update=()=>{
      const el=header.current;
      if(!el)return;
      let offset=window.scrollY;
      for(let parent=el.parentElement;parent;parent=parent.parentElement)offset=Math.max(offset,parent.scrollTop);
      setScrolled(offset>1);
    };
    update();
    window.addEventListener("scroll",update,true);
    window.addEventListener("resize",update);
    return()=>{window.removeEventListener("scroll",update,true);window.removeEventListener("resize",update);};
  },[]);
  return (
    <>
        <header ref={header} className="topbar" data-inline-search={inlineSearch} data-workspace-menu={workspaceMenu ? undefined : "false"} data-scope-slot={scope ? "true" : undefined} data-scrolled={scrolled?"true":undefined}>
          {workspaceMenu && <button
            className="mobileWorkspaceButton"
            onClick={() => setWorkspaceMenuOpen((open) => !open)}
            aria-label={tr("switchWorkspace")}
            aria-expanded={workspaceMenuOpen}
          >
            <WorkspaceTile tone={activeWorkspaceTone} label={workspaceName} />
            <b className="mobileWorkspaceName">{workspaceName}</b><span className="workspaceChevron" aria-hidden="true">⌄</span>
          </button>}
          {workspaceMenu && workspaceMenuOpen && (
            <div className="mobileWorkspaceMenu workspaceMenu">
              {workspaces.map((workspace) => (
                <button
                  key={workspace.id}
                  className={activeWorkspaceId === workspace.workspaceId ? "active" : ""}
                  data-workspace-id={workspace.workspaceId}
                  onClick={() => selectWorkspace(workspace.workspaceId)}
                >
                  <WorkspaceTile tone={workspaceTone(workspace.workspaceId, workspace)} label={workspace.title} />
                  <span className="workspaceOptionName">{workspace.title}</span>
                </button>
              ))}
              <button className={activeWorkspaceId === "all" ? "active" : ""} data-workspace-id="all" onClick={() => selectWorkspace("all")}><WorkspaceTile tone="all" label={tr("allWork")} /><span className="workspaceOptionName">{tr("allWork")}</span></button>
            </div>
          )}
          {scope}
          {(!mobile || inlineSearch) && <label className="searchField">
            <span aria-hidden="true">⌕</span>
            <input
              ref={searchInput}
              value={query}
              onChange={event => {
                setQuery(event.target.value);
                openSearch();
              }}
              onFocus={openSearch}
              onKeyDown={(event) => {
                if(event.key!=="Enter")return;
                event.preventDefault();
                openSearch();
                if (targetSearch) submitSearch();
              }}
              placeholder={tr("search")}
              aria-label={tr("search")}
            />
            <kbd>⌘ K</kbd>
          </label>}
          {mobile && !inlineSearch && <button type="button" className="mobileSearchButton"
            aria-label={tr("Search")} onClick={openSearchFromIcon}><ViewIcon name="Search" /></button>}
          <button
            className="aiButton"
            onClick={() => setAssistantOpen(true)}
            aria-label={tr("askAi")}
            title={`${tr("askAi")} · ⌘⇧L`}
          >
            <span className="aiButtonIcon v2LumiSpark" aria-hidden="true">✦</span>
            <span className="aiButtonLabel">{tr("askAi")}</span>
          </button>
        </header>
    </>
  );
}
