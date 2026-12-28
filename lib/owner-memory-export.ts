/** #582: a read-only copy of the owner's memory as a small Markdown folder for a separate local viewer.
 *
 * One way only: nothing here is ever read back into the memory. The whole folder is built again from the
 * database, so a forgotten statement cannot survive in it. `ready` holds the digest of the finished
 * folder and is missing while the folder is being replaced; the viewer's publisher waits for it. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { foldText, listMemory, ownerMemoryEnabled, statementDay, type MemoryStatement } from "./owner-memory";

type Topic = { slug: string; title: string; words: RegExp | null };
const about = (stems: string) => new RegExp(`(?<!\\p{L})(?:${stems})`, "u");
/** A short fixed list, so that the graph has something to hold on to. The first match wins; folded text. */
const TOPICS: readonly Topic[] = [
  { slug: "jidlo", title: "Jídlo a pití", words: about("ji(?:m|me|st)(?!\\p{L})|nej(?:im|ime)(?!\\p{L})|pij|piv|vin[oau](?!\\p{L})|kav[aouy]|caj|jidl|snid|obed|vecer(?:i|e|im|ime)(?!\\p{L})|var(?:im|ime)|pec(?:u|eme)(?!\\p{L})|mas[oa](?!\\p{L})|zelenin|ovoc|sladk|vegetar|vegan|restaurac|recept") },
  { slug: "pohyb", title: "Pohyb a sport", words: about("plav|beha|cvic|sport|posilov|jog[aiuy](?!\\p{L})|turisti|kolobez|na kole|lyz|fotbal|tenis|hokej|prochaz") },
  { slug: "prace", title: "Práce", words: about("prac(?!k)|firm|kancelar|schuz|porad[auy](?!\\p{L})|klient|koleg|projekt|sef(?!\\p{L})") },
  { slug: "cesty", title: "Cesty a doprava", words: about("aut(?:o|a|em|u)(?!\\p{L})|vlak|autobus|tramvaj|metr(?:o|em)(?!\\p{L})|letadl|cest(?!n)|dovolen|jezd|parkov|ridi") },
  { slug: "domacnost", title: "Domácnost", words: about("doma|dom(?:u|e|ek)?(?!\\p{L})|byt(?:u|e|em)?(?!\\p{L})|bydl|kuchy|kotel|topi|topen|zahrad|popelnic|odpad|prad|prack|uklid|koc(?:k|our)|ps[aieuy](?!\\p{L})|pes(?!\\p{L})|garaz|sklep|wi-?fi|spotrebic|nakup") },
  { slug: "zajmy", title: "Zájmy a záliby", words: about("rad(?:a|i|eji|si)?(?!\\p{L})|nerad|oblib|cte|ctu(?!\\p{L})|knih|film|serial|hudb|hra(?:ju|jeme|t)(?!\\p{L})|koncert|konic") },
  { slug: "ostatni", title: "Ostatní", words: null },
];
const topicOf = (text: string): Topic => TOPICS.find(({ words }) => !words || words.test(foldText(text)))!;

/** Exactly the forms that the viewer's publisher accepts. */
const ESCAPES: Record<string, string> = {
  "!": "&excl;", '"': "&QUOT;", "#": "&num;", "$": "&dollar;", "&": "&AMP;", "'": "&apos;", "*": "&ast;", "+": "&plus;",
  ";": "&semi;", "<": "&LT;", "=": "&equals;", ">": "&GT;", "@": "&commat;", "[": "&lsqb;", "\\": "&bsol;", "]": "&rsqb;",
  "^": "&Hat;", "_": "&lowbar;", "`": "&grave;", "{": "&lcub;", "|": "&vert;", "}": "&rcub;", "~": "&tilde;",
};
/** The publisher may know an older Unicode than this server and refuses characters that it does not know. One of
 * them would block every later update, so only long-established blocks pass and the rest is shown as U+FFFD. */
