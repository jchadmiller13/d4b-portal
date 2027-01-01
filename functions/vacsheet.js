/* TFD District 4-B portal: vacation book Sheet.
   Keeps Chad's Google Sheet copy of the yearly vacation book in step with the portal. One way: the portal wins,
   and nothing typed in the Sheet comes back. Only the name lines and the City Shift lines under a date are ever
   written, and only on days that differ; dates, headings, colors and formulas are never touched.

   Each block in a month tab: the date, the weekday, the City Shift Group number, 8 or more name lines (1-6 are the
   vacation slots, the rest alternates, "A/B" when they run out of lines), then 3 City Shift lines.
   Names only: the Sheet never says why someone is off.

   Mode (cardsync/vacsheet.mode): "live" writes the changes; anything else only lists them on the "Portal Sync" tab.
   Every change made is added to the "Change log" tab in the same request that makes it, so one can't happen without the other.
   City Shift lines are only written for today and later, so a Roster change doesn't rewrite the past. */
const BOOKS = { 2027: { id: "1Dq-z-qxApFEieG2P0Q1ZxlSmj74nf5Wq1uTqkMMceC8" } };
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets/";
const LOG_TAB = "Change log", STATUS_TAB = "Portal Sync";
const LOG_HEAD = ["When", "Shift day", "Line", "Change", "Changed by"];
const GROUP_ROWS = 3, SLOTS = 6;
/* more days than this changing at once means something is wrong with the portal's data (or a whole new book):
   the Sheet is a backup, so it stops and says so instead of copying it */
const MAX_DAYS = 25;
const FLEX = "City Shift Group flex";

const text = v => (v === null || v === undefined ? "" : String(v)).replace(/\u00a0/g, " ").trim();
const norm = s => text(s).toLowerCase().replace(/[^a-z0-9/]/g, "");
const blank = v => !text(v);
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayLabel = d => { const t = new Date(d + "T12:00:00Z"); return `${DOW[t.getUTCDay()]} ${MON[t.getUTCMonth()]} ${t.getUTCDate()}, ${t.getUTCFullYear()}`; };
const md = d => { const [, m, n] = String(d).split("-").map(Number); return `${m}/${n}`; };

/* tabs: [{ title, sheetId, rows }] with unformatted values (dates are serial numbers) → Map date → block */
function findBlocks(tabs, year) {
  const lo = Date.UTC(year, 0, 1) / 864e5 + 25569, hi = Date.UTC(year, 11, 31) / 864e5 + 25569;
  const isDay = v => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
  const out = new Map(), problems = [];
  for (const { title, sheetId, rows } of tabs) {
    const at = (r, c) => (rows[r] || [])[c];
    const heads = rows.map((r, i) => i).filter(i => (rows[i] || []).some(isDay));
    heads.forEach((h, k) => {
      let last = (k + 1 < heads.length ? heads[k + 1] : rows.length) - 1;
      while (last > h && (rows[last] || []).every(blank)) last--;
      const group = last - GROUP_ROWS + 1, first = h + 3;
      if (group - first < SLOTS) { problems.push(`${title} row ${h + 1}: the block doesn't have ${SLOTS} name lines`); return; }
      (rows[h] || []).forEach((v, c) => {
        if (!isDay(v)) return;
        const date = new Date((v - 25569) * 864e5).toISOString().slice(0, 10);
        if (out.has(date)) { problems.push(`${date} is in the Sheet twice; the first one is used`); return; }
        out.set(date, { date, title, sheetId, col: c, first, group, kg: Number(at(h + 2, c)) || null,
          lines: Array.from({ length: group - first }, (_, i) => text(at(first + i, c))),
          gLines: Array.from({ length: GROUP_ROWS }, (_, i) => text(at(group + i, c))) });
      });
    });
  }
  return { blocks: out, problems };
}

/* how a member is written in the Sheet: last name, with a first initial if two members share it */
function shortNames(personnel) {
  const last = n => text(n).split(/\s+/).pop(), count = {};
  personnel.forEach(p => { if (p.name) { const k = norm(last(p.name)); count[k] = (count[k] || 0) + 1; } });
  return n => { const l = last(n); return count[norm(l)] > 1 ? `${text(n)[0]}. ${l}` : l; };
}

