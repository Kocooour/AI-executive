import assert from "node:assert/strict";
import {test} from "node:test";
const {whenCopy,sentence,shortDay}=await import("../lib/target-when-popover-copy.ts");

test("sentence ends a clause with exactly one terminal mark",()=>{
  assert.equal(sentence("pá 4. 12."),"pá 4. 12.");
  assert.equal(sentence("Fri, Dec 4"),"Fri, Dec 4.");
  assert.equal(sentence("Co dál?"),"Co dál?");
});
test("deadline note has no double period in cs and en",()=>{
  for(const l of ["cs","en"]){
    const text=whenCopy(l).deadlineStays(shortDay("2026-12-04",l));
    assert.doesNotMatch(text,/\.\./,text);
    assert.match(text,/\.$/);
  }
  assert.equal(whenCopy("cs").deadlineStays("pá 4. 12."),"Termín zůstává pá 4. 12. Odložení mění jen Kdy.");
});
test("project completion message joins sentences properly",()=>{
  assert.equal(whenCopy("cs").projectCompletedMessage("X",1),"Projekt dokončen: X. Dokončen i 1 úkol.");
  assert.equal(whenCopy("cs").projectCompletedMessage("X",3),"Projekt dokončen: X. Dokončeny i 3 úkoly.");
  assert.equal(whenCopy("cs").projectCompletedMessage("X.",0),"Projekt dokončen: X.");
  assert.equal(whenCopy("en").projectCompletedMessage("X",2),"Project completed: X. 2 tasks completed too.");
});