const NOT_COPIED = /[\p{C}]|[^\0-\u052F\u1E00-\u20BF\u2100-\u218B\u2190-\u2426\u2440-\u244A\u2460-\u2B73\u2B76-\u2B95\u3000-\u30FF\u4E00-\u9FEF\uFE0E\uFE0F\u{1F300}-\u{1F64F}\u{1F680}-\u{1F6C5}\u{1F900}-\u{1F9FF}]/gu;
const plain = (text: string): string => text.replace(NOT_COPIED, "\uFFFD").replace(/\s+/g, " ").trim();
/** The statement is shown as plain text: no HTML, links, images, wiki links or list and date markup from it. */
export function literal(value: string): string {
  return plain(value)
    .replace(/[!"#$&'*+;<=>@[\\\]^_`{|}~]/g, character => ESCAPES[character])
    .replace(/^-/, "\\-").replace(/^(\d+)\.(?= |$)/, "$1&period;").replace(/^Datum:(?= )/, "Datum&colon;").replace(/:(?=\/\/)/g, "&colon;");
}
/** A label for the list and the graph. */
function label(text: string): string {
  const clean = plain(text);
  if (clean.length <= 80) return clean;
  const cut = Array.from(clean).slice(0, 78).join("");
  return cut.slice(0, cut.lastIndexOf(" ") > 40 ? cut.lastIndexOf(" ") : cut.length) + "…";
}

/** Relative path → content. */
export function memorySnapshot(statements: readonly MemoryStatement[]): Record<string, string> {
  if (!statements.length) return { "README.md": "# Paměť Lumi\n\nPaměť je prázdná.\n", "metadata.json": "[]\n" };
  const files: Record<string, string> = {};
  const node = (fileName: string, relativePath: string, tags: string[], links: string[]) =>
    ({ fileName, relativePath, tags, links: links.map(target => ({ relativePath: target })) });
  const link = (title: string, target: string) => `- [${literal(title)}](${target})\n`;
  const topics = new Map(statements.map(({ number, text }) => [number, topicOf(text).slug]));
  const groups = TOPICS.map(topic => ({ ...topic, path: `temata/${topic.slug}.md`,
    records: statements.filter(({ number }) => topics.get(number) === topic.slug) })).filter(({ records }) => records.length);
  const graph = [node("Paměť Lumi", "README.md", [], groups.map(group => group.path))];
  files["README.md"] = "# Paměť Lumi\n\n" + groups.map(group => link(group.title, group.path)).join("");
  for (const { slug, title, path: topicPath, records } of groups) {
    const paths = records.map(({ number }) => `zaznamy/${number}.md`);
    files[topicPath] = `# ${title}\n\n` + records.map(({ text }, i) => link(label(text), "../" + paths[i])).join("");
    graph.push(node(title, topicPath, [], paths));
    records.forEach(({ text, recordedAt }, i) => {
      files[paths[i]] = `# ${literal(label(text))}\n\n${literal(text)}\n\nDatum: ${statementDay(recordedAt)}\n\n` + link(title, "../" + topicPath);
      graph.push(node(label(text), paths[i], [slug], [topicPath]));
    });
  }
  files["metadata.json"] = JSON.stringify(graph, null, 2) + "\n";
  return files;
}

function exportDirectory(): string | null {
  const directory = process.env.AI_EXECUTIVE_OWNER_MEMORY_EXPORT_DIR;
  return directory && path.isAbsolute(directory) && path.normalize(directory) !== "/" ? directory : null;
}
export const ownerMemoryExportEnabled = () => ownerMemoryEnabled() &&
  process.env.AI_EXECUTIVE_TARGET_STAGING_HTTP_MEMORY_EXPORT_ENABLED === "true";

let reported = "";
/** Once per cause; neither the path nor the text belongs in a log. */
function report(cause: string): void {
  if (cause && cause !== reported) console.error("Owner memory export failed", cause);
  reported = cause;
}

/** Makes the folder match the database. False when it could not; the next call tries again.
 * With the export switched off an earlier folder is emptied and a new one is never created. */
export function refreshMemoryExport(rebuild = false): boolean {
  const directory = exportDirectory(), enabled = ownerMemoryExportEnabled();
  if (!directory) { report(enabled ? "directory_not_absolute" : ""); return !enabled; }
  const target = path.join(directory, "pamet"), next = path.join(directory, "pamet.new"), ready = path.join(directory, "ready");
  try {
    if (!enabled && ![target, next, ready].some(existsSync)) return true;
    const files = memorySnapshot(enabled ? listMemory() : []);
    const digest = createHash("sha256").update(JSON.stringify(files)).digest("hex") + "\n";
    if (!rebuild && existsSync(path.join(target, "metadata.json")) && existsSync(ready) && !existsSync(next) && readFileSync(ready, "utf8") === digest) return true;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    rmSync(ready, { force: true });
    rmSync(next, { recursive: true, force: true });
    for (const folder of [next, path.join(next, "temata"), path.join(next, "zaznamy")]) mkdirSync(folder, { mode: 0o700 });
    for (const [name, content] of Object.entries(files)) writeFileSync(path.join(next, name), content, { mode: 0o600, flag: "wx" });
    rmSync(target, { recursive: true, force: true });
    renameSync(next, target);
    writeFileSync(ready, digest, { mode: 0o600 });
    report("");
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code ?? "";
    report(/^E[A-Z]{2,20}$/.test(code) ? code : "unknown");
    // A forgotten statement must not wait here for the next success, nor take the space that it needs.
    for (const folder of [ready, target, next]) try { rmSync(folder, { recursive: true, force: true }); } catch { /* the next pass */ }
    return false;
  }
}
export const EXPORT_DELAYED = "Prohlížeč paměti se zatím nepodařilo změnit, zkusím to znovu každou minutu.";

/** Builds the folder after a start and retries what failed. */
export function startMemoryExport(): void {
  // The first pass does not trust what it finds; it also reports a wrong setting.
  refreshMemoryExport(true);
  if (exportDirectory()) setInterval(() => refreshMemoryExport(), 60_000).unref();
}
