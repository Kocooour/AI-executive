/** Recognises an amount of money that the local model made up instead of using a tool, and writes spending without a minus. */
type Message = { role: string; content: string | null };

const CURRENCY = "(?:Kč|Kc|CZK|EUR|€|korun(?:a|y|u|ách|ami)?|eur(?:a|o)?)(?!\\p{L})";
const NUMBER = "\\d[\\d\\s.,]{0,20}";
// "1 500,- Kč", "1,7 tis. Kč", "5 700–12 500 Kč", "2 000 českých korun", "CZK 1 500", "500,-".
const AMOUNT = new RegExp(`(${NUMBER}(?:[-–]\\s?${NUMBER})?-?\\s?(?:tis(?:\\.|íc\\p{L}{0,3})?|mil(?:\\.|ion\\p{L}{0,3}))?)\\s?\\(?(?:českých\\s)?${CURRENCY}|` +
  `(?<!\\p{L})(?:Kč|CZK|EUR|€)\\s?(${NUMBER})|(\\d[\\d\\s.]{0,20}),[-–](?!\\d)`, "giu");
const STATES_AMOUNT = new RegExp(`\\d\\s?(?:%|,-|tis|${CURRENCY})`, "iu");
// "Nemohu přesunout 1 000 Kč" repeats the request, it states nothing.
export const REFUSAL = /^\s*(?:Nemohu|Nemůžu|Neumím)\s+(?!(?:\p{L}+\s+){0,3}(?:zjistit|ověřit|najít|určit|říct|říci)(?!\p{L}))[^.!?,]{0,300}/iu;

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
// "za benzín", but not "za tu ledničku" or "za všechno?".
const ITEM = /(?<!\p{L})za\s+(?!(?:ten|tu|ty|to|tohle|nej|ni|kolik)(?!\p{L})|(?:vsechno|vsechny|vse|obe|oba|druhy|druhou)\s*[?.!]*\s*$)\p{L}/iu;
const POINTS_BACK = /(?<!\p{L})(?:t[aeouy]|ten|toho|tomu|tom|tech|tohle|tenhle|tahle|nej|ni|celkem|prvni|druh[yae]|druhou|treti|obe|oba)(?!\p{L})/iu;

/** Whether an amount from an earlier answer is no source for the answer to this question. Only a closed set of forms
 * refers back: "A dohromady?", "Kolik stál ten druhý?". Anything else, such as "A včera?" or "Kolik jsem utratil za
 * jídlo?", needs a new amount: a needless refusal is better than an old amount given as a new one. */
export function asksNewAmount(question: string): boolean {
  const plain = question.normalize("NFD").replace(/\p{M}/gu, "");
  return !COMPARES.test(plain) && (PERIOD.test(plain) || ITEM.test(plain) || !POINTS_BACK.test(plain));
}

const NEGATIVE = `[-−–](?=${NUMBER}\\s?${CURRENCY})`;
const SPENT = "(?<!\\p{L})(?:(?:utratil|zaplatil|vydal)(?:[aiy]|s)?|utraceno|zaplaceno)(?!\\p{L})";
// Where the minus may mean a comparison, a balance or a refund.
const COMPARED = /(?<!\p{L})(?:(?:méně|míň|více?|než)(?!\p{L})|(?:o?proti|srovn|porovn|meziměs|meziroč|rozdíl|změn|odchyl|kles|pokles|úspor|ušetř|plán)\p{L}*)/iu;
const OTHER = "(?:(?:zbýv|zbyl|zůst|stav(?!e?b)|rozpoč|vrat|vrác|vrát|storn|slev|dobrop|refund|cashback|přepla|přečerp|zbyt|příj|bilanc|sald|dluh|úč[te]|kont)\\p{L}*|(?:a|i|ale|o|je|jsou|byl[oay]?|má|máš|máte|mám)(?!\\p{L}))";
// Between the verb and its amount only a period, "celkem" and "za stavební materiál".
const PERIOD_WORDS = "(?:v|ve|za|od|do)\\s(?:(?:tento|tomto|tenhle|minulý|minulém|celý|celém)\\s)?(?:\\p{L}{3,12}|\\d{4})(?:\\s(?:a\\s\\p{L}{3,12}|\\d{4}))?";
const GAP = `(?:\\s(?:jsi|jste|jsem|si|celkem|dohromady|už|zatím|asi|zhruba|přibližně|letos|dnes|včera|(?!${PERIOD_WORDS}\\s${OTHER})${PERIOD_WORDS}|za(?:\\s(?!${OTHER})\\p{L}+){1,3})){0,4}`;
const SPENT_AMOUNT = new RegExp(`(${SPENT}${GAP}\\s[*_]{0,3})${NEGATIVE}`, "giu");
const HAS_OTHER = new RegExp(`(?<!\\p{L})${OTHER.replace("a|i|ale|o|je|", "")}`, "iu");
const LIST_HEADING = new RegExp(`${SPENT}(?:\\snejvíce?)?${GAP}(?:\\s[*_]{0,3}[-−–]?${NUMBER}\\s?${CURRENCY}[*_]{0,3}${GAP})?(?:\\s(?:za|takto|následovně|v těchto kategoriích))?:[*_]{0,3}$`, "iu");
const LIST_ITEM = /^\s*(?:[-*•]|\d{1,2}[.)])\s/u;
const LIST_TOTAL = /^\s*(?:[-*•]\s+)?[*_]{0,3}(?:celkem|dohromady)(?!\p{L})/iu;
const LIST_AMOUNT = new RegExp(`^(\\s*(?:\\d{1,2}[.)]\\s)?[^\\d]{0,100}\\s[*_]{0,3})${NEGATIVE}(${NUMBER}\\s?${CURRENCY}[*_.\\s]*)$`, "iu");

/** "Utratil jsi -500 Kč" as "Utratil jsi 500 Kč": the data give an expense as a negative amount and the model copies
 * it. Only the amount right after such a verb, and a list under "Utratil jsi za:" with nothing but negative amounts.
 * Anywhere else the minus may be a balance, a difference or a refund: a needless minus is better than a lost one. */
export function spendingWithoutMinus(text: string): string {
  if (COMPARED.test(text)) return text;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const heading = LIST_HEADING.test(lines[i].trimEnd());
    lines[i] = lines[i].replace(SPENT_AMOUNT, "$1");
    if (!heading) continue;
    const skipBlank = (at: number) => { while (at < lines.length && !lines[at].trim()) at++; return at; };
    const start = skipBlank(i + 1);
    let end = start;
    while (end < lines.length && LIST_ITEM.test(lines[end])) end++;
    const total = skipBlank(end);
    const list = lines.slice(start, end);
    if (total < lines.length && LIST_TOTAL.test(lines[total])) list.push(lines[total]);
    if (list.every((line) => LIST_AMOUNT.test(line) && !HAS_OTHER.test(line))) {
      list.forEach((line, at) => { lines[at < end - start ? start + at : total] = line.replace(LIST_AMOUNT, "$1$2"); });
    }
    i = Math.max(i, end - 1);
  }
  return lines.join("\n");
}
