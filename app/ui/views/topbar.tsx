"use client";
import {useEffect,useRef,useState} from "react";
import type { LumiApp } from "../use-lumi-app";
import { WorkspaceTile, workspaceTone } from "../workspace-appearance";
import {TARGET_MAIN_SEARCH_SUBMIT_EVENT} from "../../../lib/target-main-title-search-ui";

export function Topbar({ app, targetSearch = false }: { app: LumiApp; targetSearch?: boolean }) {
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
    workspaceMenuOpen,
    workspaceName,
    workspaces,
  } = app;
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
        <header ref={header} className="topbar" data-scrolled={scrolled?"true":undefined}>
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
          <label className="searchField">
            <span aria-hidden="true">⌕</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => setView("Search")}
              onKeyDown={(event) => {
                if(targetSearch && event.key==="Enter"){
                  event.preventDefault();
                  window.dispatchEvent(new Event(TARGET_MAIN_SEARCH_SUBMIT_EVENT));
                }
              }}
              placeholder={tr("search")}
              aria-label={tr("search")}
            />
            <kbd>⌘ K</kbd>
          </label>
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
