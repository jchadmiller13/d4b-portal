/* TFD District 4-B portal: staffing math for the alert sender.
   GENERATED from index.html (DEFAULTS through leaveLabel, plus unitOf and the date helpers), copied unchanged,
   so the server counts on-duty members exactly like the Daily Staffing tab. If staffFor or leaveOrder
   change in index.html, regenerate this file. */
function makeStaffing(state) {
const pad = n => String(n).padStart(2, "0");
const isoLocal = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const today = () => { const t = new Date(Date.now() - 7*36e5); try { const s = t.toLocaleDateString("en-CA", { timeZone:"America/Chicago" }); if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; } catch(e){} return isoLocal(t); };
const dnum = s => { const [y,m,d] = String(s).split("-").map(Number); return Date.UTC(y, m-1, d) / 864e5; };
const fromNum = n => { const t = new Date(n * 864e5); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth()+1)}-${pad(t.getUTCDate())}`; };
const addDays = (s, n) => fromNum(dnum(s) + n);
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s||""));
const DEFAULTS = { battalion:"TFD District 4-B", shifts:["A","B","C"], shiftAnchor: today(), stations:[], combos:[], maxOff:3, homeShift:"", kelly:null, reqMonths:{ physical:12, pat:12, hazmat:12, refresher:12 } };
const S = () => { const o = { ...DEFAULTS, ...(state.settings || {}) }; o.reqMonths = { ...DEFAULTS.reqMonths, ...(o.reqMonths||{}) }; return o; };
const shifts = () => S().shifts.length ? S().shifts : ["A","B","C"];
const stationNames = () => S().stations.map(s => s.name);
const lastOf = p => (p.last || String(p.name||"").trim().split(/\s+/).pop() || "").trim();
const names = () => state.personnel.filter(p => p.name).sort((a,b) => lastOf(a).localeCompare(lastOf(b), undefined, {sensitivity:"base"}) || a.name.localeCompare(b.name)).map(p => p.name);
const person = n => state.personnel.find(p => p.name === n);
function shiftOn(d){
  const sh = shifts(), a = S().shiftAnchor;
  if (!isDate(a) || !isDate(d)) return sh[0];
  const k = (((dnum(d) - dnum(a)) % sh.length) + sh.length) % sh.length;
  return sh[k];
}

/* Kelly day: on the anchor's shift, C/S groups take turns being off, one group per shift worked */
function kellyGroup(d){
  const k = S().kelly; if (!k || !isDate(k.anchor) || !isDate(d) || !(+k.groups)) return null;
  const n = shifts().length, diff = dnum(d) - dnum(k.anchor);
  if (((diff % n) + n) % n) return null;
  const g = +k.groups, idx = diff / n;
  return ((((+k.start||1) - 1 + idx) % g) + g) % g + 1;
}
/* City Shift Group cycle: groups 1 to N (14) in order, one per shift of the tracked platoon. A cycle runs from group 1 to group N.
   kellyIndex counts groups from the start of cycle 0 (null on days the platoon doesn't work) */
function kellyIndex(d){
  const k = S().kelly; if (!k || !isDate(k.anchor) || !isDate(d) || !(+k.groups)) return null;
  const n = shifts().length, diff = dnum(d) - dnum(k.anchor);
  if (((diff % n) + n) % n) return null;
  return (+k.start||1) - 1 + diff / n;
}
const kellyCycle = d => { const i = kellyIndex(d); return i === null ? null : Math.floor(i / +S().kelly.groups); };
/* the day group g is off in cycle c */
const groupDayIn = (c, g) => { const k = S().kelly, n = shifts().length; return addDays(k.anchor, (c * +k.groups + (+g - 1) - ((+k.start||1) - 1)) * n); };
/* City Shift Group flex: the member works their own group day (flexFrom) and is off on another day of the same cycle (start = end = flexTo) */
const FLEX = "City Shift Group flex";
const CS_MAX = 4;   /* most members off for City Shift on any one day */
const isFlexLeave = v => v.type === FLEX;
const flexAway = d => state.vacations.filter(v => isFlexLeave(v) && v.status === "Approved" && v.flexFrom === d);
/* who is off for City Shift on day d: the group that's off (on that day's platoon) minus anyone who flexed away, plus approved flex-ins */
function csOff(d){
  const sh = shiftOn(d), kg = kellyGroup(d), away = new Set(flexAway(d).map(v => v.name));
  const group = kg ? state.personnel.filter(p => p.shift === sh && String(p.csGroup) === String(kg) && !away.has(p.name)).map(p => p.name) : [];
  const flexIn = [...new Set(state.vacations.filter(v => isFlexLeave(v) && v.status === "Approved" && v.start <= d && (v.end || v.start) >= d).map(v => v.name))].filter(n => !group.includes(n));
  return { kg, group, flexIn, away: [...away], count: group.length + flexIn.length };
}
/* the next day the district works (today if it's on duty) */
function homeDate(){
  const h = S().homeShift, t = today(); if (!h) return t;
  for (let i = 0; i < 10; i++){ const d = addDays(t, i); if (shiftOn(d) === h) return d; }
  return t;
}
const stepDays = () => S().homeShift ? shifts().length : 1;
/* +1 adds someone to the day's roster, -1 takes them off */
/* Log staffing change: someone not on the Roster; their name is typed in the Note box */
const OTHER = "Other member";
const KINDS = { "Temporary move":0, "Overtime":1, "Detail in":1, "Trade in":1, "Sick":-1, "Injury":-1, "Detail out":-1, "Trade out":-1, "Other leave":-1 };

/* Duty exchange: the member working in their place, read from the note ("Woodard", "Katarina Perez",
   "Duty Exchange with Holsapple for 24 hrs", "Willcox d/x Wright"). "" when no name can be read. */
function dxName(note){
  const t = String(note || "").trim(); if (!t) return "";
  const k = t.match(/(?:^|\s)(?:with|w\/|d\/x)\s+(.*)$/i);
  if (k){ const n = k[1].match(/^([A-Z][A-Za-z'.-]+(?:\s+[A-Z][A-Za-z'.-]+)?)/); if (n) return n[1]; }
  return t.split(/\s+/).length <= 3 && !/\d/.test(t) ? t : "";
}
function staffFor(d){
  const sh = shiftOn(d);
  const off = new Map(), kg = kellyGroup(d);
  const flexWork = new Set(flexAway(d).map(v => v.name));
  if (kg) state.personnel.filter(p => p.shift === sh && String(p.csGroup) === String(kg) && !flexWork.has(p.name)).forEach(p => off.set(p.name, { why:"City Shift Group off", src:"kelly" }));
  const lo = leaveOrder(d), altOf = new Map();
  lo.alt.forEach((v,i) => altOf.set(v.name, i+1));
  lo.off.concat(lo.extra, lo.flex, lo.other).forEach(v => off.set(v.name, { why: leaveLabel(v), src:"vac", note: v.note || "" }));
  const ex = state.staffing.filter(x => x.date === d);
  ex.filter(x => KINDS[x.kind] < 0).forEach(x => off.set(x.name, { why: x.kind, src:"ex", id:x.id, note: x.note || "" }));
  const rows = [];
  const moves = new Map(ex.filter(x => x.kind === "Temporary move" && x.station).map(x => [x.name, x]));
  state.personnel.filter(p => p.shift === sh).forEach(p => {
    const o = off.get(p.name), mv = moves.get(p.name);
    rows.push({ name:p.name, rank:p.rank, station: mv ? mv.station : p.station, unit: mv ? (mv.unit || unitOf(mv.station)) : p.unit, position:p.position, moved: mv ? p.station : null, mvId: mv && mv.id, note: (o && o.note) || "", status:o ? o.why : altOf.has(p.name) ? `Alternate ${altOf.get(p.name)}` : flexWork.has(p.name) ? "Flex · working group day" : "On duty", on:!o, alt:altOf.has(p.name) && !o, exId:o && o.id });
  });
  ex.filter(x => KINDS[x.kind] > 0).forEach(x => {
    const p = person(x.name) || {};
    rows.push({ name: x.name === OTHER && x.note ? x.note : x.name, rank:p.rank||"", station:x.station||p.station, unit:x.unit||p.unit, position:x.position||p.position||"", status:x.kind, on:true, inbound:true, exId:x.id });
  });
  lo.other.filter(v => v.type === "Duty exchange").forEach(v => {
    const who = dxName(v.note), m = rows.find(r => r.name === v.name); if (!who || !m) return;
    const p = person(who) || {};
    rows.push({ name:who, rank:p.rank||"", station:m.station, unit:m.unit, position:m.position||"", status:`Duty exchange for ${v.name}`, on:true, inbound:true, dx:true, dxFor:v.name, note:v.note||"" });
  });
  const st = S().stations.map(s => { const r = rows.filter(x => x.station === s.name); return { ...s, rows:r, on:r.filter(x=>x.on).length }; });
  const stray = rows.filter(r => !stationNames().includes(r.station));
  if (stray.length) st.push({ name:"No company set", min:0, rows:stray, on:stray.filter(x=>x.on).length });
  const order = { "FD-05":0, "FD-04":1, "FD-03":2, "FD-02":3, "FD-01":4 };
  st.forEach(s => s.rows.sort((a,b) => (a.unit||"").localeCompare(b.unit||"") || (order[a.rank]??9)-(order[b.rank]??9)));
  /* companies that share a minimum (Station 24: Engine 24 and Ladder 24 need 7 between them). short = members still needed
     once each company is at its own minimum, so a company's shortage and its station's shortage add up and never count twice */
  const combos = (S().combos || []).map(c => { const cs = st.filter(s => c.companies.includes(s.name)), sum = f => cs.reduce((a,s) => a + f(s), 0), m = s => +s.min||0;
    return { ...c, on:sum(s => s.on), short:Math.max(0, c.min - sum(s => Math.max(s.on, m(s)))), extra:Math.max(0, c.min - sum(m)) }; });
  return { shift:sh, kg, rows, stations:st, onDuty:rows.filter(r=>r.on).length, minTotal:S().stations.reduce((a,s)=>a+(+s.min||0),0) + combos.reduce((a,c)=>a+c.extra,0), combos };
}

/* Approved leave on a day, in vacation-book order: the first maxOff are off, the rest are alternates */
function leaveOrder(d){
  const sh = shiftOn(d), book = ((state.vacbook || {}).days || {})[d] || [];
  const cover = v => v.start <= d && (v.end || v.start) >= d && ((v.shift || (person(v.name)||{}).shift || sh) === sh);
  const rank = v => { const i = book.indexOf(v.name); return i >= 0 ? i : 1e4 + (+v.added || 0) / 1e13; };
  /* a member out sick or injured (approved Sick or Injury leave, or Sick or Injury logged on Daily Staffing that day) comes off the vacation schedule:
     their other leave that day is set aside, so they free their slot and the next alternate moves up */
  const OUT = ["Sick","Injury"];
  const injured = new Set(state.vacations.filter(v => v.status === "Approved" && OUT.includes(v.type) && cover(v)).map(v => v.name));
  state.staffing.forEach(x => { if (x.date === d && OUT.includes(x.kind)) injured.add(x.name); });
  const seen = new Set(), list = [];
  state.vacations.filter(v => v.status === "Approved" && cover(v) && (!injured.has(v.name) || OUT.includes(v.type))).sort((a,b) => rank(a) - rank(b)).forEach(v => { if (!seen.has(v.name)){ seen.add(v.name); list.push(v); } });
  /* outside the daily slots: the member is always exempt, or this leave was scheduled in another district */
  const exempt = v => v.outsideSlots === "Yes" || (person(v.name) || {}).slotExempt === "Yes";
  /* approved City Shift Group flex: off the line-up, but not in a vacation slot */
  const isFlex = v => v.type === "City Shift Group flex";
  /* Sick, Injury, Duty exchange, Admin Duty and Authorized Leave: off their company, listed under Other changes, never in a vacation slot */
  const isOther = v => NON_SLOT.includes(v.type);
  const flex = list.filter(isFlex), other = list.filter(isOther), rest = list.filter(v => !isFlex(v) && !isOther(v));
  const extra = rest.filter(exempt), slotted = rest.filter(v => !exempt(v));
  /* vacation slots: a Full vacation takes a whole slot; a Day and a Night share one. Up to maxOff people off on days and up to maxOff on nights */
  const max = +S().maxOff || Infinity, off = [], alt = [], slot = new Map(), dayOpen = [], nightOpen = [];
  let used = 0;
  for (const v of slotted){
    const p = (v.type || "Vacation") === "Vacation" ? v.portion : "", needD = p !== "Night", needN = p !== "Day";
    if (needD && needN){ if (used < max){ slot.set(v, ++used); off.push(v); } else alt.push(v); continue; }
    const open = needD ? dayOpen : nightOpen, pair = needD ? nightOpen : dayOpen;
    if (open.length){ slot.set(v, open.shift()); off.push(v); }
    else if (used < max){ slot.set(v, ++used); pair.push(used); off.push(v); }
    else alt.push(v);
  }
  return { off, used, slot, extra, flex, other, alt, req: state.vacations.filter(v => v.status === "Requested" && cover(v)) };
}
const NON_SLOT = ["Sick","Injury","Duty exchange","Admin Duty","Authorized Leave"];
/* leave type for display, with Day or Night added to a part-shift vacation */
const leaveLabel = v => { const t = v.type || "Vacation"; return t === "Vacation" && (v.portion === "Day" || v.portion === "Night") ? `${t} (${v.portion})` : t; };
const unitOf = co => (state.personnel.find(p => p.station === co) || {}).unit || "";
  return { S, shiftOn, kellyGroup, homeDate, staffFor, leaveOrder, today, addDays };
}
module.exports = { makeStaffing };
