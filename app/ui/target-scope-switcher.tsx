"use client";
/** R3-FE-3: the single global reading-scope switcher Vše / Osobní / Sdílené.
 * Loaded lazily by the app root only when the server page enabled target
 * scopes. It reads/writes only the address (see target-scope-state.ts); it
 * makes no request and never decides access.
 *
 * It sits in the top bar. Below 1000px it is one compact button naming the current
 * scope; the same radio group opens under it, so there is always exactly one switcher. */
import {useEffect,useId,useRef,useState,type KeyboardEvent} from "react";
import {useSetTargetScope,useTargetScope} from "./target-scope-state";
import {scopesCopy,type ScopesLanguage} from "../../lib/target-scopes-copy";
import {urlScopes,type UrlScope} from "../../lib/view-url";
import "./target-scopes.css";

export default function TargetScopeSwitcher({language="cs",variant="lists"}:{
  language?:ScopesLanguage;
  /** "plan": the hints describe MY work (Můj plán is never "everything I can read"). */
  variant?:"lists"|"plan";
}){
  const copy=scopesCopy[language];
  const scope=useTargetScope();
  const setScope=useSetTargetScope();
  const baseId=useId();
  const buttons=useRef<Array<HTMLButtonElement|null>>([]);
  const hints=variant==="plan"?copy.planHints:copy.listHints;
  const labels:Record<UrlScope,{label:string;hint:string}>={
    all:{label:copy.all,hint:hints.all},
    personal:{label:copy.personal,hint:hints.personal},
    shared:{label:copy.shared,hint:hints.shared},
  };
  // Loaded with ssr:false, so the first paint already has the right form.
  const [compact,setCompact]=useState(()=>typeof window!=="undefined"&&window.matchMedia("(max-width: 1000px)").matches);
  const [open,setOpen]=useState(false);
  const root=useRef<HTMLDivElement|null>(null);
  const trigger=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>{
    const media=window.matchMedia("(max-width: 1000px)");
    const update=()=>{setCompact(media.matches);setOpen(false);};
    update();
    media.addEventListener("change",update);
    return()=>media.removeEventListener("change",update);
  },[]);
  useEffect(()=>{
    if(!open)return;
    buttons.current[urlScopes.indexOf(scope)]?.focus();
    const outside=(event:Event)=>{
      if(event.target instanceof Node&&!root.current?.contains(event.target))setOpen(false);
    };
    document.addEventListener("pointerdown",outside);
    document.addEventListener("focusin",outside);
    return()=>{
      document.removeEventListener("pointerdown",outside);
      document.removeEventListener("focusin",outside);
    };
    // Focus moves only when the menu opens; arrow keys move it afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[open]);
  const closeMenu=()=>{
    if(!compact)return;
    setOpen(false);
    trigger.current?.focus();
  };
  function onKeyDown(event:KeyboardEvent<HTMLButtonElement>,index:number){
    if(compact&&(event.key==="Escape"||event.key==="Enter"||event.key===" ")){
      event.preventDefault();
      event.stopPropagation();
      if(event.key!=="Escape")setScope(urlScopes[index]);
      closeMenu();
      return;
    }
    const last=urlScopes.length-1;
    let next:number|null=null;
    if(event.key==="ArrowRight"||event.key==="ArrowDown")next=index===last?0:index+1;
    else if(event.key==="ArrowLeft"||event.key==="ArrowUp")next=index===0?last:index-1;
    else if(event.key==="Home")next=0;
    else if(event.key==="End")next=last;
    if(next===null)return;
    event.preventDefault();
    setScope(urlScopes[next]);
    buttons.current[next]?.focus();
  }
  return <div className="targetScopeSwitcher" ref={root} data-testid="target-scope-switcher"
    data-scope={scope} data-variant={variant} data-compact={compact?"true":undefined}>
    {compact&&<button type="button" className="targetScopeTrigger" ref={trigger}
      data-testid="target-scope-trigger" aria-expanded={open} aria-controls={baseId}
      aria-label={copy.groupLabel+": "+labels[scope].label} onClick={()=>setOpen(value=>!value)}>
      <span className="targetScopeDot" aria-hidden="true"/>
      <span>{labels[scope].label}</span>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6"/></svg>
    </button>}
    <div className="targetScopeOptions" id={baseId} role="radiogroup" aria-label={copy.groupLabel}
      hidden={compact&&!open}>
      {urlScopes.map((value,index)=>{
        const checked=value===scope;
        const hintId=`${baseId}-${value}`;
        return <button key={value} type="button" role="radio"
          ref={element=>{buttons.current[index]=element;}}
          aria-checked={checked} aria-describedby={hintId}
          tabIndex={checked?0:-1} data-scope-option={value}
          className="targetScopeOption"
          onClick={()=>{setScope(value);closeMenu();}}
          onKeyDown={event=>onKeyDown(event,index)}>
          <span className="targetScopeDot" aria-hidden="true"/>
          <span>{labels[value].label}</span>
          <span id={hintId} className="srOnly">{labels[value].hint}</span>
        </button>;
      })}
    </div>
  </div>;
}
