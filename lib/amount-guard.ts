/** Recognises an amount of money that the local model made up instead of using a tool. */
type Message = { role: string; content: string | null };

const CURRENCY = "(?:Kč|Kc|CZK|EUR|€|korun(?:a|y|u|ách|ami)?|eur(?:a|o)?)(?!\\p{L})";
const NUMBER = "\\d[\\d\\s.,]{0,20}";
// "1 500,- Kč", "1,7 tis. Kč", "5 700–12 500 Kč", "2 000 českých korun", "CZK 1 500", "500,-".
const AMOUNT = new RegExp(`(${NUMBER}(?:[-–]\\s?${NUMBER})?-?\\s?(?:tis(?:\\.|íc\\p{L}{0,3})?|mil(?:\\.|ion\\p{L}{0,3}))?)\\s?\\(?(?:českých\\s)?${CURRENCY}|` +
  `(?<!\\p{L})(?:Kč|CZK|EUR|€)\\s?(${NUMBER})|(\\d[\\d\\s.]{0,20}),[-–](?!\\d)`, "giu");
const STATES_AMOUNT = new RegExp(`\\d\\s?(?:%|,-|tis|${CURRENCY})`, "iu");
// "Nemohu přesunout 1 000 Kč" repeats the request, it states nothing.
const REFUSAL = /^\s*(?:Nemohu|Nemůžu|Neumím)\s+(?!(?:\p{L}+\s+){0,3}(?:zjistit|ověřit|najít|určit|říct|říci)(?!\p{L}))[^.!?,]{0,300}/iu;

/** Whole numbers in a text without its dates: "1 130,50" and "1.130" both as 1130, "2 tisíce" as 2000. */
function wholeNumbers(text: string): number[] {
  const plain = text
    .replace(/\d{4}-\d{2}-\d{2}|(?<!\d)\d{1,2}\.\s?\d{1,2}\.(?:\s?20\d{2}(?!\d))?/gu, " ; ")
    .replace(/(?<=\d)[\s.](?=\d{3}(?!\d))/gu, "");
  return [...plain.matchAll(/(\d+(?:,\d+)?)(?:\s?(tis(?!\p{L})|tisíc|k(?!\p{L}))|\s?(mil(?:\.|ion)))?/giu)]
    .map(([, number, thousands, millions]) =>
      Math.trunc(Number(number.replace(",", ".")) * (thousands ? 1000 : millions ? 1_000_000 : 1) + 1e-6));
}

/** What an answer may work out from the known amounts it lists: totals of neighbours or of all different ones, and
 * differences. "Nájem 12 500 Kč a elektřina 2 000 Kč, celkem 14 500 Kč." */
function computedAmounts(all: readonly number[]): Set<number> {
  const listed = all.slice(0, 50);
  const computed = new Set([[...new Set(listed)].reduce((sum, amount) => sum + amount, 0)]);
  listed.forEach((first, i) => {
    let sum = first;
    for (const next of listed.slice(i + 1)) {
      sum += next;
      computed.add(sum).add(Math.abs(first - next));
    }
  });
  computed.delete(0);
  return computed;
}

/** Whether an answer given without data from a tool states an amount of money that is nowhere in `sources`.
 * In a longer conversation the model tends to imitate its earlier answer and make the amount up. */
export function inventsAmount(answer: string, sources: readonly Message[], derived: readonly number[] = []): boolean {
  const text = answer.replace(/[*_`]/gu, "").replace(/^\s*\d{1,2}[.)]\s+(?!\d{1,2}\.)/gmu, "").replace(REFUSAL, "");
  const amounts = [...text.matchAll(AMOUNT)].flatMap(([, before, after, dashed]) => wholeNumbers(before ?? after ?? dashed));
  if (!amounts.length) return false;
  const known = new Set([...derived, ...sources.flatMap(({ content }) => wholeNumbers(content ?? ""))]);
  const computed = computedAmounts(amounts.filter((amount) => known.has(amount)));
  return amounts.some((amount) => !known.has(amount) && !computed.has(amount));
}

/** Sums and differences of the last amounts in the conversation: "A kolik je to dohromady?" */
export function derivedAmounts(messages: readonly Message[]): number[] {
  const said = messages.filter(({ role }) => role === "user" || role === "assistant")
    .flatMap(({ content }) => wholeNumbers(content ?? "")).slice(-20);
  return [said.reduce((sum, amount) => sum + amount, 0), ...said.flatMap((a) => said.flatMap((b) => [a + b, Math.abs(a - b)]))]
    .filter((amount) => amount > 0);
}

export const statesAmount = (question: string): boolean => STATES_AMOUNT.test(question);

// Both without diacritics.
const PERIOD = new RegExp("\\d\\.\\s?\\d|(?<!\\d)20\\d{2}(?!\\d)|(?<!\\p{L})(?:(?:" +
  "(?:led|brez|dub|kvet|cerv|srp|rij)(?:en|na|nu|nem)|unor(?:a|u|em)?|cerven(?:ec|ce|ci|cem)|zari|listopad(?:u|em)?|prosin(?:ec|ce|ci|cem)|" +
  "rok(?:u|em)?|roce|den|dny|dni|stred[auy]|leto|lete|zim[aeu]|rano|vecer)(?!\\p{L})|" +
  "dnes|vcera(?!\\p{L})|vcerejs|predevc|predtim|minul|posledn|predchoz|predlon|v?loni|lonsk|letos|tyd(?:en|n)|vikend|mesic|ctvrtlet|kvartal|vanoc|velikon|prazdnin|" +
  "pondel|uter[yek]|ctvrt[ek]|pat(?:ek|k)|sobot|nedel)", "iu");
const COMPARES = /(?<!\p{L})(?:dohromady|soucet|souctu|rozdil\p{L}*|vice?|min|mene|opravdu|rikal\p{L}*|psal\p{L}*)(?!\p{L})/iu;
// "za benzín", "za druhé auto", but not "za všechno", "za tu ledničku" or "za ten druhý?".
const ITEM = new RegExp("(?<!\\p{L})za\\s+(?!" +
  "(?:ten|tu|ty|to|toto|tohle|tenhle|tuhle|nej|ni|ne|vse|kolik|co|jakou\\s+cenu|kus)(?!\\p{L})|vsechn\\p{L}*\\s+(?:dva|dve|tri|ctyri|polozky|nakupy)|" +
  "(?:vsechn\\p{L}*|kazd\\p{L}*|obe|oba|prvni|druh(?:y|ou|e)|treti)\\s*(?:[?.!,]|$))\\p{L}", "iu");
// Unlike the words above, these mean an earlier answer only when the question names no period or item.
const REFERS_BACK = /(?<!\p{L})(?:celkem|prvni|druh[yae]|treti|obe|oba|drazsi|levnejsi|to\s+byl[oay]?|to\s+je|(?:je|bylo)\s+to)(?!\p{L})/iu;

/** "A včera?" and "A za jídlo?" ask for a new amount, so one from an earlier answer is no source for it.
 * "A dohromady?" and "Kolik stál ten druhý?" do ask about earlier answers. */
export function asksNewAmount(question: string): boolean {
  const plain = question.normalize("NFD").replace(/\p{M}/gu, "");
  return !COMPARES.test(plain) && (PERIOD.test(plain) || ITEM.test(plain) || (/^\s*a\s/iu.test(plain) && !REFERS_BACK.test(plain)));
}
