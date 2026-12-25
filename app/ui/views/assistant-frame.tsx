"use client";
import {useEffect, useRef, useState, type ReactNode} from "react";
import {handleOverlayKeys} from "../focus";
import {SheetDragHandle} from "../sheet-drag-handle";
import type {LumiApp} from "../use-lumi-app";

export function AssistantFrame({app, children, testId}: {
  app: LumiApp;
  children: ReactNode;
  testId?: string;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const close = () => {
    app.setAssistantOpen(false);
    document.querySelector<HTMLButtonElement>(".topbar .aiButton")?.focus({preventScroll: true});
  };
  // On a phone the panel is a modal bottom sheet. On a wider screen it is a side panel beside a
  // page that stays usable, so it keeps the region role and has no Tab trap.
  const [sheet, setSheet] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(max-width: 700px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 700px)");
    const update = () => setSheet(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    const panel = closeButton.current?.closest<HTMLElement>(".assistantPanel");
    if (!panel || panel.contains(document.activeElement)) return;
    // The phone sheet starts on its close button; the side panel starts in the chat input,
    // or on the close button while the input is not usable yet, so Esc works at once.
    const input = sheet ? null :
      panel.querySelector<HTMLElement>("textarea:not([disabled]), input:not([disabled]):not([type=hidden])");
    (input ?? closeButton.current)?.focus({preventScroll: true});
  }, [sheet]);
  return <div className="assistantPanel" data-testid={testId} role={sheet ? "dialog" : "region"}
    aria-modal={sheet ? true : undefined} aria-label={app.tr("assistant")}
    onKeyDown={event => {
      if (event.defaultPrevented || (event.target instanceof Element &&
          event.target.closest("[role=dialog]") !== (sheet ? event.currentTarget : null))) return;
      if (sheet) handleOverlayKeys(event, close);
      else if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    }}>
    <SheetDragHandle className="assistantSheetHandle" testId="assistant-sheet-handle" close={close} />
    <div className="assistantHead">
      <b>{app.tr("assistant")}</b>
      <button ref={closeButton} type="button" className="sheetCloseButton" aria-label={app.tr("close")}
        onClick={close}><span aria-hidden="true">×</span></button>
    </div>
    {children}
  </div>;
}
