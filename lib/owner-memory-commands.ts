/** #582: memory commands in the owner's messages. Fixed rules, no model: a command is recognised only at the
 * start of the owner's own message, and the stored text is what the owner wrote. */
import {
  confirmProposal, foldText, forgetStatement, listMemory, listProposals, MAX_STATEMENT_LENGTH, rejectProposal, rememberStatement,
  type ConfirmResult, type MemoryStatement,
} from "./owner-memory";

export type MemoryReply = { message: string; code: string };
export const changesMemory = (code: string): boolean => code === "added" || code === "forgotten";
/** `ask` = the message is a transcript of speech: say what would be done instead of doing it. */
export type MemoryCommandOptions = { ask?: boolean };

const START = /^(?:(?:ahoj|cau|hej|hele|ok|dobre|jo|tak|ano|jasne|ne)[\s,.!]+)?(?:lumi[\s,:.!]+)?(?:prosim(?:\s+te)?[\s,]+)?/;
/** The other verbs need "že": "ulož si přílohu" or "nezapomeň koupit mléko" is not about the memory. */
const REMEMBER = /^(?:(?:za)?pamatuj(?:\s+si)?(?![\p{L}\p{N}])|(?:nezapomen(?:\s+si)?|(?:uloz|zapis|poznamenej|poznac)\s+si)(?:\s+do\s+pameti)?(?:[\s,]+prosim)?(?=[\s,]+ze[\s,]))/u;
const FORGET = /^zapomen(?:\s+si)?(?![\p{L}\p{N}])/u;
const LIST = /^(?:(?:(?:ukaz|vypis)\s+(?:mi[\s,]+)?)?co\s+(?:vsechno\s+)?si(?:\s+(?:o\s+mne|vsechno))?\s+pamatujes(?:\s+o\s+mne)?|(?:ukaz|vypis)\s+(?:mi\s+)?pamet|co\s+(?:vsechno\s+)?mas\s+v\s+pameti)(?:[\s,]+lumi)?(?:\s+pred\s+(\d{1,9}))?\s*[?.!]*$/;
/** "13", "13, prosím", "návrh číslo 13 díky" */
const NUMBER = /^(?:(?:na|si|to|ten|prosim|navrh|cislo)[\s,:]+)*(?:c\.\s*|#)?[(„"“]?(\d{1,9})[)“"”]?(?:[\s,.]+(?:prosim|diky|dik|dekuj[iu]|lumi))*[\s.!]*$/;
/** Numbers in words or several numbers: surely a number was meant, but not certain which. */
const ONLY_NUMBERS = /^(?:(?:na|si|to|ten|prosim|navrhy?|cisl[oa]|a|i|diky|dik|dekuj[iu]|lumi|\d+|nul[au]|jedn[aiou]|jedno|dva|dve|tri|ctyri|pet|sest|sedm|osm|devet|deset|sto|\p{L}+nact|\p{L}*dvacet|\p{L}*(?:tri|ctyri)cet|\p{L}*desat)(?![\p{L}\p{N}])[\s,.!:#]*)+$/u;
const DIGITS = "Napiš to prosím číslicemi a po jednom, například „Zapamatuj 13“ nebo „Zapomeň 13“.";
/** "Zapamatuj si to": the text would have to come from the model or from what it read. */
const POINTS_ELSEWHERE = /^(?:(?:to|tohle|toto|tohleto|tuhle|tuto|vsechno|vse|prosim|vetu|zpravu|informaci|mail|email|posledni|predchozi|i|a)(?![\p{L}\p{N}])[\s,.!:]*)*$/u;

const SECRET_WORD = /(?<![\p{L}\p{N}])(?:hes(?:el|l\p{L}{1,3})|pin(?:u|em|y)?|cvv|cvc|password|passcode|token|rodn\p{L}{1,3}\s+cisl\p{L}{1,2})(?![\p{L}\p{N}])/u;
const RELATIVE = new RegExp("(?<![\\p{L}\\p{N}])(?:" + [
  "manzel(?:k?a|k?y|k?u|ce|kou|em|ovi|e)?", "partner(?:k?a|k?y|k?u|ce|kou|em|ovi)?", "pritelkyn(?:e|i|i)", "snoubene(?:c|k)\\p{L}{0,3}",
  "syn(?:a|ovi|em|ove|u|y|ek|ka|kovi|kem)?", "dce(?:ra|ru|ry|rou|ri|rka|rku|rky|rce|rkou|r)", "det(?:i|mi|em|ech)", "dite(?:te|ti|tem)?",
  "mam(?:a|u|ou|k\\p{L}{1,3}|inka|inku|inky|ince|inkou)", "mat(?:ka|ku|ky|ce|kou)", "tat(?:k\\p{L}{1,3}|a|u|y|ovi|ou|inek|inka|inkovi|inkem)", "ot(?:ec|ce|ci|cem|covi)",
  "rodic(?:e|u|um|i|ich)", "brat(?:r|ra|rovi|rem|ri|ry|ru)", "sest(?:ra|ru|ry|re|rou|er)", "babic(?:ka|ku|ky|ce|kou)", "ded(?:a|u|y|ovi|ou|ecek|ecka|eckovi|eckem)",
  "vnu(?:k|ka|kovi|kem|cka|cku|cky|cce|ckou|ci|ku)", "tchan\\p{L}{0,3}", "tchyn\\p{L}{0,2}", "svagr\\p{L}{0,5}", "stryc\\p{L}{0,3}", "tet(?:a|u|y|e|ou)",
  "zen(?:a|u|y|e|ou)", "muj\\s+muz", "pritel(?:e|i|em)?", "kamarad\\p{L}{0,5}", "rodin(?:a|y|e|u|ou)", "sourozen\\p{L}{1,4}", "pribuzn\\p{L}{1,3}", "prarodic\\p{L}{0,3}", "synov(?:ec|c\\p{L}{1,3})", "neter\\p{L}{0,3}", "detick\\p{L}{1,3}", "bratric\\p{L}{1,4}", "sestric\\p{L}{1,3}", "bratran(?:ec|ce|ci|cem|covi)", "sestrenic(?:e|i)",
].join("|") + ")(?![\\p{L}\\p{N}])", "u");

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let value = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { value *= 2; if (value > 9) value -= 9; }
    sum += value;
  }
  return sum % 10 === 0;
}
/** Recognisable shapes only; the owner's page says that secrets do not belong here. */
export function looksSecret(text: string): boolean {
  const folded = foldText(text);
  if (SECRET_WORD.test(folded) || /(?<!\d)\d{6}\s?\/\s?\d{3,4}(?!\d)/.test(folded)) return true;
  // "kód od alarmu je 4521"
  if (/(?<!\p{L})kod(?:u|em|y)?(?!\p{L})/u.test(folded) && /\d{3,}/.test(folded)) return true;
  // A birth number without the slash: divisible by 11, with a possible month and day.
  if (Array.from(folded.match(/(?<!\d)\d{10}(?!\d)/g) ?? []).some((digits: string) => Number(digits) % 11 === 0 &&
    [1, 21, 51, 71].some(first => Number(digits.slice(2, 4)) >= first && Number(digits.slice(2, 4)) < first + 12) &&
    Number(digits.slice(4, 6)) >= 1 && Number(digits.slice(4, 6)) <= 31)) return true;
  if (Array.from(folded.match(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g) ?? []).some((match: string) => luhn(match.replace(/\D/g, "")))) return true;
  return (text.match(/[A-Za-z0-9+/=_-]{20,}/g) ?? []).some(word => /\d/.test(word) && /[A-Za-z]/.test(word));
}
export const mentionsRelative = (text: string): boolean => RELATIVE.test(foldText(text)) ||
  /(?<!\p{L})mámy(?!\p{L})/iu.test(text); // without the accent it is "máme" in dialect, not "mother"

const HOW = "Napiš celou větu, například: Zapamatuj si, že ráno piju čaj.";
const line = ({ number, text }: MemoryStatement) => `${number}. ${text}`;
const MAX_LIST_BYTES = 3000;

/** Newest first, as many as fit one text message. */
function listing(statements: readonly MemoryStatement[], heading: string, more?: string): string {
  const lines: string[] = [];
  let bytes = 0;
  const newest = [...statements].sort((a, b) => b.number - a.number);
  for (const statement of newest) {
    bytes += Buffer.byteLength(line(statement)) + 1;
    if (bytes > MAX_LIST_BYTES) break;
    lines.push(line(statement));
  }
  const rest = newest.length - lines.length;
  return [heading, ...lines, ...(rest ? [more ?? `Starších je ještě ${rest}. Vypíšu je po zprávě „Co si pamatuješ před ${newest[lines.length - 1].number}“.`] : [])].join("\n");
}

const words = (text: string): string[] => foldText(text).match(/[\p{L}\p{N}]{3,}/gu) ?? [];
/** Every longer word must match by its beginning, which covers most Czech endings. */
function matching(statements: readonly MemoryStatement[], query: string): MemoryStatement[] {
  const wanted = words(query).map(word => word.slice(0, Math.max(3, word.length - 2)));
  if (!wanted.length) return [];
  return statements.filter(({ text }) => { const own = words(text); return wanted.every(stem => own.some(word => word.startsWith(stem))); });
}

const ASK = "Napiš „ano“, platí to 10 minut.";
const asked = (what: string): MemoryReply => ({ code: "confirm", message: `${what} ${ASK}` });

/** What must not be stored, whoever suggests it. */
export function refusal(text: string): MemoryReply | null {
  if (/\p{Cc}|\p{Cf}|\p{Cs}/u.test(text) || !/\p{L}/u.test(text)) return { code: "invalid", message: "Tohle uložit neumím. " + HOW };
  if (text.length > MAX_STATEMENT_LENGTH)
    return { code: "too_long", message: `To je moc dlouhé, vejde se jen ${MAX_STATEMENT_LENGTH} znaků. Zkus to rozdělit na kratší věty.` };
  if (looksSecret(text))
    return { code: "secret", message: "Tohle vypadá jako heslo nebo jiný tajný údaj, neukládám to. Patří do správce hesel." };
  if (mentionsRelative(text))
    return { code: "other_person", message: "Neukládám to. Zatím si pamatuji jen věci o tobě a domácnosti, ne o blízkých." };
  return null;
}

function stored(result: ConfirmResult, number?: number): MemoryReply {
  if (result.outcome === "not_found") return { code: "not_found", message: `Návrh číslo ${number} nemám. ` + HOW };
  if (result.outcome === "full")
    return { code: "full", message: "Paměť je plná, neuložila jsem to. Napiš „Co si pamatuješ?“ a něco smaž." };
  const { statement } = result;
  return result.outcome === "known" ? { code: "known", message: `Tohle už si pamatuji (${statement.number}): „${statement.text}“` }
    : { code: "added", message: `Pamatuji si (${statement.number}): „${statement.text}“\nSmažeš to zprávou „Zapomeň ${statement.number}“.` };
}

function remember(rest: string, { ask }: MemoryCommandOptions): MemoryReply {
  const text = rest.replace(/\s+/g, " ").trim();
  const chosen = NUMBER.exec(foldText(text));
  if (chosen) {
    const number = Number(chosen[1]), proposal = ask && listProposals().find(item => item.number === number);
    return proposal ? asked(`Mám si zapamatovat (${number}): „${proposal.text}“?`) : stored(confirmProposal(number), number);
  }
  if (text && !POINTS_ELSEWHERE.test(foldText(text)) && ONLY_NUMBERS.test(foldText(text))) return { code: "incomplete", message: DIGITS };
  if (POINTS_ELSEWHERE.test(foldText(text)))
    return { code: "incomplete", message: "Ukládám jen to, co mi sám napíšeš. " + HOW };
  return refusal(text) ?? (ask ? asked(`Mám si zapamatovat: „${text}“?`) : stored(rememberStatement(text)));
}

function forget(rest: string, { ask }: MemoryCommandOptions): MemoryReply {
  const chosen = NUMBER.exec(foldText(rest));
  if (chosen) {
    const number = Number(chosen[1]);
    const target = ask && [...listMemory(), ...listProposals()].find(item => item.number === number);
    if (target) return asked(`Mám zapomenout (${number}): „${target.text}“?`);
    const statement = forgetStatement(number);
    if (statement) return { code: "forgotten", message: `Zapomněla jsem (${number}): „${statement.text}“` };
    return rejectProposal(number) ? { code: "rejected", message: `Dobře, návrh ${number} si neuložím a znovu ho nenabídnu.` }
      : { code: "not_found", message: `Číslo ${number} v paměti není.` };
  }
  if (/\d|\p{L}{3,}/u.test(rest) && !POINTS_ELSEWHERE.test(foldText(rest)) && ONLY_NUMBERS.test(foldText(rest))) return { code: "incomplete", message: DIGITS };
  const statements = listMemory();
  if (!statements.length) return { code: "empty", message: "V paměti nic nemám." };
  const found = matching(statements, rest.replace(/^(?:že|ze|na)\s+/iu, ""));
  return { code: "choose", message: found.length ? listing(found, "Napiš „Zapomeň“ a číslo:", "Další vypíšu, když větu upřesníš.")
    : "Nic jsem nesmazala. Napiš „Zapomeň“ a číslo, čísla najdeš po zprávě „Co si pamatuješ?“." };
}

/** The model cannot store anything, yet it sometimes answers "Zapamatováno." Folded sentences. A participle counts
 * only as the whole sentence: "V kalendáři nemáš nic zapsáno." is an answer. */
const DONE = /^[\s*_]*(?:(?:dobre|ok|jasne|ano|super|rozumim|hotovo)[\s,.!]+)*(?:(?:mam|je)\s+to\s+)?(?:zapamatovano\s*[:,]|(?:zapamatova|uloze|zapsa|poznamena|zaznamena)no(?:\s+do\s+pameti)?[^\p{L}\p{N}]*$)/u;
const CLAIMS = new RegExp("(?<!\\p{L})(?:" + [
  "(?:zapamatoval|ulozil|zapsal|poznamenal|zaznamenal)a?\\s+jsem\\s+(?:si|to|tohle|t(?:uto|u|ento|en)|informac\\p{L}*|udaj|do\\s+pameti)",
  "jsem\\s+(?:si\\s+)?(?:(?:to|tohle|t(?:uto|u|ento|en)|informac\\p{L}*|udaj)\\s+)*(?:zapamatoval|ulozil|zapsal|poznamenal|zaznamenal)a?",
  "(?:zapamatuj[iu]|ukladam|ulozim|zapisu|poznamenam|zaznamenam)\\s+(?:si|(?:to\\s+)?do\\s+pameti)",
  "si\\s+(?:(?:to|tohle|t(?:uto|u|ento|en)|informac\\p{L}*|udaj)\\s+)*(?:zapamatuj[iu]|ukladam|ulozim|zapisu|poznamenam|zaznamenam)",
  "budu\\s+(?:(?:si|to|tohle)\\s+)*pamatovat",
].join("|") + ")(?!\\p{L})", "u");
function claims(part: string): boolean {
  const folded = foldText(part);
  if (folded.includes("zapamatuj si") || /(?<!\p{L})(?:jestli|zda)(?!\p{L})/u.test(folded)) return false;
  // Quoted words and list items (a task called "Zapíšu si kurz") are not the model speaking about itself.
  return DONE.test(folded) || (!/^\s*(?:[-*•]|\d+[.)])\s/u.test(part) && CLAIMS.test(folded.replace(/[„“"][^„“”"]*[“”"]/gu, "")));
}
/** Replaces such a sentence with the truth; the rest of the answer stays. Not for an answer about a
 * finished action or from a connector, which may quote somebody. */
export function withoutStoredClaim(answer: string): string {
  // Not inside "5. 1." or a quotation: a draft for somebody else stays whole.
  let at = 0;
  const parts = answer.replace(/[„“"][^„“”"]*[“”"]/gu, quoted => "x".repeat(quoted.length - 1) + (/[.!?…]./u.exec(quoted.slice(-2))?.[0][0] ?? "x"))
    .split(/(?<=[.!?…])(?<!\d\.(?=\s+[\p{Ll}\d]))(?=\s)|(?=\n)/u).map(part => answer.slice(at, at += part.length));
  const kept = parts.filter(part => !claims(part));
  return kept.length === parts.length ? answer :
    [kept.join("").trim(), "Do paměti jsem nic neuložila. Začni zprávu slovy „Zapamatuj si, že“ a uložím to."].filter(Boolean).join("\n\n");
}

/** null when the message is not a memory command. */
export function handleMemoryCommand(message: string, options: MemoryCommandOptions = {}): MemoryReply | null {
  const text = message.normalize("NFC").trim();
  const folded = foldText(text);
  const start = START.exec(folded)![0].length;
  const command = folded.slice(start);
  const list = LIST.exec(command);
  if (list) {
    const all = listMemory();
    const statements = list[1] ? all.filter(({ number }) => number < Number(list[1])) : all;
    return { code: "listed", message: statements.length ? listing(statements, "Pamatuji si:")
      : all.length ? "Nic staršího v paměti není." : "Zatím si nic nepamatuji. " + HOW };
  }
  const verb = REMEMBER.exec(command) ?? FORGET.exec(command);
  if (!verb) return null;
  // "Nezapomeň, že zítra letím, v kolik to je?" asks; it is not a statement.
  if (!/^(?:za)?pam|^zapom/.test(verb[0]) && /\?\s*$/.test(text)) return null;
  const rest = text.slice(start + verb[0].length).replace(/^[\s,:.!–-]+/u, "");
  return FORGET.test(command) ? forget(rest, options)
    : remember(rest.replace(/^pros[ií]m(?:[\s,:]+|$)/iu, "").replace(/^(?:že|ze)(?:[\s,:]+|$)/iu, ""), options);
}
