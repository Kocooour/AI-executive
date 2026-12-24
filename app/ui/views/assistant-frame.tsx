"use client";
import {useEffect, useRef, type ReactNode} from "react";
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
  useEffect(() => {
    if (!closeButton.current?.closest(".assistantPanel")?.contains(document.activeElement)) {
      closeButton.current?.focus({preventScroll: true});
    }
  }, []);
  return <div className="assistantPanel" data-testid={testId} role="dialog" aria-label={app.tr("assistant")}
    onKeyDown={event => {
      if (event.defaultPrevented || (event.target instanceof Element &&
          event.target.closest("[role=dialog]") !== event.currentTarget)) return;
      handleOverlayKeys(event, close);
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
