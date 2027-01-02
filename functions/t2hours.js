/* TFD District 4-B portal: T2 hours.
   Each member's T2 (Company Training) hours so far this year come from a Google Sheet in Chad's Drive,
   "ISO T2 Hours <year>": column A Full Name ("Last, First"), column B Total Hours. A weekly scheduled task
   copies the hours into it from the Lexipol Training "2027 T2 Summary Report". Members the report leaves out
   stay on the Sheet at 0.
   The goal is 16 hours a month, 192 a year. The target to date counts finished months only:
   Feb 1 → 16 by Jan 31, Mar 1 → 32 by Feb 28 … Jan 1 of the next year → 192 by Dec 31.
   The Sheet must be shared with the functions' service account (Viewer is enough). */
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets/";
const T2_SHEETS = { 2027: "1TkDTqcVASVbk6fuDP7g0i3QJx9aikcpsioWnXUeE8Oc" };
const PER_MONTH = 16, PER_YEAR = 192;

const pad = n => String(n).padStart(2, "0");
/* last day of month m (1-12) of year y, as YYYY-MM-DD */
const monthEnd = (y, m) => `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
/* the target for `today` (YYYY-MM-DD, Tulsa time): hours due by the end of the last finished month */
function targetFor(today) {
  const [y, m] = today.split("-").map(Number), done = m - 1;
  return { year: y, target: done * PER_MONTH, asOf: done ? monthEnd(y, done) : "" };
}

/* "Last, First" → parts; portal names are "First Last" */
const norm = s => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
function splitSheetName(s) { const [last, first = ""] = String(s || "").split(","); return { last: norm(last), first: norm(first) }; }
/* hours as a number: blank or "-" is 0, anything else that isn't a number is an error */
function hoursOf(v) {
  const s = String(v ?? "").trim();
  if (s === "" || s === "-") return 0;
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

/* rows: the Sheet's values (row 1 = headers). people: portal personnel [{ id, name }].
   Matches by last name, then first name; a sheet name that fits no one, or more than one, is reported, never guessed. */
function matchHours(rows, people) {
  const head = (rows[0] || []).map(h => String(h || "").trim().toLowerCase());
  const cName = head.findIndex(h => /full name|^name$/.test(h)), cHrs = head.findIndex(h => /hour/.test(h));
  if (cName < 0 || cHrs < 0) throw new Error(`the Sheet needs a "Full Name" and a "Total Hours" column (found: ${(rows[0] || []).join(", ") || "nothing"})`);
  const portal = people.filter(p => p.name).map(p => { const parts = p.name.trim().split(/\s+/); return { p, last: norm(parts.pop()), first: norm(parts.join("")) }; });
  const hours = new Map(), notOnPortal = [], bad = [], seen = new Set();
  rows.slice(1).forEach(r => {
    const name = String((r || [])[cName] || "").trim();
    if (!name) return;
    const h = hoursOf((r || [])[cHrs]);
    if (h === null) { bad.push(name); return; }
    const s = splitSheetName(name);
    let hit = portal.filter(x => x.last === s.last && x.first === s.first);
    if (hit.length !== 1) hit = portal.filter(x => x.last === s.last && s.first && (x.first.startsWith(s.first) || s.first.startsWith(x.first)));
    if (hit.length !== 1) hit = portal.filter(x => x.last === s.last);
    if (hit.length !== 1 || seen.has(hit[0].p.id)) { notOnPortal.push(name); return; }
    seen.add(hit[0].p.id); hours.set(hit[0].p.id, h);
  });
  const notOnSheet = portal.filter(x => !seen.has(x.p.id)).map(x => x.p.name);
  return { hours, notOnPortal, notOnSheet, bad };
}

async function token() {
  const r = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=https://www.googleapis.com/auth/spreadsheets.readonly", { headers: { "Metadata-Flavor": "Google" } });
  if (!r.ok) throw new Error(`token ${r.status}`);
  return (await r.json()).access_token;
}
async function api(tok, path) {
  const r = await fetch(SHEETS + path, { headers: { Authorization: `Bearer ${tok}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 403 || r.status === 404 ? `the T2 Sheet can't be opened (${r.status}); share it with the portal's service account` : `sheets ${r.status}: ${(j.error && j.error.message) || ""}`);
  return j;
}

/* one run: read the year's Sheet (first tab, A:B) and work out each member's T2 fields.
   Returns { skipped } when no Sheet is set up for the year, else { updates: Map id → fields, ... }. */
async function readT2(people, { today, fetchToken = token, call = api }) {
  const { year, target, asOf } = targetFor(today), id = T2_SHEETS[year];
  if (!id) return { skipped: true, year };
  const tok = await fetchToken();
  const meta = await call(tok, `${id}?fields=sheets.properties.title`);
  const tab = meta.sheets[0].properties.title.replace(/'/g, "''");
  const got = await call(tok, `${id}/values/${encodeURIComponent(`'${tab}'!A1:B500`)}?valueRenderOption=UNFORMATTED_VALUE`);
  const m = matchHours(got.values || [], people);
  const updates = new Map([...m.hours].map(([pid, h]) => [pid, { t2: h, t2Target: target, t2AsOf: asOf, t2Need: PER_YEAR, t2Src: `ISO T2 Hours ${year}` }]));
  return { year, target, asOf, updates, notOnPortal: m.notOnPortal, notOnSheet: m.notOnSheet, bad: m.bad };
}

module.exports = { readT2, matchHours, targetFor, hoursOf, T2_SHEETS, PER_MONTH, PER_YEAR };
