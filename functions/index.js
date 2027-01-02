/* TFD District 4-B portal: alert sender (Cloud Functions for Firebase, 2nd gen).
   Sends phone alerts to devices members turned on in Setup → Phone alerts
   (saved at push/{email}/devices/{id}). Alert text stays short, with no personal details.

   leaveAlerts    vacations/{id}: new request → Admins; Requested → Approved/Denied → the member, and the other Admins
   cancelAlerts   cancels/{id}:   new request → Admins; Requested → Approved/Denied → who asked and the member, and the other Admins
   leaveReminder  every day 6 PM Central → members whose approved leave starts tomorrow
   shortStaffing / shortLeave  staffing/{id} and vacations/{id} changes for the next B shift → Admins,
                  when a company drops below its minimum (or further below) for that shift
   shortCheck     6 PM Central the evening before each B shift → Admins, if any company is short
   (same two triggers) leave approved or turned back, or a move in or out, for the next B shift →
                  that company's Captain (or its highest rank; plus the acting officer if they're off)
   messageAlerts  messages/{id} created by an Admin → every recipient: sender's name and the subject only
   leaveHistory   vacations/{id}: every change → leavehistory (who, when, what changed), shown to Admins in the portal
   attendanceCards 7:30 AM and 7:30 PM Central → fills B day boxes on the attendance card Google Sheet (attendance.js)
   attendanceNow  cardsync/run requestedAt set by an Admin (Setup → Update cards now) → the same fill, right away

   vacSheetLeave / vacSheetRoster / vacSheetDaily  an approved leave or Roster group change, and 7:30 AM and 7:30 PM → ask for a vacation Sheet update
   vacSheetRun    cardsync/vacsheet req went up → bring the vacation book Google Sheet in step with the portal (vacsheet.js)

   A member's alerts go to the email on their Roster entry, plus any sign-in (access/{email}) whose
   rosterName is that member's Roster name (for someone who signs in with a different email).

   Each alert is sent at most once: push/_log/events/{kind}_{key} is created before sending, and a
   second delivery of the same event finds it and stops. Clients can't read or write push/_log. */
const { onDocumentWritten, onDocumentCreated } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { setGlobalOptions, logger } = require("firebase-functions/v2");
const admin = require("firebase-admin");
const { makeStaffing } = require("./staffing");

admin.initializeApp();
const db = admin.firestore();
setGlobalOptions({ region: "us-central1", maxInstances: 2, memory: "256MiB", timeoutSeconds: 60 });

const PORTAL = "https://jchadmiller13.github.io/d4b-portal/";
const TZ = "America/Chicago";
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const short = s => { if (!isDate(s)) return ""; const [, m, d] = s.split("-").map(Number); return `${MON[m - 1]} ${d}`; };
const range = (a, b) => (!b || b === a ? short(a) : `${short(a)}–${short(b)}`);
const leaveType = v => {
  const t = v.type || "Vacation";
  return t === "Vacation" && (v.portion === "Day" || v.portion === "Night") ? `${t} (${v.portion})` : t;
};
const leaveWhat = v => `${leaveType(v)} ${range(v.start, v.end)}`.trim();
const cancelWhen = c => (c.scope === "all" ? range(c.start, c.end) : short(c.date));
const decided = (before, after) => !!before && before.status === "Requested" && (after.status === "Approved" || after.status === "Denied");
const isNewRequest = (before, after) => after.status === "Requested" && (!before || before.status !== "Requested");
/* a date in Tulsa time, days from now */
const chicagoDate = days => new Date(Date.now() + days * 864e5).toLocaleDateString("en-CA", { timeZone: TZ });

/* Returns true the first time a key is seen, false after that. */
async function once(key, kind) {
  try {
    /* the kind is part of the key: one database change reaches several functions with the same event id */
    await db.doc(`push/_log/events/${kind}_${key}`).create({ kind, at: admin.firestore.FieldValue.serverTimestamp() });
    return true;
  } catch (e) {
    if (e && (e.code === 6 || e.code === "already-exists")) return false;
    throw e;
  }
}

