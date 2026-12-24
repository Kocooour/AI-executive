"use client";
import {useEffect,useRef,useState} from "react";
import type { LumiApp } from "../use-lumi-app";
import { WorkspaceTile, workspaceTone } from "../workspace-appearance";
import {TARGET_MAIN_SEARCH_SUBMIT_EVENT} from "../../../lib/target-main-title-search-ui";

export function Topbar({ app, targetSearch = false, targetPlan = false }: { app: LumiApp; targetSearch?: boolean; targetPlan?: boolean }) {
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
  const searchPageInput = useRef<HTMLInputElement>(null);
  const focusSearchPage = useRef(false);
  const [mobile, setMobile] = useState(false);
  const inlineSearch = targetPlan || view === "Home";
  useEffect(() => {
    const media = window.matchMedia("(max-width: 700px)");
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (view === "Search" && focusSearchPage.current) {
      focusSearchPage.current = false;
      searchPageInput.current?.focus();
    }
  }, [view]);
  const openSearch = () => {
    if (mobile) {
      if (view === "Search") {
        searchPageInput.current?.focus();
        return;
      }
      focusSearchPage.current = true;
    }
    setView("Search");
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
        <header ref={header} className="topbar" data-inline-search={inlineSearch} data-scrolled={scrolled?"true":undefined}>
          <button
            className="mobileWorkspaceButton"
            onClick={() => setWorkspaceMenuOpen((open) => !open)}
            aria-label={tr("switchWorkspace")}
            aria-expanded={workspaceMenuOpen}
          >
            <WorkspaceTile tone={activeWorkspaceTone} label={workspaceName} />
            <b className="mobileWorkspaceName">{workspaceName}</b><span className="workspaceChevron" aria-hidden="true">⌄</span>
          </button>
          {workspaceMenuOpen && (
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
          {(!mobile || inlineSearch) && <label className="searchField">
            <span aria-hidden="true">⌕</span>
            <input
              value={query}
              onChange={event => {
                setQuery(event.target.value);
                if (mobile) openSearch();
              }}
              onFocus={mobile ? undefined : openSearch}
              onKeyDown={(event) => {
                if(event.key!=="Enter")return;
                event.preventDefault();
                if (mobile) openSearch();
                else if (targetSearch) submitSearch();
              }}
              placeholder={tr("search")}
              aria-label={tr("search")}
            />
            <kbd>⌘ K</kbd>
          </label>}
          {mobile && !inlineSearch && <button type="button" className="mobileSearchButton"
            aria-label={tr("Search")} onClick={openSearch}><span aria-hidden="true">⌕</span></button>}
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
        {mobile && view === "Search" && <form className="mobileSearchForm" role="search"
          onSubmit={event => {event.preventDefault(); if (targetSearch) submitSearch();}}>
          <label className="searchField"><span aria-hidden="true">⌕</span>
            <input ref={searchPageInput} value={query} onChange={event => setQuery(event.target.value)}
              placeholder={tr("search")} aria-label={tr("search")} />
          </label>
          {targetSearch && <button type="submit">{tr("Search")}</button>}
        </form>}
    </>
  );
}
