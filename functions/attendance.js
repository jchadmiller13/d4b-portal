/* TFD District 4-B portal: attendance cards.
   At 7:30 AM and 7:30 PM Central (and when an Admin taps Setup → Update cards now), fills the day boxes on each B platoon member's attendance card
   (Google Sheet in Chad's Drive) from the portal's leave and daily staffing, the same way the Daily
   Staffing tab shows the day. Only B days from Jan 1 through today are written; other days, the
   formulas, carryovers, adjustments and the Summary tab are never touched. The portal wins: a B day
   box is set to the portal's code every run, so a fix made in the portal shows up on the next run.

   Codes: CS City Shift group day (and flex day) · V / Vd / Vn Vacation (full / day / night) ·
          S Sick and FMLA · IL Injury · ML Military · DE Duty exchange ·
          AL Authorized Leave, Comp time, Bereavement, Admin Duty, Other leave ·
          TT temporary transfer (moved to another company, Detail out, Trade out, an active Detail assignment) ·
          LD Light duty (active Light duty assignment). Blank = worked on their own company.

   The Sheet must be shared (Editor) with the functions' service account. A "Portal Sync" tab shows
   the last run and any B member with no card. */
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets/";
const CARDS = { 2027: "1x2erzyp2O1rR3bv3geY3FBWMnCR9TliMdJl5vinJufw" };
const STATUS_TAB = "Portal Sync";
const FIRST_ROW = 4;            /* January is row 4, December row 15 */
const COLS = "B:AF";            /* day 1 is column B, day 31 column AF */

const LEAVE_CODE = {
  "City Shift Group off": "CS", "City Shift Group flex": "CS",
  "Vacation": "V", "Vacation (Day)": "Vd", "Vacation (Night)": "Vn",
  "Sick": "S", "FMLA": "S", "Injury": "IL", "Military": "ML", "Duty exchange": "DE",
  "Authorized Leave": "AL", "Comp time": "AL", "Bereavement": "AL", "Admin Duty": "AL", "Other leave": "AL",
  "Detail out": "TT", "Trade out": "TT"
};
const active = (a, d) => (!a.start || a.start <= d) && (!a.end || a.end >= d);

/* the card code for one member's row on day d ("" = worked on their own company) */
function codeFor(row, d, assignments) {
  if (!row.on) return LEAVE_CODE[row.status] || "AL";
  const mine = assignments.filter(a => a.name === row.name && active(a, d));
  if (mine.some(a => a.type === "Light duty")) return "LD";
  if (row.moved || mine.some(a => a.type === "Detail")) return "TT";
  return "";
}

/* codes for every B member: Map name → { "YYYY-MM-DD": code } for each B day of the year up to `through` */
function cardCodes(state, st, year, through) {
  const home = st.S().homeShift || "B", out = new Map();
  state.personnel.filter(p => p.name && p.shift === home).forEach(p => out.set(p.name, {}));
  for (let d = `${year}-01-01`; d <= through && d <= `${year}-12-31`; d = st.addDays(d, 1)) {
    if (st.shiftOn(d) !== home) continue;
    st.staffFor(d).rows.filter(r => !r.inbound && out.has(r.name)).forEach(r => { out.get(r.name)[d] = codeFor(r, d, state.assignments || []); });
  }
  return out;
}

/* card tabs are named "Last, First"; portal names are "First Last" */
const norm = s => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
function matchTabs(names, tabs) {
  const cards = tabs.map(t => { const [last, first = ""] = t.split(","); return { t, last: norm(last), first: norm(first) }; }).filter(c => c.first);
  const map = new Map(), missing = [];
  names.forEach(n => {
    const parts = n.trim().split(/\s+/), last = norm(parts.pop()), first = norm(parts.join(""));
    let hit = cards.filter(c => c.last === last && c.first === first);
    if (hit.length !== 1) hit = cards.filter(c => c.last === last);
    if (hit.length === 1) map.set(n, hit[0].t); else missing.push(n);
  });
  return { map, missing };
}

/* merge the portal's codes into a card's day grid (12 rows × 31 days); returns the new grid and the count changed */
function mergeGrid(grid, codes) {
  let changed = 0;
  const g = Array.from({ length: 12 }, (_, m) => Array.from({ length: 31 }, (_, i) => ((grid[m] || [])[i] ?? "")));
  Object.entries(codes).forEach(([d, code]) => {
    const [, m, day] = d.split("-").map(Number);
    if (String(g[m - 1][day - 1]).trim() !== code) { g[m - 1][day - 1] = code; changed++; }
  });
  return { grid: g, changed };
}

async function token() {
  const r = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=https://www.googleapis.com/auth/spreadsheets", { headers: { "Metadata-Flavor": "Google" } });
  if (!r.ok) throw new Error(`token ${r.status}`);
  return (await r.json()).access_token;
}
async function api(tok, path, body) {
  const r = await fetch(SHEETS + path, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`sheets ${r.status}: ${(j.error && j.error.message) || ""}`);
  return j;
}
const q = t => `'${t.replace(/'/g, "''")}'`;

/* one run: read every matched card's grid in one call, write only the cards that changed in one call */
async function syncCards(state, st, { year, through, fetchToken = token, call = api, now = new Date() }) {
  const id = CARDS[year];
  if (!id || through < `${year}-01-01`) return { skipped: true };
  const tok = await fetchToken();
  const meta = await call(tok, `${id}?fields=sheets.properties.title`);
  const tabs = meta.sheets.map(s => s.properties.title);
  const codes = cardCodes(state, st, year, through);
  const { map, missing } = matchTabs([...codes.keys()], tabs);
  const names = [...map.keys()];
  const range = n => `${q(map.get(n))}!B${FIRST_ROW}:AF${FIRST_ROW + 11}`;
  let grids = [];
  if (names.length) {
    const got = await call(tok, `${id}/values:batchGet?valueRenderOption=FORMULA&${names.map(n => "ranges=" + encodeURIComponent(range(n))).join("&")}`);
    grids = got.valueRanges.map(v => v.values || []);
  }
  const data = []; let boxes = 0;
  names.forEach((n, i) => { const m = mergeGrid(grids[i], codes.get(n)); if (m.changed) { boxes += m.changed; data.push({ range: range(n), values: m.grid }); } });
  if (!tabs.includes(STATUS_TAB)) await call(tok, `${id}:batchUpdate`, { requests: [{ addSheet: { properties: { title: STATUS_TAB } } }] });
  const stamp = now.toLocaleString("en-US", { timeZone: "America/Chicago" });
  const status = [["Filled from the TFD District 4-B portal at 7:30 AM and 7:30 PM (Setup → Update cards now fills right away). B day boxes are set to the portal's code; edits there are replaced."],
    ["Last run", stamp], ["Through", through], ["Day boxes changed", boxes], ["Cards changed", data.length],
    ["B members with no card", missing.join(", ") || "None"]];
  data.push({ range: `${q(STATUS_TAB)}!A1:B6`, values: status.map(r => r.concat(Array(2 - r.length).fill(""))) });
  await call(tok, `${id}/values:batchUpdate`, { valueInputOption: "USER_ENTERED", data });
  return { cards: data.length - 1, boxes, missing };
}

module.exports = { syncCards, cardCodes, codeFor, matchTabs, mergeGrid, CARDS };