async function adminEmails() {
  const s = await db.collection("access").where("role", "==", "admin").get();
  return s.docs.map(d => d.id);
}

/* the other Admins, when one Admin decides a request: everyone with Admin access except the Admin who decided
   (all of their sign-ins) and anyone who already got the member's own alert */
async function otherAdmins(rec, already) {
  const decider = new Set([String(rec.decidedBy || "").toLowerCase(), ...(await emailsForName(rec.decidedByName))].filter(Boolean));
  const skip = new Set([...decider, ...(already || []).map(e => String(e || "").toLowerCase())]);
  return (await adminEmails()).filter(e => !skip.has(e));
}

/* Members are linked by name in leave records. Their alerts go to the email on the Roster entry
   (only when exactly one member has that name) and to any sign-in marked with rosterName = that name. */
async function emailsForName(name) {
  if (!name) return [];
  const [roster, linked] = await Promise.all([
    db.collection("personnel").where("name", "==", name).limit(2).get(),
    db.collection("access").where("rosterName", "==", name).get()
  ]);
  const out = linked.docs.map(d => d.id);
  if (roster.size === 1) out.push(String(roster.docs[0].get("email") || "").toLowerCase().trim());
  return out.filter(Boolean);
}

const DEAD_TOKEN = new Set(["messaging/registration-token-not-registered", "messaging/invalid-registration-token"]);

/* Sends one alert to every device of the given people. Removes devices whose token no longer works. */
async function send(emails, body, hash) {
  const people = [...new Set(emails.filter(Boolean).map(e => String(e).toLowerCase().trim()))];
  if (!people.length) return { devices: 0, sent: 0 };
  const snaps = await Promise.all(people.map(e => db.collection("push").doc(e).collection("devices").get()));
  const devs = snaps.flatMap(s => s.docs).filter(d => typeof d.get("token") === "string" && d.get("token"));
  if (!devs.length) return { devices: 0, sent: 0 };
  const messages = devs.map(d => ({
    token: d.get("token"),
    notification: { title: "District 4-B", body },
    webpush: { headers: { Urgency: "high", TTL: "86400" }, fcmOptions: { link: PORTAL + (hash || "") } }
  }));
  const res = await admin.messaging().sendEach(messages);
  const dead = [];
  res.responses.forEach((r, i) => {
    if (r.success) return;
    const code = r.error && r.error.code;
    logger.warn("alert not delivered", { code });
    if (DEAD_TOKEN.has(code)) dead.push(devs[i].ref);
  });
  await Promise.all(dead.map(ref => ref.delete().catch(() => {})));
  return { devices: devs.length, sent: res.successCount, removed: dead.length };
}

const snapData = s => (s && s.exists ? s.data() : null);

exports.leaveAlerts = onDocumentWritten("vacations/{id}", async event => {
  const before = snapData(event.data && event.data.before), after = snapData(event.data && event.data.after);
  if (!after) return;
  if (isNewRequest(before, after)) {
    if (!(await once(event.id, "leave-new"))) return;
    const r = await send(await adminEmails(), `New leave request: ${after.name || "a member"} · ${leaveWhat(after)}`, "#vacation");
    logger.info("leave-new", r);
  } else if (decided(before, after)) {
    if (!(await once(event.id, "leave-decided"))) return;
    const member = await emailsForName(after.name);
    const r = await send(member, `Your ${leaveWhat(after)} was ${after.status.toLowerCase()}.`, "#vacation");
    logger.info("leave-decided", r);
    const others = await otherAdmins(after, member);
    const r2 = await send(others, `${after.decidedByName || "An Admin"} ${after.status.toLowerCase()} ${after.name || "a member"}'s ${leaveWhat(after)}.`, "#vacation");
    logger.info("leave-decided-admins", r2);
  }
});

