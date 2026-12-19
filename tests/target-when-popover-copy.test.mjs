import assert from "node:assert/strict";
import {test} from "node:test";
const {whenCopy,sentence,shortDay,monthLabel}=await import("../lib/target-when-popover-copy.ts");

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
test("saved When copy has one sentence ending with short dates in both languages",()=>{
  for(const language of ["cs","en"]){
    const copy=whenCopy(language);
    const date=shortDay("2026-12-11",language);
    for(const text of [copy.saved(date),copy.savedLumi(date),copy.deadlineStays(date)]){
      assert.doesNotMatch(text,/\.\./,text);
      assert.match(text,/\.$/,text);
    }
  }
  assert.equal(whenCopy("cs").saved("pá 11. 12."),"Naplánováno na pá 11. 12.");
  assert.equal(whenCopy("en").saved("Fri 11 Dec"),"Scheduled for Fri 11 Dec.");
});
test("project completion message joins sentences properly",()=>{
  assert.equal(whenCopy("cs").projectCompletedMessage("X",1),"Projekt dokončen: X. Dokončen i 1 úkol.");
  assert.equal(whenCopy("cs").projectCompletedMessage("X",3),"Projekt dokončen: X. Dokončeny i 3 úkoly.");
  assert.equal(whenCopy("cs").projectCompletedMessage("X.",0),"Projekt dokončen: X.");
  assert.equal(whenCopy("en").projectCompletedMessage("X",2),"Project completed: X. 2 tasks completed too.");
});

test("month title uses the nominative month and localized accessible navigation names",()=>{
  assert.equal(monthLabel("2026-12-01","cs"),"Prosinec 2026");
  assert.equal(monthLabel("2027-01-01","en"),"January 2027");
  assert.equal(whenCopy("cs").back,"Předchozí měsíc");
  assert.equal(whenCopy("cs").next,"Další měsíc");
  assert.equal(whenCopy("en").back,"Previous month");
  assert.equal(whenCopy("en").next,"Next month");
});
