"use client";
import {useRef} from "react";

export function SheetDragHandle({className, testId, close}: {
  className: string;
  testId: string;
  close: () => void;
}) {
  const sheetDrag = useRef<{id: number; x: number; y: number; horizontal: boolean} | null>(null);
  return <div className={className} aria-hidden="true" data-testid={testId}
      onPointerDown={e=>{
        if(!e.isPrimary||e.pointerType==="mouse"||!window.matchMedia("(max-width:700px)").matches)return;
        sheetDrag.current={id:e.pointerId,x:e.clientX,y:e.clientY,horizontal:false};
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e=>{
        const drag=sheetDrag.current;
        if(!drag||drag.id!==e.pointerId)return;
        const dx=Math.abs(e.clientX-drag.x),dy=Math.abs(e.clientY-drag.y);
        if(dx>20&&dx>dy)drag.horizontal=true;
      }}
      onPointerUp={e=>{
        const drag=sheetDrag.current;
        if(!drag||drag.id!==e.pointerId)return;
        sheetDrag.current=null;
        const dx=Math.abs(e.clientX-drag.x),dy=e.clientY-drag.y;
        if(!drag.horizontal&&dy>=80&&dy>1.5*dx)close();
      }}
      onPointerCancel={()=>{sheetDrag.current=null;}}
      onLostPointerCapture={()=>{sheetDrag.current=null;}}/>;
}