/* the names for a day in the portal's order: { slots: ["Smart", "Teel (Day)/Burd (Night)"], alts: [...] } */
function dayNames(st, d, nm) {
  const o = st.leaveOrder(d);
  const label = v => nm(v.name) + ((v.type || "Vacation") === "Vacation" && (v.portion === "Day" || v.portion === "Night") ? ` (${v.portion})` : "");
  const slots = [];
  o.off.forEach(v => { const i = o.slot.get(v) - 1; slots[i] = slots[i] ? `${slots[i]}/${label(v)}` : label(v); });
  return { slots, alts: o.alt.map(label).concat(o.extra.map(v => `${label(v)} (outside slots)`)) };
}
/* lay the names out on n lines: one per line while they fit, otherwise the alternates share the lines after the slots */
function layout({ slots, alts }, n) {
  let lines = slots.concat(alts);
  if (lines.length > n) {
    const head = lines.slice(0, Math.min(SLOTS, n - 1)), rest = lines.slice(head.length), room = n - head.length;
    const out = []; let i = 0;
    for (let k = 0; k < room; k++) { const take = Math.ceil((rest.length - i) / (room - k)); out.push(rest.slice(i, i + take).join("/")); i += take; }
    lines = head.concat(out);
  }
  return lines.concat(Array(n - lines.length).fill(""));
}
/* a "/" between names splits them; the one in a flex date (1/20) doesn't */
const flat = lines => lines.flatMap(l => l.split(/(?<!\d)\/|\/(?!\d)/)).map(text).filter(Boolean);

/* the 3 City Shift lines: members keep the line they're on, newcomers take the open ones (highest rank first).
   Flexed away: "Blount flex to 1/14". Flexed in: added to the first line, "Keim/Blount". */
function groupLines(state, st, block, nm) {
  const home = st.S().homeShift || "B", d = block.date, kg = st.kellyGroup(d);
  const members = state.personnel.filter(p => p.name && p.shift === home && String(p.csGroup) === String(kg));
  if (!kg || !members.length) return null;
  const flex = state.vacations.filter(v => v.type === FLEX && v.status === "Approved");
  const show = p => { const f = flex.find(v => v.name === p.name && v.flexFrom === d); return nm(p.name) + (f ? ` flex to ${md(f.flexTo || f.start)}` : ""); };
  const left = [...members].sort((a, b) => String(b.rank || "").localeCompare(String(a.rank || "")) || a.name.localeCompare(b.name));
  const out = block.gLines.map(l => { const base = norm(l.split("/")[0].replace(/\s+flex\s+to\b.*$/i, "")); const i = left.findIndex(p => norm(nm(p.name)) === base); return i < 0 ? "" : show(left.splice(i, 1)[0]); });
  for (let i = 0; i < out.length && left.length; i++) if (!out[i]) out[i] = show(left.shift());
  left.forEach(p => { out[out.length - 1] += `/${show(p)}`; });
  const inn = [...new Set(flex.filter(v => v.start <= d && (v.end || v.start) >= d).map(v => v.name))].filter(n => !members.some(p => p.name === n));
  inn.forEach(n => { out[0] = out[0] ? `${out[0]}/${nm(n)}` : nm(n); });
  return out;
}

