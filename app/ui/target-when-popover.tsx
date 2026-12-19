"use client";
/** The When popover (#529): a full calendar month with previous/next month controls, Someday, Remove When and the
 * explicit ✦ suggestion. Controlled and reusable; it never writes by itself: the owner performs the
 * authorized write for the chosen value. Keyboard: arrows move, Enter/Space choose, Esc closes and
 * returns focus to the trigger. Day state is conveyed by shape AND text, not by colour alone. */
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {createPortal} from "react-dom";
import type {DeferSuggestion} from "../../lib/target-defer-suggestion";
import {addDays} from "../../lib/target-defer-suggestion";
import {initialWhenFocus,moveWhenFocus,whenGridDays,validWhenDay,whenMonthStart,whenMonthPage,whenPageFocus} from "../../lib/target-when-grid";
import {longDay,monthLabel,shortDay,whenCopy,whenWeekdays,type WhenPopoverLanguage} from "../../lib/target-when-popover-copy";
import "./target-when-popover.css";

export type WhenChoice=
  |{kind:"day";whenOn:string;fromLumi?:boolean}
  |{kind:"someday"}
  |{kind:"none"};
export type WhenSuggestionState="off"|"loading"|"ready"|"none";

export function TargetWhenPopover({open,anchor,onClose,language,title,today,whenOn,someday,dueOn,
  suggestion,suggestionState="off",busy=false,onChoose,deadlineStays=false,somedayEnabled=true}:{
  open:boolean;anchor:HTMLElement|null;onClose:()=>void;language:WhenPopoverLanguage;
  title:string;today:string;whenOn:string|null;someday:boolean;dueOn:string|null;
  suggestion?:DeferSuggestion|null;suggestionState?:WhenSuggestionState;busy?:boolean;
  onChoose:(choice:WhenChoice)=>void;
  /** Home attention for a deadline: say that the deadline is unchanged and offer "just hide". */
  deadlineStays?:boolean;
  /** Someday needs the v28 schema and its read; hidden when that gate is off. */
  somedayEnabled?:boolean;
  /** Secondary action (Home attention): temporarily hide the alert instead of moving When. */
}){
  const copy=whenCopy(language);
  const tomorrow=useMemo(()=>addDays(today,1),[today]);
  const [page,setPage]=useState(()=>initialWhenFocus(today,whenOn).page);
  const [focusDay,setFocusDay]=useState(()=>initialWhenFocus(today,whenOn).day);
  const [overdue,setOverdue]=useState<{day:string;fromLumi:boolean}|null>(null);
  const [place,setPlace]=useState<React.CSSProperties|undefined>(undefined);
  const root=useRef<HTMLDivElement|null>(null);
  const cancelRef=useRef<HTMLButtonElement|null>(null);
  const sheetDrag=useRef<{id:number;x:number;y:number;horizontal:boolean}|null>(null);
  const days=useMemo(()=>whenGridDays(today,page),[today,page]);
  const month=whenMonthStart(today,page);
  const dayRefs=useRef(new Map<string,HTMLButtonElement>());
  const wantFocus=useRef<string|null>(focusDay);
  const valid=validWhenDay(today);

  const close=useCallback(()=>{
    onClose();
    // The trigger keeps focus ownership: return it after the popover unmounts.
    queueMicrotask(()=>anchor?.focus());
  },[onClose,anchor]);

  // Reset on every open and focus the grid.
  useEffect(()=>{
    if(!open)return;
    const initial=initialWhenFocus(today,whenOn);
    sheetDrag.current=null;setPage(initial.page);setOverdue(null);wantFocus.current=initial.day;
    setFocusDay(initial.day);
  },[open,today,whenOn]);
  useEffect(()=>{
    // The confirmation may unmount while day/page stay unchanged. Observe its
    // dismissal as well, so the pending grid focus is restored after commit.
    if(!open||overdue||wantFocus.current!==focusDay||focusDay.slice(0,7)!==month.slice(0,7))return;
    const el=dayRefs.current.get(focusDay);
    if(el&&!el.disabled){wantFocus.current=null;el.focus({preventScroll:true});}
  },[open,focusDay,page,days,month,busy,overdue]);
  useEffect(()=>{if(overdue)cancelRef.current?.focus();},[overdue]);

  // Desktop: anchor under the trigger. Phone: bottom sheet via CSS.
  useLayoutEffect(()=>{
    if(!open||!anchor)return;
    const place=()=>{
      if(typeof window==="undefined"||window.matchMedia("(max-width:700px)").matches){setPlace(undefined);return;}
      const r=anchor.getBoundingClientRect(),w=Math.min(360,window.innerWidth-16);
      const left=Math.max(8,Math.min(r.left,window.innerWidth-w-8));
      // Fit the whole popover: start under the trigger, then slide up so its natural height is inside
      // the viewport; only a viewport that is truly smaller than the popover makes it scroll.
      const natural=root.current?.scrollHeight??0,vh=window.innerHeight;
      const top=Math.max(8,Math.min(r.bottom+6,vh-8-natural));
      setPlace({position:"fixed",left,width:w,top,maxHeight:vh-16});
    };
    place();
    const ro=typeof ResizeObserver!=="undefined"&&root.current?new ResizeObserver(place):null;
    if(ro&&root.current)ro.observe(root.current);
    window.addEventListener("resize",place);window.addEventListener("scroll",place,true);
    return()=>{ro?.disconnect();window.removeEventListener("resize",place);window.removeEventListener("scroll",place,true);};
  },[open,anchor]);

  // Escape closes from anywhere (focus may have left the dialog, e.g. after a disabled button).
  useEffect(()=>{
    if(!open)return;
    const esc=(e:KeyboardEvent)=>{if(e.key==="Escape"){e.preventDefault();close();}};
    document.addEventListener("keydown",esc);
    return()=>document.removeEventListener("keydown",esc);
  },[open,close]);
  useEffect(()=>{
    if(!open)return;
    const outside=(e:PointerEvent)=>{
      const t=e.target as Node|null;
      if(t&&!root.current?.contains(t)&&!anchor?.contains(t))close();
    };
    document.addEventListener("pointerdown",outside,true);
    return()=>document.removeEventListener("pointerdown",outside,true);
  },[open,anchor,close]);

  if(!open||!valid||typeof document==="undefined")return null;

  const choose=(day:string,fromLumi=false)=>{
    if(busy||day<today)return;
    if(dueOn!==null&&day>dueOn){setOverdue({day,fromLumi});return;}
    onChoose({kind:"day",whenOn:day,fromLumi});
  };
  const onKeyDown=(e:React.KeyboardEvent)=>{
    if(e.key==="Tab"){
      const items=[...root.current!.querySelectorAll<HTMLElement>("button:not([disabled]),[tabindex='0']")]
        .filter(el=>el.offsetParent!==null||el===document.activeElement);
      if(items.length===0)return;
      const first=items[0],last=items[items.length-1];
      if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
      else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
    }
  };
  const onGridKey=(e:React.KeyboardEvent,day:string)=>{
    const move=moveWhenFocus(today,page,day,e.key);
    if(!move)return;
    e.preventDefault();
    wantFocus.current=move.day;setFocusDay(move.day);setPage(move.page);
  };
  const changeMonth=(nextPage:number)=>{
    const day=whenPageFocus(today,nextPage,focusDay);
    // Previous becomes disabled on page zero; hand focus to its valid grid day.
    wantFocus.current=nextPage===0?day:null;
    setFocusDay(day);setPage(nextPage);
  };
  const lumi=suggestionState==="ready"&&suggestion?suggestion:null;
  const lumiDay=lumi?.day??null;
  const weekdays=whenWeekdays(language);
  const rows:string[][]=[];
  for(let i=0;i<days.length;i+=7)rows.push(days.slice(i,i+7));
  const mark=(day:string):{glyph:string;text:string}[]=>{
    const m:{glyph:string;text:string}[]=[];
    if(day===today)m.push({glyph:"●",text:copy.markToday});
    if(day===tomorrow)m.push({glyph:"▶",text:copy.markTomorrow});
    if(whenOn===day)m.push({glyph:"■",text:copy.markCurrent});
    if(dueOn===day)m.push({glyph:"⚑",text:copy.markDue});
    if(dueOn!==null&&day>dueOn)m.push({glyph:"",text:copy.markAfterDue});
    if(lumiDay===day)m.push({glyph:"✦",text:copy.markLumi});
    return m;
  };
  const node=<div ref={root} className="targetWhen" role="dialog" aria-modal="false" aria-label={copy.dialog(title)}
    data-testid="target-when-popover" data-lumi-overlay="when" style={place} onKeyDown={onKeyDown}>
    <div className="targetWhenHandle" aria-hidden="true" data-testid="target-when-handle"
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
      onLostPointerCapture={()=>{sheetDrag.current=null;}}/>
    <div className="targetWhenHead">
      <button type="button" className="targetWhenNav" disabled={page===0||busy} aria-label={copy.back} data-testid="target-when-prev" onClick={()=>changeMonth(Math.max(0,page-1))}>‹</button>
      <strong className="targetWhenMonth" aria-live="polite" data-month={month.slice(0,7)}>{monthLabel(month,language)}</strong>
      <button type="button" className="targetWhenNav" disabled={busy} aria-label={copy.next} data-testid="target-when-next" onClick={()=>changeMonth(page+1)}>›</button>
    </div>
    <div role="grid" aria-label={copy.gridLabel} className="targetWhenGrid" data-testid="target-when-grid">
      <div role="row" className="targetWhenWeekdays">{weekdays.map(w=><span role="columnheader" key={w}>{w}</span>)}</div>
      {rows.map((row,i)=><div role="row" key={row[0]} className="targetWhenRow">
        {row.map(day=>{
          const marks=mark(day),past=day<today,otherMonth=day.slice(0,7)!==month.slice(0,7),after=dueOn!==null&&day>dueOn;
          const label=longDay(day,language)+(marks.length?" – "+marks.map(m=>m.text).join(", "):"");
          return <div role="gridcell" key={day}><button type="button" ref={el=>{if(el)dayRefs.current.set(day,el);else dayRefs.current.delete(day);}}
            className="targetWhenDay" data-day={day} data-past={past?"true":undefined} data-other-month={otherMonth?"true":undefined} data-after-due={after?"true":undefined}
            data-selected={whenOn===day?"true":undefined} data-lumi={lumiDay===day?"true":undefined}
            tabIndex={day===focusDay&&!otherMonth&&!past?0:-1} disabled={busy||past||otherMonth} aria-label={label}
            aria-current={day===today?"date":undefined} aria-pressed={whenOn===day}
            onFocus={()=>setFocusDay(day)} onKeyDown={e=>onGridKey(e,day)} onClick={()=>choose(day)}>
            <span className="targetWhenNum">{Number(day.slice(8))}</span>
            <span className="targetWhenGlyphs" aria-hidden="true">{marks.map(m=>m.glyph).join("")}</span>
          </button></div>;
        })}
      </div>)}
    </div>
    <ul className="targetWhenLegend" aria-hidden="true">
      <li>● {copy.markToday}</li><li>▶ {copy.markTomorrow}</li><li>■ {copy.markCurrent}</li>
      {dueOn!==null&&<li>⚑ {copy.markDue} {shortDay(dueOn,language)}</li>}
      {dueOn!==null&&<li><span className="targetWhenAfterDueKey"/> {copy.markAfterDue}</li>}
      {lumiDay&&<li>✦ {copy.markLumi}</li>}
    </ul>
    {overdue&&<div className="targetWhenOverdue" role="alert" data-testid="target-when-overdue">
      <p>{copy.overdueTitle(dueOn?shortDay(dueOn,language):"")} · {shortDay(overdue.day,language)}</p>
      <div className="targetWhenRowActions">
        <button type="button" disabled={busy} data-testid="target-when-overdue-confirm"
          onClick={()=>{const o=overdue;setOverdue(null);onChoose({kind:"day",whenOn:o.day,fromLumi:o.fromLumi});}}>{copy.overdueConfirm}</button>
        <button type="button" ref={cancelRef} onClick={()=>{const d=overdue.day;setOverdue(null);const page=whenMonthPage(today,d);const day=whenPageFocus(today,page,d);wantFocus.current=day;setFocusDay(day);setPage(page);}}>{copy.overdueCancel}</button>
      </div>
    </div>}
    {suggestionState!=="off"&&<div className="targetWhenLumi" data-testid="target-when-lumi">
      <strong>{copy.lumi}</strong>
      {suggestionState==="loading"&&<p role="status">{copy.lumiLoading}</p>}
      {suggestionState==="none"&&<p role="status">{copy.lumiNone}</p>}
      {lumi&&<><p data-testid="target-when-lumi-reason">{copy.lumiReason(lumi)}</p>
        <button type="button" disabled={busy} data-testid="target-when-lumi-apply"
          onClick={()=>choose(lumi.day,true)}>{copy.lumiApply}: {shortDay(lumi.day,language)}</button></>}
    </div>}
    {deadlineStays&&dueOn!==null&&<p className="targetWhenDeadline" data-testid="target-when-deadline-stays">{copy.deadlineStays(shortDay(dueOn,language))}</p>}
    <div className="targetWhenFooter">
      {somedayEnabled&&<button type="button" disabled={busy} data-testid="target-when-someday" aria-pressed={someday}
        onClick={()=>onChoose({kind:"someday"})}>{someday?copy.somedayNow:copy.someday}</button>}
      {(whenOn!==null||someday)&&<button type="button" disabled={busy} data-testid="target-when-remove"
        onClick={()=>onChoose({kind:"none"})}>{copy.remove}</button>}
      <button type="button" className="targetWhenClose" onClick={close}>{copy.close}</button>
    </div>
  </div>;
  return createPortal(node,document.body);
}