exports.cancelAlerts = onDocumentWritten("cancels/{id}", async event => {
  const before = snapData(event.data && event.data.before), after = snapData(event.data && event.data.after);
  if (!after) return;
  const what = `${after.type || "Vacation"} ${cancelWhen(after)}`;
  if (isNewRequest(before, after)) {
    if (!(await once(event.id, "cancel-new"))) return;
    const r = await send(await adminEmails(), `Cancel request: ${after.name || "a member"} · ${what}`, "#vacation");
    logger.info("cancel-new", r);
  } else if (decided(before, after)) {
    if (!(await once(event.id, "cancel-decided"))) return;
    const verdict = after.status === "Approved" ? "approved. The leave is cancelled" : "denied";
    const member = [after.by, ...(await emailsForName(after.name))];
    const r = await send(member, `Cancel request ${verdict}: ${after.name || ""} · ${what}.`, "#vacation");
    logger.info("cancel-decided", r);
    const others = await otherAdmins(after, member);
    const r2 = await send(others, `${after.decidedByName || "An Admin"} ${after.status.toLowerCase()} ${after.name || "a member"}'s cancel request · ${what}.`, "#vacation");
    logger.info("cancel-decided-admins", r2);
  }
});

exports.leaveReminder = onSchedule({ schedule: "0 18 * * *", timeZone: TZ, retryCount: 0 }, async () => {
  const today = chicagoDate(0), tomorrow = chicagoDate(1);
  const [starting, ending] = await Promise.all([
    db.collection("vacations").where("start", "==", tomorrow).get(),
    db.collection("vacations").where("end", "==", today).get()
  ]);
  /* leave that only continues tomorrow (split by a cancel, or back-to-back entries) isn't "starting" */
  const onLeaveToday = new Set(ending.docs.map(d => d.data()).filter(v => v.status === "Approved").map(v => v.name));
  let n = 0;
  for (const d of starting.docs) {
    const v = d.data();
    if (v.status !== "Approved" || v.type === "Sick" || v.type === "Injury" || onLeaveToday.has(v.name)) continue;
    if (!(await once(`remind-${tomorrow}-${d.id}`, "leave-remind"))) continue;
    const r = await send(await emailsForName(v.name), `Reminder: your ${leaveWhat(v)} starts tomorrow.`, "#vacation");
    n += r.sent;
  }
  logger.info("leave-remind", { date: tomorrow, candidates: starting.size, sent: n });
});

/* ---------- short staffing (next B shift) ---------- */
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayLabel = d => `${DOW[new Date(d + "T12:00:00Z").getUTCDay()]} ${short(d)}`;
const docs = s => s.docs.map(d => ({ id: d.id, ...d.data() }));
async function loadState() {
  const [settings, vacbook, personnel, vacations, staffing] = await Promise.all([
    db.doc("config/settings").get(), db.doc("config/vacbook").get(),
    db.collection("personnel").get(), db.collection("vacations").get(), db.collection("staffing").get()
  ]);
  return { settings: snapData(settings), vacbook: snapData(vacbook), personnel: docs(personnel), vacations: docs(vacations), staffing: docs(staffing) };
}
/* the next shift of the tracked platoon (B) after the current shift day; the shift running now doesn't count */
function nextShift(st) {
  const home = st.S().homeShift || "B", t = st.today();
  for (let i = 1; i <= 10; i++) { const d = st.addDays(t, i); if (st.shiftOn(d) === home) return d; }
  return null;
}
/* companies and shared stations below minimum on day d: { "Engine 19": 1, "Station 24": 1, ... } (how many short) */
function shortOn(st, d) {
  const out = {};
  const sf = st.staffFor(d);
  for (const s of sf.stations) {
    const min = +s.min || 0;
    if (s.name !== "No company set" && s.on < min) out[s.name] = min - s.on;
  }
  /* stations whose companies share a minimum (Station 24) */
  for (const c of sf.combos) if (c.short) out[c.name] = c.short;
  return out;
}
const shortText = m => Object.entries(m).map(([c, n]) => `${c} short ${n}`).join(", ");
/* remembers what Admins were last told for a shift, so a change alerts only when a company newly drops
   below minimum or drops further. When a company is fixed, it's forgotten (no "fixed" alert), so a
   later drop alerts again. Returns the companies to alert about. */