const describe = (was, now) => {
  const a = was.map(norm), b = now.map(norm);
  const add = now.filter((x, i) => !a.includes(b[i])), del = was.filter((x, i) => !b.includes(a[i]));
  return [add.length ? `Added ${add.join(", ")}` : "", del.length ? `Removed ${del.join(", ")}` : "", !add.length && !del.length ? `New order: ${now.join(", ")}` : ""].filter(Boolean).join(" · ");
};
/* every difference between the Sheet and the portal */
function plan(state, st, blocks, today) {
  const nm = shortNames(state.personnel), home = st.S().homeShift || "B", out = [], problems = [];
  for (const b of [...blocks.values()].sort((x, y) => x.date.localeCompare(y.date))) {
    if (st.shiftOn(b.date) !== home) { problems.push(`${b.date} isn't a ${home} platoon day`); continue; }
    const kg = st.kellyGroup(b.date);
    const want = layout(dayNames(st, b.date, nm), b.lines.length), was = flat(b.lines), now = flat(want);
    if (was.map(norm).join("|") !== now.map(norm).join("|")) out.push({ kind: "names", block: b, row: b.first, old: b.lines, lines: want, what: describe(was, now) });
    if (b.date < today) continue;
    if (kg && b.kg !== kg) { problems.push(`${b.date}: the Sheet says City Shift Group ${b.kg || "(blank)"}, the portal says ${kg}`); continue; }
    const g = groupLines(state, st, b, nm);
    if (g && g.map(norm).join("|") !== b.gLines.map(norm).join("|")) out.push({ kind: "group", block: b, row: b.group, old: b.gLines, lines: g, what: describe(flat(b.gLines), flat(g)) });
  }
  return { changes: out, problems, nm };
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
const cell = v => ({ userEnteredValue: v === "" ? undefined : { stringValue: String(v) } });
const rowsOf = rows => rows.map(r => ({ values: r.map(cell) }));

/* who: [{ member, by }] from the leave changes that asked for this run */
async function syncBook(state, st, { year, today, live, allowBig, who = [], fetchToken = token, call = api, now = new Date() }) {
  const book = BOOKS[year]; if (!book) return { skipped: true };
  const id = book.id, tok = await fetchToken();
  const meta = await call(tok, `${id}?fields=sheets.properties(sheetId,title,hidden)`);
  const props = meta.sheets.map(s => s.properties);
  const months = props.filter(p => !p.hidden && p.title !== LOG_TAB && p.title !== STATUS_TAB);
  const got = await call(tok, `${id}/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER&${months.map(p => "ranges=" + encodeURIComponent(`${q(p.title)}!A1:Z100`)).join("&")}`);
  const { blocks, problems } = findBlocks(months.map((p, i) => ({ title: p.title, sheetId: p.sheetId, rows: got.valueRanges[i].values || [] })), year);
  const home = st.S().homeShift || "B";
  const missing = []; for (let d = `${year}-01-01`; d <= `${year}-12-31`; d = st.addDays(d, 1)) if (st.shiftOn(d) === home && !blocks.has(d)) missing.push(d);
  const p = plan(state, st, blocks, today), changes = p.changes, days = new Set(changes.filter(c => c.kind === "names").map(c => c.block.date)).size;
  let stopped = "";
  if (!blocks.size) stopped = "No dates were found in the Sheet";
  else if (!state.personnel.length || !state.vacations.length) stopped = "The portal's Roster or leave came back empty";
  else if (live && days > MAX_DAYS && !allowBig) stopped = `${days} days would change at once (the limit is ${MAX_DAYS}). Check the portal before allowing it`;
  const write = live && !stopped, stamp = now.toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "short", timeStyle: "short" });

  /* the two extra tabs, made the first time */
  const need = [STATUS_TAB, LOG_TAB].filter(t => !props.some(x => x.title === t)), ids = Object.fromEntries(props.map(x => [x.title, x.sheetId]));
  if (need.length) {
    const r = await call(tok, `${id}:batchUpdate`, { requests: need.map(title => ({ addSheet: { properties: { title, gridProperties: { rowCount: 1000, columnCount: 6, frozenRowCount: title === LOG_TAB ? 1 : 0 } } } })) });
    r.replies.forEach(x => { ids[x.addSheet.properties.title] = x.addSheet.properties.sheetId; });
  }
  const lineName = c => c.kind === "group" ? `City Shift Group ${c.block.kg}` : "Vacation";
  const byFor = c => { const t = norm(c.what); return [...new Set(who.filter(w => w.member && w.by && t.includes(norm(p.nm(w.member)))).map(w => w.by))].join(", ") || "Not recorded"; };
  const listed = changes.map(c => [stamp, dayLabel(c.block.date), lineName(c), c.what, byFor(c)]);
  const requests = [];
  if (need.includes(LOG_TAB)) requests.push({ updateCells: { rows: rowsOf([LOG_HEAD]), fields: "userEnteredValue", start: { sheetId: ids[LOG_TAB], rowIndex: 0, columnIndex: 0 } } });
  if (write) {
    changes.forEach(c => requests.push({ updateCells: { rows: rowsOf(c.lines.map(l => [l])), fields: "userEnteredValue", start: { sheetId: c.block.sheetId, rowIndex: c.row, columnIndex: c.block.col } } }));
    if (changes.length) requests.push({ appendCells: { sheetId: ids[LOG_TAB], rows: rowsOf(listed), fields: "userEnteredValue" } });
  }
  const notes = [...problems, ...p.problems, ...(missing.length ? [`B days not in the Sheet: ${missing.join(", ")}`] : [])];
  const status = [["The portal keeps this Sheet up to date. Make changes in the portal: names typed here are replaced and don't reach the portal."],
    ["Last run", stamp], ["Mode", live ? "Live" : "Check only: nothing in the book is changed"], ["Result", stopped ? `STOPPED: ${stopped}` : write ? `${changes.length} change${changes.length === 1 ? "" : "s"} made` : `${changes.length} difference${changes.length === 1 ? "" : "s"} found`],
    ["Notes", notes.join("; ") || "None"], [""],
    ...(write ? [] : [["Shift day", "Line", "What would change"], ...listed.slice(0, 300).map(r => [r[1], r[2], r[3]])])];
  requests.push({ updateCells: { range: { sheetId: ids[STATUS_TAB] }, fields: "userEnteredValue" } },
    { updateCells: { rows: rowsOf(status), fields: "userEnteredValue", start: { sheetId: ids[STATUS_TAB], rowIndex: 0, columnIndex: 0 } } });
  await call(tok, `${id}:batchUpdate`, { requests });
  return { changes: changes.length, days, written: write, stopped, notes, list: listed.map(r => `${r[1]} · ${r[2]} · ${r[3]}`) };
}

module.exports = { syncBook, findBlocks, plan, layout, flat, BOOKS };
