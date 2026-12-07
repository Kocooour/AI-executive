import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import path from "node:path";
import {test} from "node:test";
const {whenCopy}=await import("../lib/target-when-popover-copy.ts");

const read=file=>readFileSync(path.join(import.meta.dirname,"..",file),"utf8");
const hook=read("app/ui/target-project-complete.tsx");

test("#533 Undo guard and retry state are per project / completion, never one global slot",()=>{
  assert.doesNotMatch(hook,/undoing=useRef\(false\)/);
  assert.match(hook,/const undoing=useRef\(new Set<string>\(\)\)/);
  assert.match(hook,/if\(undoing\.current\.has\(key\)\)return;/);
  assert.match(hook,/const \[undoHeld,setUndoHeld\]=useState<Record<string,UndoHeld>>/);
  // the circle of a project with an unconfirmed Undo re-sends exactly that Undo
  assert.match(hook,/if\(undoHeldRef\.current\[projectId\]\)\{await retryUndo\(projectId\);return;\}/);
});

test("#533 a toast is cleared or replaced only by the operation that owns it",()=>{
  assert.match(hook,/const clearToast=\(owner:string\)=>setToast\(t=>t&&t\.owner===owner\?null:t\)/);
  assert.match(hook,/mode==="replace"\|\|!t\|\|t\.owner===owner/);
  // every late result of an Undo goes through owner-scoped helpers, never a bare setToast(null)
  const undo=hook.slice(hook.indexOf("async function undo("),hook.indexOf("async function retryUndo("));
  assert.doesNotMatch(undo,/setToast\(/);
  assert.match(undo,/"ownedOrEmpty"/);
});

test("#533 P3: signed-out after an uncertain Undo keeps the uncertain state and the cached command",()=>{
  const undo=hook.slice(hook.indexOf("async function undo("),hook.indexOf("async function retryUndo("));
  assert.match(undo,/const sentBefore=back!==undefined;/);
  assert.match(undo,/result\.kind==="uncertain"\|\|\(result\.reason==="signed-out"&&sentBefore\)\)\s*\n[^\n]*\n\s*hold\(copy\.projectUndoUncertain\)/);
});

test("#533 P3: persistent retry toast has a close control; the circle names a held retry",()=>{
  assert.match(read("app/ui/target-row-actions.tsx"),/toast\.dismissLabel&&<button type="button" data-testid="target-undo-toast-close" onClick=\{onDismiss\}>/);
  assert.match(hook,/dismissLabel:copy\.close/);
  assert.match(hook,/aria-label=\{retryKind\?copy\.retryProjectAction\(retryKind,title\)/);
  const cs=whenCopy("cs"),en=whenCopy("en");
  assert.equal(cs.retryProjectAction("complete","X"),"Zopakovat dokončení projektu: X");
  assert.equal(cs.retryProjectAction("reopen","X"),"Zopakovat znovuotevření projektu: X");
  assert.equal(cs.retryProjectAction("undo","X"),"Zopakovat vrácení dokončení projektu: X");
  assert.equal(en.retryProjectAction("complete","X"),"Retry completing project: X");
});