async function shortDelta(date, now) {
  const ref = db.doc(`push/_log/short/${date}`);
  return db.runTransaction(async tx => {
    const prev = (snapData(await tx.get(ref)) || {}).co || {};
    const worse = {};
    for (const [c, n] of Object.entries(now)) if (n > (prev[c] || 0)) worse[c] = n;
    tx.set(ref, { co: now, at: admin.firestore.FieldValue.serverTimestamp() });
    return worse;
  });
}
const touches = (x, d) => !!x && (x.date === d || (x.start && x.start <= d && (x.end || x.start) >= d));

/* ---------- company changes for the next B shift → the company's officer ----------
   Leave approved or turned back (including an alternate moving into or out of a slot) and moves in or
   out of the company. Sick, injury, overtime, detail, trade and City Shift Group don't alert.
   The effect of one change is found by working out the line-up with the changed record as it was
   before and as it is now, so nothing has to be remembered between changes. */
const NOT_LEAVE = new Set(["City Shift Group off", "Sick", "Injury", "Detail out", "Trade out", "Other leave"]);
const RANK_ORDER = { "FD-05": 0, "FD-04": 1, "FD-03": 2, "FD-02": 3, "FD-01": 4 };
const byRank = (a, b) => (RANK_ORDER[a.rank] ?? 9) - (RANK_ORDER[b.rank] ?? 9);
const realCompany = c => !!c && c !== "No company set";
function lineup(st, d) {
  const m = new Map();
  for (const r of st.staffFor(d).rows) if (!r.inbound) m.set(r.name, r);
  return m;
}
const offForLeave = r => !r.on && !NOT_LEAVE.has(r.status);
/* { "Engine 19": ["Pat Doe off (Vacation)", "Lee Roe moved in from Engine 3"], ... } */
function companyChanges(before, after) {
  const out = {};
  const add = (co, text) => { if (realCompany(co)) (out[co] = out[co] || []).push(text); };
  for (const [name, a] of after) {
    const b = before.get(name);
    if (!b) continue;
    if (b.station !== a.station) {
      add(b.station, `${name} moved out to ${a.station || "no company"}`);
      add(a.station, `${name} moved in from ${b.station || "no company"}`);
    } else if (b.on && !a.on && offForLeave(a)) {
      add(a.station, `${name} off (${a.status})`);
    } else if (!b.on && a.on && offForLeave(b)) {
      add(a.station, `${name} back on duty${a.alt ? ` (${a.status})` : ""}`);
    }
  }
  return out;
}
/* the company's Captain (FD-03) on the tracked platoon; with no Captain, its highest rank. If none of
   them is on duty with that company that shift (off, or moved), the highest-ranked member on duty
   there too, as acting officer. */
function officersFor(state, home, company, rows) {
  const members = state.personnel.filter(p => p.shift === home && p.station === company).sort(byRank);
  const captains = members.filter(p => p.rank === "FD-03");
  const names = (captains.length ? captains : members.slice(0, 1)).map(p => p.name);
  const here = n => { const r = rows.get(n); return !!r && r.on && r.station === company; };
  if (!names.some(here)) {
    const acting = [...rows.values()].filter(r => r.station === company && r.on).sort(byRank)[0];
    if (acting) names.push(acting.name);
  }
  return [...new Set(names)];
}
async function companyAlerts(event, coll, target, state, st) {
  const id = event.params && event.params.id;
  const beforeDoc = snapData(event.data && event.data.before);
  if (!id) return;
  const was = { ...state, [coll]: state[coll].filter(x => x.id !== id).concat(beforeDoc ? [{ id, ...beforeDoc }] : []) };
  const after = lineup(st, target), changes = companyChanges(lineup(makeStaffing(was), target), after);
  if (!Object.keys(changes).length || !(await once(event.id, "company-change"))) return;
  const home = st.S().homeShift || "B";
  for (const [company, list] of Object.entries(changes)) {
    const officers = officersFor(state, home, company, after);
    const emails = (await Promise.all(officers.map(emailsForName))).flat();
    const r = await send(emails, `${company} · ${dayLabel(target)}: ${list.join("; ")}.`, "#staffing");
    logger.info("company-change", { date: target, changes: list.length, ...r });
  }
}

