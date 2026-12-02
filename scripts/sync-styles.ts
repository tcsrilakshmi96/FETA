// The founder's Styles page in Notion (her style rules, from fashion
// sources) into data/style-rules.json, for the look-maker (founder, 2 Dec
// 2026: "you load these, i'll keep updating this doc also"). Run again
// whenever she updates the page:
//   npm run sync-styles
// Reads only that page (the Feta connection must be added to it in Notion).
import { writeFileSync } from "node:fs";

const PAGE = "42aeda3e58b881d99fc5d79b80596afd";
const H = { Authorization: `Bearer ${process.env.NOTION_TOKEN}`, "Notion-Version": "2022-06-28" };

// Her headings to Feta's style ids, by the words in them (so renumbering or
// reordering the page changes nothing).
const IDS: [RegExp, string][] = [
  [/basics/i, "basics"], [/smart casual/i, "smart-casual"], [/streetwear/i, "streetwear"], [/maximalist/i, "maximalist"],
  [/polished/i, "polished-minimal"], [/athleisure/i, "athleisure"], [/kurta/i, "kurta"], [/\bsari\b|saree/i, "sari"],
  [/fusion/i, "indian-fusion"], [/^\d*\.?\s*minimalist/i, "minimalist"], [/preppy/i, "preppy"], [/\bivy\b/i, "ivy"],
  [/skate/i, "skatewear"], [/gorpcore/i, "gorpcore"], [/workwear/i, "workwear"], [/utility|military/i, "utility"],
  [/techwear/i, "techwear"], [/boho/i, "bohemian"], [/coquette/i, "coquette"], [/cottagecore/i, "cottagecore"],
  [/punk/i, "punk"], [/goth/i, "goth"], [/grunge/i, "grunge"], [/dark academia/i, "dark-academia"],
  [/rockabilly/i, "rockabilly"], [/\bmod\b/i, "mod"], [/disco/i, "disco"], [/y2k/i, "y2k"], [/avant/i, "avant-garde"],
  [/lolita/i, "lolita"], [/western/i, "western"], [/tailoring/i, "tailoring"], [/modest/i, "modest"],
  [/ballet/i, "balletcore"], [/bloke|football/i, "blokecore"], [/grandpa/i, "eclectic-grandpa"], [/e-girl|e-boy/i, "egirl"],
];

type Block = { id: string; type: string; has_children?: boolean; [k: string]: unknown };
const plain = (b: Block) => ((b[b.type] as { rich_text?: { plain_text: string }[] })?.rich_text ?? []).map((t) => t.plain_text).join("").trim();

async function children(id: string): Promise<Block[]> {
  const out: Block[] = [];
  let cursor: string | undefined;
  do {
    const r = await fetch(`https://api.notion.com/v1/blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`, { headers: H });
    if (!r.ok) throw new Error(`Notion ${r.status}: add the Feta connection to the Styles page (••• → Connections)`);
    const j = (await r.json()) as { results: Block[]; has_more: boolean; next_cursor?: string };
    out.push(...j.results);
    cursor = j.has_more ? j.next_cursor : undefined;
  } while (cursor);
  return out;
}

async function main() {
  const blocks = await children(PAGE);
  const rules = { updatedAt: new Date().toISOString().slice(0, 10), everyLook: [] as string[], styles: {} as Record<string, { do: string[]; never: string }> };
  let at: string | "every" | null = null;
  for (const b of blocks) {
    const text = plain(b);
    if (b.type.startsWith("heading")) {
      if (/every look/i.test(text)) at = "every";
      else at = IDS.find(([re]) => re.test(text))?.[1] ?? null;
      if (at && at !== "every") rules.styles[at] ??= { do: [], never: "" };
      continue;
    }
    if (!at || !text) continue;
    if (at === "every") {
      if (b.type === "numbered_list_item" || b.type === "bulleted_list_item") rules.everyLook.push(text);
      continue;
    }
    if (/^never in this style:/i.test(text)) rules.styles[at].never = text.replace(/^never in this style:\s*/i, "");
    else if (b.type === "bulleted_list_item" || b.type === "numbered_list_item") rules.styles[at].do.push(text);
  }
  const found = Object.keys(rules.styles).length;
  writeFileSync("data/style-rules.json", `${JSON.stringify(rules, null, 1)}\n`);
  console.log(`Styles page read: ${rules.everyLook.length} rules for every look, ${found} styles (${Object.values(rules.styles).filter((s) => s.never).length} with a "never").`);
  const missing = IDS.map(([, id]) => id).filter((id) => !rules.styles[id]);
  if (missing.length) console.log(`Not on the page yet: ${missing.join(", ")}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
