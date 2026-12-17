// The menu parity cases, exported for the Swift tests. The theme mod keeps them in tests/fixtures/menu-parity.ts,
// which its own tests and pick's tools/board-test.mjs import; this writes the same cases as JSON beside the
// catalog.json they were computed from, so Tests/ThemesKitTests checks the app's menu against both.
//   node scripts/parity-json.mjs <out folder> [<mod folder>]      (scripts/test.sh runs it before every test run)
// The mod folder defaults to $CLAUDE_MODS_DIR/themes.
// Every count in the cases comes from the catalog: parityCases takes the catalog's scenes and counts them by the menus'
// rules, so the cases and the catalog are exported together, every time either changes. The Air traffic and Place
// cases read the mod's own slices of the airports and the places (tests/fixtures/air/world.ts and places.ts), written
// here as air-data.json and air-places.json.
// The catalog keeps only the scenes the mod may share (its own and Anthropic's): a look copied from elsewhere stays out
// of anything published (the mod's src/looks/NOTICE.md), and these files ship with the app's source.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const out = process.argv[2];
const MOD = process.argv[3] || (process.env.CLAUDE_MODS_DIR && join(process.env.CLAUDE_MODS_DIR, "themes"));
if (!out || !MOD) { console.error("usage: node scripts/parity-json.mjs <out folder> <mod folder>, or with CLAUDE_MODS_DIR set"); process.exit(2); }
const fixture = await import(pathToFileURL(join(MOD, "tests", "fixtures", "menu-parity.ts")).href);
const world = await import(pathToFileURL(join(MOD, "tests", "fixtures", "air", "world.ts")).href);
const places = await import(pathToFileURL(join(MOD, "tests", "fixtures", "air", "places.ts")).href);
const SHARED_BY = new Set([undefined, "you", "Anthropic"]);
const full = JSON.parse(readFileSync(join(MOD, "catalog.json"), "utf8"));
const catalog = { ...full, choices: full.choices.filter((c) => SHARED_BY.has(c.by)) };
// the catalog as the cases count it: each scene's short name, kinds, windows, busy level and style
const short = (c) => (c.theme && c.name.startsWith(`${c.theme}: `) ? c.name.slice(c.theme.length + 2) : c.name);
const scenes = catalog.choices.filter((c) => c.id !== "off").map((c) => ({ id: c.id, theme: c.theme, name: short(c), tags: c.tags || [], looks: c.looks || ["light", "dark"], ...(c.oneWay ? { oneWay: true } : {}), busy: c.busy, ...(c.style ? { style: c.style } : {}) }));
const PARITY = typeof fixture.parityCases === "function" ? fixture.parityCases(scenes) : fixture.PARITY;
if (!Array.isArray(PARITY) || !PARITY.length) { console.error(`no parity cases in ${MOD}`); process.exit(1); }
mkdirSync(out, { recursive: true });
const files = {
  "menu-parity.json": JSON.stringify(PARITY, null, 1) + "\n",
  "menu-enters.json": JSON.stringify(fixture.ENTERS || [], null, 1) + "\n",
  "menu-flips.json": JSON.stringify(fixture.FLIPS || [], null, 1) + "\n",
  "air-data.json": world.body,
  "air-places.json": places.body,
  "catalog.json": JSON.stringify(catalog, null, 2) + "\n",
};
const changed = Object.entries(files).filter(([name, text]) => !existsSync(join(out, name)) || readFileSync(join(out, name), "utf8") !== text).map(([name]) => name);
for (const name of changed) writeFileSync(join(out, name), files[name]);
const left = full.choices.length - catalog.choices.length;
console.log(`parity: ${PARITY.length} cases, ${(fixture.ENTERS || []).length} enters, ${(fixture.FLIPS || []).length} flips${left ? `, ${left} scenes not shared left out` : ""}${changed.length ? `; wrote ${changed.join(", ")}` : ", unchanged"}`);