async function shortAlerts(event, target, st) {
  if (!(await once(event.id, "short-change"))) return;
  const worse = await shortDelta(target, shortOn(st, target));
  if (!Object.keys(worse).length) return;
  const r = await send(await adminEmails(), `Short for next B shift (${dayLabel(target)}): ${shortText(worse)}.`, "#staffing");
  logger.info("short-change", { date: target, companies: Object.keys(worse).length, ...r });
}
/* a staffing change or a leave change: if it touches the next B shift, check short staffing (Admins)
   and company changes (the company's officer) */
const afterChange = coll => async event => {
  const before = snapData(event.data && event.data.before), after = snapData(event.data && event.data.after);
  const st0 = makeStaffing({ settings: snapData(await db.doc("config/settings").get()), vacbook: null, personnel: [], vacations: [], staffing: [] });
  const target = nextShift(st0);
  if (!target || !(touches(before, target) || touches(after, target))) return;
  const state = await loadState(), st = makeStaffing(state);
  await shortAlerts(event, target, st);
  await companyAlerts(event, coll, target, state, st);
};
const SHORT_OPTS = { maxInstances: 1 };
exports.shortStaffing = onDocumentWritten({ document: "staffing/{id}", ...SHORT_OPTS }, afterChange("staffing"));
exports.shortLeave = onDocumentWritten({ document: "vacations/{id}", ...SHORT_OPTS }, afterChange("vacations"));

exports.shortCheck = onSchedule({ schedule: "0 18 * * *", timeZone: TZ, retryCount: 0 }, async () => {
  const st = makeStaffing(await loadState());
  const target = nextShift(st);
  /* only the evening before the shift */
  if (!target || st.addDays(st.today(), 1) !== target) return;
  const now = shortOn(st, target);
  await shortDelta(target, now);
  if (!Object.keys(now).length || !(await once(`shortcheck-${target}`, "short-check"))) return;
  const r = await send(await adminEmails(), `6 PM check, next B shift (${dayLabel(target)}): ${shortText(now)}.`, "#staffing");
  logger.info("short-check", { date: target, companies: Object.keys(now).length, ...r });
});

/* ---------- messages from Admins ----------
   The alert shows only who sent it and the subject; the message itself is read in the portal. */
const clip = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const messageText = m => `${clip(m.fromName || "District 4-B", 40)}: ${clip(m.subject || "New message", 100)}`;
exports.messageAlerts = onDocumentCreated("messages/{id}", async event => {
  const m = event.data && event.data.data();
  if (!m || !Array.isArray(m.recipients) || !m.recipients.length) return;
  if (!(await once(event.id, "message"))) return;
  const r = await send(m.recipients, messageText(m), "#messages");
  logger.info("message", { recipients: m.recipients.length, ...r });
});

/* helpers, exposed only to the local test harness */
/* leave change history: every add, edit, approval, denial, withdrawal or deletion of leave → leavehistory/{event id}
   (the event id makes a repeated delivery overwrite the same record). Who did it comes from the editedBy stamp the
   portal puts on each leave write; a write that didn't carry a fresh stamp (a file load) shows "not recorded". */
