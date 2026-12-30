/* TFD District 4-B · Upload vacation book (Admins, Setup tab)
   Reads the yearly District 4-B vacation book workbook (one sheet per month). Each B day is a block:
   the date, the weekday, the City Shift Group number, then 8 or more lines of names in book order
   (lines 1-6 are the vacation slots, the rest alternates; "A/B/C" on a line is read left to right),
   then the group-off names, which are skipped.
   Saving writes, for that year only:
     - config/vacbook.days[date] = names in book order (this decides slots and alternates), and
     - one Approved Vacation per run of back-to-back B days per member, tagged book:"<year>".
   Uploading the same year again replaces only what an earlier book upload made; leave entered by hand stays. */
(function(){
const VB = { plan:null };
const NAME_ROWS = 8;               // fewest lines of names under each date (6 slots + 2 alternate lines)
const pad2 = n => String(n).padStart(2, "0");

/* ---------- reading the workbook ---------- */
/* a cell that holds a date → YYYY-MM-DD (SheetJS gives local-midnight Dates; noon avoids time-zone slips) */
function isoOf(v){
  if (!(v instanceof Date) || isNaN(v)) return "";
  const d = new Date(v.getTime() + 432e5);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
const text = v => v === null || v === undefined ? "" : String(v).replace(/ /g, " ").trim();

/* sheets: [{ name, rows: [[cell, ...], ...] }] (rows as read with header:1). Returns blocks: [{ date, sheet, group, lines:[string x8 or more] }] */
function readBlocks(sheets){
  const blocks = [], blankRow = r => !(r || []).some(c => text(c));
  for (const sh of sheets){
    const rows = sh.rows || [], heads = rows.map((r, i) => i).filter(i => (rows[i] || []).some(isoOf));
    heads.forEach((ri, k) => {
      /* the group-off names are the last 3 lines of the block; every line above them is vacation (some months have more than 8) */
      let last = (k + 1 < heads.length ? heads[k + 1] : rows.length) - 1;
      while (last > ri && blankRow(rows[last])) last--;
      const count = Math.max(NAME_ROWS, last - 3 - (ri + 3) + 1);
      (rows[ri] || []).forEach((c, ci) => {
        const date = isoOf(c); if (!date) return;
        const at = n => (rows[ri + n] || [])[ci];
        const lines = []; for (let n = 3; n < 3 + count; n++) lines.push(text(at(n)));
        blocks.push({ date, sheet: sh.name, group: Number(at(2)) || null, lines });
      });
    });
  }
  return blocks.sort((a, b) => a.date.localeCompare(b.date));
}

/* ---------- matching names to the Roster ---------- */
const lastOfP = p => (p.last || String(p.name || "").trim().split(/\s+/).pop() || "").trim();
function nameIndex(people){
  const byLast = new Map(), byFull = new Map();
  for (const p of people){
    if (!p.name) continue;
    byFull.set(p.name.toLowerCase(), p);
    const l = lastOfP(p).toLowerCase();
    byLast.set(l, byLast.has(l) ? null : p);   // null = two members share the last name
  }
  const find = t => { const k = t.toLowerCase(); return byFull.get(k) || byLast.get(k) || null; };
  /* "TeelBurd": two Roster last names run together (a missing "/") */
  const split2 = t => {
    for (let i = 2; i < t.length - 1; i++){ const a = find(t.slice(0, i)), b = find(t.slice(i)); if (a && b) return [a, b]; }
    return null;
  };
  return { find, split2 };
}

/* the plan: what saving would write, plus everything to show in the preview.
   opts: { people, vacations, vacbook, settings helpers {shiftOn, kellyGroup, home}, skip:Set(names), map:{token:name|""} } */
function buildPlan(blocks, opts){
  const { people, vacations, shiftOn, kellyGroup, home } = opts;
  const skip = opts.skip || new Set(), map = opts.map || {};
  const idx = nameIndex(people), problems = [], unknown = new Map(), splits = new Map();
  const years = [...new Set(blocks.map(b => b.date.slice(0, 4)))];
  if (!blocks.length) problems.push({ kind:"error", text:"No dates were found in this workbook. It should have a sheet for each month with the B-shift dates across the top of each block." });
  if (years.length > 1) problems.push({ kind:"error", text:`The workbook has dates from more than one year (${years.join(", ")}). Upload one year's book at a time.` });
  const year = years[0] || "";
  const days = {}, perPerson = new Map();
  const seenDate = new Set();
  for (const b of blocks){
    if (seenDate.has(b.date)){ problems.push({ kind:"warn", text:`${b.date} appears twice in the workbook; the first one is used.` }); continue; }
    seenDate.add(b.date);
    if (home && shiftOn(b.date) !== home) problems.push({ kind:"warn", text:`${b.date} (${b.sheet}) isn't a ${home} platoon day.` });
    const kg = kellyGroup(b.date);
    if (b.group && kg && b.group !== kg) problems.push({ kind:"warn", text:`${b.date}: the book says City Shift Group ${b.group}, the portal says ${kg}.` });
    const order = [];
    for (const line of b.lines){
      if (!line) continue;
      for (const raw of line.split("/").map(s => s.trim()).filter(Boolean)){
        let found = [];
        const p = idx.find(raw);
        if (p) found = [p.name];
        else { const two = idx.split2(raw); if (two){ found = two.map(x => x.name); splits.set(raw, found); } }
        if (!found.length){
          /* not on the Roster: listed in the preview; the Admin picks who it is or leaves it skipped */
          const u = unknown.get(raw) || []; if (!u.includes(b.date)) u.push(b.date); unknown.set(raw, u);
          if (map[raw]) found = [map[raw]];
        }
        for (const n of found) if (!order.includes(n)) order.push(n);
      }
    }
    days[b.date] = order.filter(n => !skip.has(n));
    order.forEach(n => { if (!perPerson.has(n)) perPerson.set(n, []); perPerson.get(n).push(b.date); });
  }
  /* back-to-back B days (3 days apart) become one leave entry */
  const dn = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5;
  const step = opts.step || 3;
  const handCovered = (name, d) => vacations.some(v => v.name === name && !v.book && ["Approved","Requested"].includes(v.status) && v.start <= d && (v.end || v.start) >= d);
  const leave = [], skippedHand = [];
  for (const [name, list] of perPerson){
    if (skip.has(name)) continue;
    const ds = list.filter(d => { if (handCovered(name, d)){ skippedHand.push(`${name} ${d}`); return false; } return true; }).sort();
    let run = null;
    for (const d of ds){
      if (run && dn(d) - dn(run.end) === step){ run.end = d; run.n++; }
      else { if (run) leave.push(run); run = { name, start: d, end: d, n: 1 }; }
    }
    if (run) leave.push(run);
  }
  /* compare with what an earlier upload of this year's book made */
  const key = v => `${v.name}|${v.start}|${v.end || v.start}`;
  const earlier = vacations.filter(v => v.book === year);
  const earlierKeys = new Map(earlier.map(v => [key(v), v]));
  const newKeys = new Set(leave.map(key));
  const add = leave.filter(v => !earlierKeys.has(key(v)));
  const remove = earlier.filter(v => !newKeys.has(key(v)));
  const keep = leave.length - add.length;
  const members = [...perPerson.entries()].map(([name, ds]) => ({ name, days: ds.length, skipped: skip.has(name), onRoster: people.some(p => p.name === name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { year, days, leave, add, remove, keep, members, unknown: [...unknown.entries()], splits: [...splits.entries()], skippedHand, problems,
    alternates: Object.values(days).filter(l => l.length > (opts.maxOff || 6)).length, earlier: earlier.length };
}

/* ---------- preview ---------- */
const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
function previewHtml(plan, file){
  const P = plan, maxOff = +S().maxOff || 6;
  const errs = P.problems.filter(p => p.kind === "error");
  const unknownRows = P.unknown.map(([t, ds], i) => `<tr><td><b>${esc(t)}</b></td><td>${ds.map(d => fmtShort(d)).join(", ")}</td><td><select class="inline" data-vbmap="${esc(t)}" aria-label="Who is ${esc(t)}?"><option value="">Skip this name</option>${names().map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join("")}</select></td></tr>`).join("");
  const byMonth = {};
  Object.entries(P.days).sort().forEach(([d, l]) => { (byMonth[d.slice(5, 7)] = byMonth[d.slice(5, 7)] || []).push([d, l]); });
  const dayRow = ([d, l]) => `<div class="li"><div><div class="t">${dowOf(d)} ${fmtShort(d)}</div><div class="d">${l.length ? l.map((n, i) => `${i < maxOff ? i + 1 : "Alt " + (i - maxOff + 1)}. ${esc(n)}`).join(" · ") : "Nobody"}</div></div></div>`;
  return `<h2>Upload ${esc(P.year)} vacation book</h2>
    <div class="hint">${esc(file)} · ${Object.keys(P.days).length} B days · ${P.leave.length} leave entries for ${P.members.filter(m => !m.skipped && m.days).length} members${P.alternates ? ` · ${P.alternates} days have alternates` : ""}.
      ${P.earlier ? `This year's book was uploaded before: <b>${P.add.length}</b> new, <b>${P.remove.length}</b> to remove, ${P.keep} unchanged.` : `Nothing from a ${esc(P.year)} book is in the portal yet.`}
      Leave entered by hand isn't changed. Nothing is saved until you tap Save.</div>
    ${errs.map(p => `<div class="banner crit">${esc(p.text)}</div>`).join("")}
    ${P.unknown.length ? `<section><h3>Names not on the Roster</h3><div class="hint">Pick who each one is, or skip it. Members who are new to the district should be added to the Roster first, then upload again.</div><div class="tw"><table><thead><tr><th>In the book</th><th>Days</th><th>Who is it?</th></tr></thead><tbody>${unknownRows}</tbody></table></div></section>` : ""}
    ${P.splits.length ? `<div class="hint">${P.splits.map(([t, l]) => `"${esc(t)}" read as ${l.map(esc).join(", then ")}.`).join(" ")}</div>` : ""}
    ${P.problems.filter(p => p.kind === "warn").length ? `<section><h3>Check these</h3><div class="list">${P.problems.filter(p => p.kind === "warn").map(p => `<div class="li"><div class="d">${esc(p.text)}</div></div>`).join("")}</div></section>` : ""}
    ${P.skippedHand.length ? `<div class="hint">Already entered by hand, so not added again: ${P.skippedHand.map(esc).join(", ")}.</div>` : ""}
    <section><h3>Members</h3><div class="hint">Untick anyone whose ${esc(P.year)} book entries shouldn't be loaded (for example, someone leaving the district). The people behind them move up.</div>
      <div class="list">${P.members.map(m => `<label class="li" style="flex-direction:row;align-items:center;justify-content:flex-start;gap:10px;text-transform:none;letter-spacing:0;font-size:14px;color:var(--ink);font-weight:400"><input type="checkbox" data-vbskip="${esc(m.name)}" ${m.skipped ? "" : "checked"} style="width:auto"><span><b>${esc(m.name)}</b> · ${m.days} day${m.days === 1 ? "" : "s"}</span></label>`).join("")}</div></section>
    <section><h3>Book order by day</h3><div class="hint">Slots 1–${maxOff} are off; Alt = alternates, who work unless someone ahead of them comes off.</div>
      ${Object.keys(byMonth).sort().map(m => `<details class="co"><summary><h3>${MONTHS[+m - 1]} · ${byMonth[m].length} days</h3></summary><div class="list">${byMonth[m].map(dayRow).join("")}</div></details>`).join("")}</section>
    <div class="err" id="vbErr"></div>
    <div class="mf"><span class="hint" id="vbMsg"></span><div class="tools"><button class="btn" data-a="close">Cancel</button><button class="btn pri" data-a="vbsave"${errs.length ? " disabled" : ""}>Save ${P.add.length + P.remove.length ? `${P.add.length + P.remove.length} change${P.add.length + P.remove.length === 1 ? "" : "s"}` : "book order"}</button></div></div>`;
}

/* ---------- open, re-plan, save ---------- */
function plan(){
  VB.plan = buildPlan(VB.blocks, { people: state.personnel, vacations: state.vacations, shiftOn, kellyGroup, home: S().homeShift, maxOff: +S().maxOff || 6, skip: VB.skip, map: VB.map, step: shifts().length });
  const open = [...document.querySelectorAll("#modalRoot details.co")].map(d => d.open);
  showModal(previewHtml(VB.plan, VB.file), true);
  document.querySelectorAll("#modalRoot details.co").forEach((d, i) => { if (open[i]) d.open = true; });
  document.querySelectorAll("#modalRoot [data-vbmap]").forEach(s => { if (VB.map[s.dataset.vbmap] !== undefined) s.value = VB.map[s.dataset.vbmap]; });
}
function openBook(){
  if (typeof XLSX === "undefined"){ toast("The Excel reader didn't load. Reload the page and try again."); return; }
  const inp = document.createElement("input"); inp.type = "file"; inp.accept = ".xlsx,.xlsm,.xls";
  inp.onchange = () => {
    const f = inp.files[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      try {
        const wb = XLSX.read(new Uint8Array(r.result), { type:"array", cellDates:true });
        const hidden = new Set(((wb.Workbook || {}).Sheets || []).filter(s => s.Hidden).map(s => s.name));
        const sheets = wb.SheetNames.filter(n => !hidden.has(n)).map(n => ({ name:n, rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header:1, raw:true, defval:null }) }));
        VB.blocks = readBlocks(sheets); VB.file = f.name; VB.skip = new Set(); VB.map = {};
        plan();
      } catch(e){ console.error("vacation book", e); toast("That file couldn't be read as a vacation book workbook."); }
    };
    r.readAsArrayBuffer(f);
  };
  inp.click();
}
async function save(btn){
  const P = VB.plan; if (!P || !P.year) return;
  const err = t => { const e = $("#vbErr"); if (e) e.textContent = t; }, msg = t => { const m = $("#vbMsg"); if (m) m.textContent = t; };
  if (btn.dataset.armed !== "1"){ btn.dataset.armed = "1"; btn.textContent = "Tap again to save"; return; }
  btn.disabled = true;
  const now = Date.now(), who = { decidedBy: me.email, decidedByName: me.name || me.email, decided: today() };
  const ops = [];
  P.remove.forEach(v => ops.push(["del", FB.fs.doc(FB.db, "vacations", v.id)]));
  P.add.forEach((v, i) => { const p = state.personnel.find(x => x.name === v.name) || {};
    ops.push(["set", FB.fs.doc(FB.fs.collection(FB.db, "vacations")), { name: v.name, type: "Vacation", start: v.start, end: v.end, status: "Approved", shift: p.shift || S().homeShift || "", pid: p.id || "", note: `${P.year} vacation book`, book: P.year, added: now + i, ...who }]); });
  /* the book order for this year replaces any earlier upload's order; other years stay */
  const vb = state.vacbook || {}, days = {};
  Object.entries(vb.days || {}).forEach(([d, l]) => { if (!d.startsWith(P.year)) days[d] = l; });
  Object.assign(days, P.days);
  const books = { ...(vb.books || {}), [P.year]: { file: VB.file, uploaded: now, by: me.email, days: Object.keys(P.days).length, entries: P.leave.length } };
  try {
    for (let i = 0; i < ops.length; i += 400){
      const b = FB.fs.writeBatch(FB.db);
      ops.slice(i, i + 400).forEach(([t, ref, data]) => t === "del" ? b.delete(ref) : b.set(ref, clean(data)));
      await b.commit(); msg(`Saving… ${Math.min(i + 400, ops.length)} of ${ops.length}`);
    }
    await FB.fs.setDoc(FB.fs.doc(FB.db, "config", "vacbook"), clean({ ...vb, days, books }));
    closeModal(); toast(`${P.year} vacation book saved: ${P.add.length} added, ${P.remove.length} removed`);
    vacYear = Number(P.year); location.hash = "#vacation"; render();
  } catch(e){ console.error("vacation book save", e); btn.disabled = false; btn.dataset.armed = ""; btn.textContent = "Try again"; err(writeErr(e && e.code === "permission-denied" ? { code:"invalid_argument" } : e) + " Part of the book may have saved; uploading it again finishes the rest."); }
}
if (typeof document !== "undefined"){
document.addEventListener("click", e => {
  const el = e.target.closest("[data-a]"); if (!el) return;
  if (el.dataset.a === "vbook") openBook();
  if (el.dataset.a === "vbsave") save(el);
});
document.addEventListener("change", e => {
  const t = e.target;
  if (t.dataset && t.dataset.vbskip !== undefined){ t.checked ? VB.skip.delete(t.dataset.vbskip) : VB.skip.add(t.dataset.vbskip); plan(); }
  if (t.dataset && t.dataset.vbmap !== undefined){ VB.map[t.dataset.vbmap] = t.value; plan(); }
});
}
/* for the test harness */
if (typeof module !== "undefined") module.exports = { readBlocks, buildPlan, isoOf };
})();
