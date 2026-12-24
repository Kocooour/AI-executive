/** Recognises an amount of money that the local model made up instead of using a tool. */
type Message = { role: string; content: string | null };

const CURRENCY = "(?:Kč|Kc|CZK|EUR|€|korun(?:a|y|u|ách|ami)?|eur(?:a|o)?)(?!\\p{L})";
const NUMBER = "\\d[\\d\\s.,]{0,20}";
// "1 500,- Kč", "1,7 tis. Kč", "5 700–12 500 Kč", "2 000 českých korun", "CZK 1 500".
const AMOUNT = new RegExp(`(${NUMBER}(?:[-–]\\s?${NUMBER})?-?\\s?(?:tis(?:\\.|íc\\p{L}{0,3})?|mil(?:\\.|ion\\p{L}{0,3}))?)\\s?\\(?(?:českých\\s)?${CURRENCY}|` +
  `(?<!\\p{L})(?:Kč|CZK|EUR|€)\\s?(${NUMBER})`, "giu");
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

/** Whether an answer given without data from a tool states an amount of money that is nowhere in `sources`.
 * In a longer conversation the model tends to imitate its earlier answer and make the amount up. */
export function inventsAmount(answer: string, sources: readonly Message[], derived: readonly number[] = []): boolean {
  const text = answer.replace(/[*_`]/gu, "").replace(/^\s*\d{1,2}[.)]\s+/gmu, "").replace(REFUSAL, "");
  const amounts = [...text.matchAll(AMOUNT)].flatMap(([, before, after]) => wholeNumbers(before ?? after));
  if (!amounts.length) return false;
  const known = new Set([...derived, ...sources.flatMap(({ content }) => wholeNumbers(content ?? ""))]);
  // "Nájem 12 500 Kč a elektřina 2 000 Kč, celkem 14 500 Kč."
  const listed = [...new Set(amounts)].filter((amount) => known.has(amount));
  if (listed.length) known.add(listed.reduce((sum, amount) => sum + amount, 0));
  return amounts.some((amount) => !known.has(amount));
}

/** Sums and differences of the last amounts in the conversation: "A kolik je to dohromady?" */
export function derivedAmounts(messages: readonly Message[]): number[] {
  const said = messages.filter(({ role }) => role === "user" || role === "assistant")
    .flatMap(({ content }) => wholeNumbers(content ?? "")).slice(-20);
  return [said.reduce((sum, amount) => sum + amount, 0), ...said.flatMap((a) => said.flatMap((b) => [a + b, Math.abs(a - b)]))]
    .filter((amount) => amount > 0);
}

export const statesAmount = (question: string): boolean => STATES_AMOUNT.test(question);