const LEAVE_FIELDS = ["name", "type", "portion", "start", "end", "status", "note", "shift", "flexFrom", "flexTo", "outsideSlots"];
const val = (d, k) => (d && d[k] != null ? d[k] : "");
function historyEntry(before, after, leaveId, at) {
  const changes = LEAVE_FIELDS.filter(k => String(val(before, k)) !== String(val(after, k))).map(k => ({ field: k, from: val(before, k), to: val(after, k) }));
  if (before && after && !changes.length) return null;   /* only the stamp or other bookkeeping changed */
  let by = "", byName = "";
  if (after && after.editedAt && after.editedAt !== val(before, "editedAt")) { by = after.editedBy || ""; byName = after.editedByName || ""; }
  else if (!after && before && before.editedAt && at - before.editedAt < 120e3) { by = before.editedBy || ""; byName = before.editedByName || ""; }
  /* a member withdrawing their own pending request can't stamp it first; only they (or an Admin or Captain, who can stamp) can delete it */
  else if (!after && before && before.status === "Requested") byName = before.name || "";
  const action = !before ? (after.status === "Requested" ? "Requested" : `Added (${after.status || "no status"})`)
    : !after ? (before.status === "Requested" ? "Withdrawn" : "Deleted")
    : before.status !== after.status ? (after.status === "Approved" || after.status === "Denied" ? after.status : `Status ${before.status || "(blank)"} → ${after.status || "(blank)"}`)
    : "Edited";
  const pick = d => (d ? Object.fromEntries(LEAVE_FIELDS.filter(k => d[k] != null && d[k] !== "").map(k => [k, d[k]])) : null);
  const d = after || before;
  return { leaveId, at, by, byName, action, member: d.name || "", summary: leaveWhat(d), changes, before: pick(before), after: pick(after) };
}
exports.leaveHistory = onDocumentWritten("vacations/{id}", async event => {
  const before = snapData(event.data && event.data.before), after = snapData(event.data && event.data.after);
  const at = Date.parse(event.time) || Date.now();
  const h = historyEntry(before, after, event.params.id, at);
  if (h) await db.doc(`leavehistory/${event.id}`).set(h);
});

/* attendance cards: at 7:30 AM and 7:30 PM Central, and when an Admin taps "Update cards now" (writes
   cardsync/run.requestedAt), fill B day boxes on the Google Sheet cards (see attendance.js). The result is
   written back to cardsync/run (doneAt, message, error) for the Setup panel. */
const { syncCards, CARDS, cardsFor } = require("./attendance");
async function runCards(source) {
  let out;
  try {
    const state = await loadState();
    state.assignments = docs(await db.collection("assignments").get());
    const st = makeStaffing(state), through = st.today(), year = +through.slice(0, 4);
    const r = await syncCards(state, st, { year, through });
    const first = Object.keys(CARDS).map(Number).filter(y => y > year).sort()[0], card = cardsFor(year);
    out = { doneAt: Date.now(), source, error: "",
      message: r.skipped ? (card && card.from ? `Nothing to fill yet: the ${year} cards fill from ${card.from}` : first ? `Nothing to fill yet: the ${first} cards start with the first B shift of ${first}` : `No attendance card Sheet is set up for ${year}`)
        : r.filled === false ? `Balances updated for ${r.balances ? r.balances.size : 0}; the ${year} cards fill from ${card.from}` : `${r.boxes} day box${r.boxes === 1 ? "" : "es"} changed${r.missing.length ? ` · no card for ${r.missing.join(", ")}` : ""}${r.balances ? ` · balances updated for ${r.balances.size}` : ""}` };
    /* each member's balances from their card → balances/{personnel id}; readable only by that member and Admins */
    if (r.balances) {
      const asOf = Date.now();
      await Promise.all([...r.balances].map(([name, b]) => { const p = state.personnel.find(x => x.name === name);
        return p ? db.doc(`balances/${p.id}`).set({ name, year, ...b, asOf }) : null; }));
    }
    logger.info("attendance-cards", { source, cards: r.cards, boxes: r.boxes, missing: r.missing, balances: r.balances ? r.balances.size : 0, skipped: !!r.skipped });
  } catch (e) {
    out = { doneAt: Date.now(), source, message: "", error: `Update failed: ${String(e && e.message || e).slice(0, 200)}` };
    logger.error("attendance-cards", { source, error: String(e && e.message || e) });
  }
  await db.doc("cardsync/run").set(out, { merge: true });
  return out;
}
exports.attendanceCards = onSchedule({ schedule: "30 7,19 * * *", timeZone: TZ, retryCount: 0, timeoutSeconds: 120 }, async () => { await runCards("schedule"); });
exports.attendanceNow = onDocumentWritten({ document: "cardsync/{id}", maxInstances: 1, timeoutSeconds: 120 }, async event => {
  const before = snapData(event.data && event.data.before) || {}, after = snapData(event.data && event.data.after);
  /* only a new request on cardsync/run; the function's own write back (doneAt) changes nothing here */
  if (event.params.id !== "run" || !after || !after.requestedAt || after.requestedAt === before.requestedAt) return;
  if (!(await once(event.id, "cards-now"))) return;
  await runCards("button");
});

