/* TFD District 4-B portal: alert sender (Cloud Functions for Firebase, 2nd gen).
   Sends phone alerts to devices members turned on in Setup → Phone alerts
   (saved at push/{email}/devices/{id}). Alert text stays short, with no personal details.

   leaveAlerts    vacations/{id}: new request → Admins; Requested → Approved/Denied → the member
   cancelAlerts   cancels/{id}:   new request → Admins; Requested → Approved/Denied → who asked and the member
   leaveReminder  every day 6 PM Central → members whose approved leave starts tomorrow

   Each alert is sent at most once: push/_log/events/{key} is created before sending, and a
   second delivery of the same event finds it and stops. Clients can't read or write push/_log. */
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { setGlobalOptions, logger } = require("firebase-functions/v2");
const admin = require("firebase-admin");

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
    await db.doc(`push/_log/events/${key}`).create({ kind, at: admin.firestore.FieldValue.serverTimestamp() });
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

/* Members are linked by name in leave records; their email is on the roster. */
async function emailForName(name) {
  if (!name) return "";
  const s = await db.collection("personnel").where("name", "==", name).limit(2).get();
  if (s.size !== 1) return "";
  return String(s.docs[0].get("email") || "").toLowerCase().trim();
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
    const r = await send([await emailForName(after.name)], `Your ${leaveWhat(after)} was ${after.status.toLowerCase()}.`, "#vacation");
    logger.info("leave-decided", r);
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
    const r = await send([after.by, await emailForName(after.name)], `Cancel request ${verdict}: ${after.name || ""} · ${what}.`, "#vacation");
    logger.info("cancel-decided", r);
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
    if (v.status !== "Approved" || v.type === "Sick" || onLeaveToday.has(v.name)) continue;
    if (!(await once(`remind-${tomorrow}-${d.id}`, "leave-remind"))) continue;
    const r = await send([await emailForName(v.name)], `Reminder: your ${leaveWhat(v)} starts tomorrow.`, "#vacation");
    n += r.sent;
  }
  logger.info("leave-remind", { date: tomorrow, candidates: starting.size, sent: n });
});

/* helpers, exposed only to the local test harness */
if (process.env.D4B_TEST) exports._t = { short, range, leaveWhat, cancelWhen, decided, isNewRequest, chicagoDate };
