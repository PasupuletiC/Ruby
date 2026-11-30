// Ruby's long-term memory, matched by meaning rather than exact words:
// word stems plus groups of related words ("sibling" finds "sister"), and
// near-duplicates are updated instead of piling up.
import { load, save, newId, type Memory } from "./store";

const GROUPS = [
  "family sister brother sibling mother mom mum amma father dad nanna appa parent son daughter child kid wife husband spouse cousin uncle aunt grandmother grandfather grandma grandpa",
  "friend friends buddy bestie classmate colleague coworker",
  "work job office company employer boss career profession salary",
  "study studies student college university school course degree exam class semester",
  "like likes love loves favourite favorite enjoy prefer hate dislike",
  "food eat eats drink drinks diet vegetarian vegan allergy allergic",
  "birthday born anniversary age old",
  "live lives home house city address stay stays hometown",
  "phone number mobile contact whatsapp email",
  "health doctor medicine hospital sick",
  "car bike vehicle drive",
  "music song songs singer movie movies film actor show",
  "game games gaming sport sports cricket football",
  "pet dog cat",
];
const GROUP_OF = new Map<string, number>();
GROUPS.forEach((g, i) => g.split(" ").forEach((w) => GROUP_OF.set(w, i)));

const STOP = new Set("the a an and or of to in on at for is are was were be been my me i you your his her their our it this that with what who whom when where why how do does did have has had can will would should about from by as".split(" "));
const stem = (w: string) => w.replace(/(ies)$/, "y").replace(/(ing|ed|es|s)$/, "") || w;

// Each word becomes its stem plus a tag for its group of related words.
function keys(text: string) {
  const out = new Set<string>();
  for (const w of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length < 2 || STOP.has(w)) continue;
    out.add(stem(w));
    const g = GROUP_OF.get(w);
    if (g !== undefined) out.add(`#${g}`);
  }
  return out;
}

const overlap = (a: Set<string>, b: Set<string>) => { let n = 0; a.forEach((x) => b.has(x) && n++); return n; };
const similarity = (a: Set<string>, b: Set<string>) => overlap(a, b) / Math.max(1, Math.min(a.size, b.size));

export function search(query: string, limit = 15): Memory[] {
  const all = load<Memory[]>("memory", []);
  const q = keys(query);
  if (!q.size) return all.slice(-limit).reverse();
  const scored = all
    .map((m, i) => ({ m, s: overlap(q, keys(`${m.text} ${m.tags.join(" ")}`)) + i / all.length / 10 }))
    .filter((x) => x.s >= 1)
    .sort((a, b) => b.s - a.s);
  // nothing matched: hand back everything recent and let the brain judge the meaning
  return (scored.length ? scored.map((x) => x.m) : all.slice(-40).reverse()).slice(0, limit);
}

export function remember(text: string, tags: string[] = []) {
  const all = load<Memory[]>("memory", []);
  const k = keys(text);
  const close = all.map((m) => ({ m, s: similarity(k, keys(m.text)) })).sort((a, b) => b.s - a.s);
  // Almost the same fact already saved: update it rather than keep two.
  if (close[0] && close[0].s >= 0.8) {
    const m = close[0].m;
    m.text = text;
    m.tags = [...new Set([...m.tags, ...tags])];
    m.at = new Date().toISOString();
    save("memory", all);
    return { result: { updated: m.id }, verified: load<Memory[]>("memory", []).some((x) => x.id === m.id && x.text === text) };
  }
  const m: Memory = { id: newId(), text, tags, at: new Date().toISOString() };
  save("memory", [...all, m]);
  const related = close.filter((x) => x.s >= 0.4).slice(0, 3).map((x) => ({ id: x.m.id, text: x.m.text }));
  return {
    result: { id: m.id, ...(related.length ? { related, note: "If the new fact replaces one of these (e.g. a changed job or city), call forget on the old one." } : {}) },
    verified: load<Memory[]>("memory", []).some((x) => x.id === m.id),
  };
}

// The memories most related to what the user just said, padded with the newest.
export function relevant(said: string, limit = 12) {
  const all = load<Memory[]>("memory", []);
  if (!all.length) return "";
  const hits = search(said, limit);
  const recent = all.slice(-limit).reverse().filter((m) => !hits.includes(m));
  return [...hits, ...recent].slice(0, limit).map((m) => `- ${m.text}`).join("\n");
}