/* vacation book Sheet: every reason to update it adds 1 to cardsync/vacsheet.req, and vacSheetRun does the work one run
   at a time. A run covers every request made before it started, so a burst of changes doesn't cause a run for each. */
const { syncBook, BOOKS } = require("./vacsheet");
const VS = () => db.doc("cardsync/vacsheet");
const askVacSheet = who => VS().set({ req: admin.firestore.FieldValue.increment(1), ...(who ? { who: admin.firestore.FieldValue.arrayUnion(who) } : {}) }, { merge: true });
const inBook = v => !!v && v.status === "Approved" && Object.keys(BOOKS).some(y => [v.start, v.end, v.flexFrom].some(d => String(d || "").startsWith(y)) || (v.start < `${y}-01-01` && (v.end || "") > `${y}-12-31`));
exports.vacSheetLeave = onDocumentWritten("vacations/{id}", async event => {
  const before = snapData(event.data && event.data.before), after = snapData(event.data && event.data.after);
  if (!inBook(before) && !inBook(after)) return;
  const h = historyEntry(before, after, event.params.id, Date.parse(event.time) || Date.now());
  if (h) await askVacSheet(h.byName || h.by ? { member: h.member, by: h.byName || h.by } : null);
});
exports.vacSheetRoster = onDocumentWritten("personnel/{id}", async event => {
  const before = snapData(event.data && event.data.before), after = snapData(event.data && event.data.after);
  if (["name", "shift", "csGroup", "slotExempt"].some(k => String(val(before, k)) !== String(val(after, k)))) await askVacSheet(null);
});
exports.vacSheetDaily = onSchedule({ schedule: "30 7,19 * * *", timeZone: TZ, retryCount: 0 }, async () => { await askVacSheet(null); });
exports.vacSheetRun = onDocumentWritten({ document: "cardsync/{id}", maxInstances: 1, concurrency: 1, timeoutSeconds: 120 }, async event => {
  const before = snapData(event.data && event.data.before) || {}, after = snapData(event.data && event.data.after);
  if (event.params.id !== "vacsheet" || !after || !after.req || after.req === before.req) return;
  const job = await db.runTransaction(async tx => {
    const cur = snapData(await tx.get(VS())) || {};
    if ((cur.handled || 0) >= after.req) return null;   /* a run that started after this request already covered it */
    tx.set(VS(), { handled: cur.req, who: [], allowBig: false }, { merge: true });
    return cur;
  });
  if (!job) return;
  let out;
  try {
    const state = await loadState(), st = makeStaffing(state), today = st.today(), results = [];
    for (const year of Object.keys(BOOKS).map(Number).filter(y => y >= +today.slice(0, 4))) {
      const r = await syncBook(state, st, { year, today, live: job.mode === "live", allowBig: job.allowBig === true, who: job.who || [] });
      results.push({ year, ...r, list: (r.list || []).slice(0, 100) });
      logger.info("vacation-sheet", { year, changes: r.changes, written: r.written, stopped: r.stopped });
    }
    out = { doneAt: Date.now(), error: results.map(r => r.stopped).filter(Boolean).join("; "), results };
  } catch (e) {
    out = { doneAt: Date.now(), error: `Update failed: ${String(e && e.message || e).slice(0, 200)}` };
    logger.error("vacation-sheet", { error: String(e && e.message || e) });
  }
  await VS().set(out, { merge: true });
});
/* T2 hours: every evening at 9:15 PM Central, and when an Admin taps Setup → Update T2 hours now (writes
   cardsync/t2.requestedAt), read the "ISO T2 Hours <year>" Google Sheet and save each B member's T2 hours and the
   target to date on their personnel record (see t2hours.js). Only changed records are written. The result goes to
   cardsync/t2 (doneAt, message, error, lists of names that didn't match) for the Setup panel. */
const { readT2 } = require("./t2hours");
const T2_KEYS = ["t2", "t2Target", "t2AsOf", "t2Need", "t2Src"];
async function runT2(source) {
  let out;
  try {
    const personnel = docs(await db.collection("personnel").get());
    const settings = snapData(await db.doc("config/settings").get()) || {};
    const home = settings.homeShift || "B", people = personnel.filter(p => p.name && (p.shift || "") === home);
    const today = chicagoDate(0), r = await readT2(people, { today });
    if (r.skipped) out = { doneAt: Date.now(), source, error: "", message: `No T2 Sheet is set up for ${r.year}`, notOnPortal: [], notOnSheet: [], bad: [] };
    else {
      const changed = people.filter(p => r.updates.has(p.id) && T2_KEYS.some(k => String(p[k] ?? "") !== String(r.updates.get(p.id)[k] ?? "")));
      for (let i = 0; i < changed.length; i += 400) {
        const b = db.batch();
        changed.slice(i, i + 400).forEach(p => b.set(db.doc(`personnel/${p.id}`), r.updates.get(p.id), { merge: true }));
        await b.commit();
      }
      const extra = [r.notOnPortal.length ? `not on the Roster: ${r.notOnPortal.join(", ")}` : "", r.notOnSheet.length ? `not on the Sheet: ${r.notOnSheet.join(", ")}` : "", r.bad.length ? `hours not a number: ${r.bad.join(", ")}` : ""].filter(Boolean);
      out = { doneAt: Date.now(), source, error: "", updated: changed.length, matched: r.updates.size, target: r.target, asOf: r.asOf,
        notOnPortal: r.notOnPortal, notOnSheet: r.notOnSheet, bad: r.bad,
        message: `${r.updates.size} members read, ${changed.length} changed · target ${r.target} by ${r.asOf || "Jan 31"}${extra.length ? ` · ${extra.join(" · ")}` : ""}` };
    }
    logger.info("t2-hours", { source, matched: out.matched, updated: out.updated, notOnPortal: out.notOnPortal, notOnSheet: out.notOnSheet });
  } catch (e) {
    out = { doneAt: Date.now(), source, message: "", error: `T2 update failed: ${String(e && e.message || e).slice(0, 200)}` };
    logger.error("t2-hours", { source, error: String(e && e.message || e) });
  }
  await db.doc("cardsync/t2").set(out, { merge: true });
  return out;
}
exports.t2Daily = onSchedule({ schedule: "15 21 * * *", timeZone: TZ, retryCount: 0 }, async () => { await runT2("schedule"); });
exports.t2Now = onDocumentWritten({ document: "cardsync/{id}", maxInstances: 1 }, async event => {
  const before = snapData(event.data && event.data.before) || {}, after = snapData(event.data && event.data.after);
  /* only a new request on cardsync/t2; the function's own write back (doneAt) changes nothing here */
  if (event.params.id !== "t2" || !after || !after.requestedAt || after.requestedAt === before.requestedAt) return;
  if (!(await once(event.id, "t2-now"))) return;
  await runT2("button");
});

if (process.env.D4B_TEST) exports._t = { historyEntry, messageText, companyChanges, officersFor, nextShift, shortOn, dayLabel, short, range, leaveWhat, cancelWhen, decided, isNewRequest, chicagoDate };
