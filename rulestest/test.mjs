import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { readFileSync } from "fs";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, runTransaction, writeBatch, setLogLevel, collection, getDocs } from "firebase/firestore";
setLogLevel("silent");
const env = await initializeTestEnvironment({ projectId: "demo-d4b", firestore: { rules: readFileSync("firestore.rules", "utf8"), host: "127.0.0.1", port: 8085 } });
const who = (e, v = true) => env.authenticatedContext(e, { email: e, email_verified: v }).firestore();
const H = who("harper@x.org"), B = who("bowman@x.org"), V = who("ff@x.org"), A = who("chad@x.org"), U = who("out@x.org"), N = who("harper@x.org", false);
const sess = { h: "dt20270523", h2: "dt20271023", b: "dt20270502" };
const lead = { dt20270523: "Jeff Harper", dt20271023: "Jeff Harper", dt20270502: "Brody Bowman" };
const date = s => `${s.slice(2,6)}-${s.slice(6,8)}-${s.slice(8)}`;
async function seed(){
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
    await setDoc(doc(d, "access/harper@x.org"), { role: "editor", name: "Jeff Harper", station: "Engine 19" });
    await setDoc(doc(d, "access/bowman@x.org"), { role: "editor", name: "Brody Bowman", station: "Engine 16" });
    await setDoc(doc(d, "access/ff@x.org"), { role: "viewer", name: "Fire Fighter", station: "Engine 16" });
    await setDoc(doc(d, "access/chad@x.org"), { role: "admin", name: "Chad Miller", rosterName: "Jeremy Miller" });
    for (const s in lead) for (const h of ["am", "pm"]) await setDoc(doc(d, "training/" + s + h), { title: "District training: Topic to be chosen", date: date(s), time: h === "am" ? "08:00" : "13:00", category: "Other", hours: 4, location: "", instructor: lead[s], audience: "x", status: "Scheduled", notes: "", program: "2027", half: h, lead: lead[s], topic: "", topicStatus: "Open", added: 1 });
    await setDoc(doc(d, "training/plain"), { title: "Physical", date: "2027-01-05", status: "Scheduled" });
    await setDoc(doc(d, "config/trainingTopics"), { items: [] });
  });
}
/* the same steps training.js takes */
const save = (db, s, id, st, over = {}, pickOver = {}, email = "harper@x.org") => runTransaction(db, async tx => {
  const r = ["am", "pm"].map(h => doc(db, "training", s + h)), n = []; for (const x of r) n.push(await tx.get(x));
  const p = id ? doc(db, "topicpicks", id) : null; if (p) await tx.get(p);
  r.forEach(x => tx.update(x, { title: "District training: " + (id || "none"), category: "Safety", location: "Training Center", topicId: id, topic: id, topicStatus: st, topicBy: "me", topicAt: 2, ...over }));
  if (st === "Confirmed" && pickOver !== null) tx.set(p, { sess: s, day: n[0].data().date, lead: n[0].data().lead, at: 2, by: email, ...pickOver });
});
const reopen = (db, s) => runTransaction(db, async tx => { const r = ["am", "pm"].map(h => doc(db, "training", s + h)), n = []; for (const x of r) n.push(await tx.get(x)); const p = doc(db, "topicpicks", n[0].data().topicId); await tx.get(p); r.forEach(x => tx.update(x, { topicStatus: "Chosen", topicBy: "me", topicAt: 3 })); tx.delete(p); });
let bad = 0, count = 0;
async function t(name, want, fn, pre){
  await seed(); if (pre) await pre(); let got = "allow", why = "";
  try { await fn(); } catch (e) { got = e.code === "permission-denied" ? "deny" : "error"; why = e.code + " " + String(e.message).slice(0, 160); }
  const good = got === want; count++; if (!good) bad++; console.log(`${good ? "ok  " : "FAIL"} ${name} (${want})${good ? "" : " got " + got + " " + why}`);
}
const conf = () => save(H, sess.h, "ladders", "Confirmed");
await t("Captain saves a draft on his day", "allow", () => save(H, sess.h, "ladders", "Chosen"));
await t("Captain clears his draft", "allow", () => save(H, sess.h, "", "Open"), () => save(H, sess.h, "ladders", "Chosen"));
await t("Captain confirms on his day", "allow", conf);
await t("Captain confirms after a draft", "allow", conf, () => save(H, sess.h, "ladders", "Chosen"));
await t("Captain confirms a second day, new topic", "allow", () => save(H, sess.h2, "ropes", "Confirmed"), conf);
await t("Second Captain confirms another topic", "allow", () => save(B, sess.b, "ropes", "Confirmed", {}, {}, "bowman@x.org"), conf);
await t("Two Captains, same topic", "deny", () => save(B, sess.b, "ladders", "Confirmed", {}, {}, "bowman@x.org"), conf);
await t("Same Captain, same topic twice", "deny", () => save(H, sess.h2, "ladders", "Confirmed"), conf);
await t("Captain on someone else's day", "deny", () => save(B, sess.h, "ladders", "Chosen"));
await t("Captain confirms someone else's day", "deny", () => save(B, sess.h, "ladders", "Confirmed", {}, {}, "bowman@x.org"));
await t("Captain changes a confirmed topic", "deny", () => save(H, sess.h, "ropes", "Chosen"), conf);
await t("Captain reopens", "deny", () => reopen(H, sess.h), conf);
await t("Captain deletes a pick", "deny", () => deleteDoc(doc(H, "topicpicks/ladders")), conf);
await t("Captain edits a pick", "deny", () => updateDoc(doc(H, "topicpicks/ladders"), { day: "2027-01-01" }), conf);
await t("Confirm without a pick", "deny", () => save(H, sess.h, "ladders", "Confirmed", {}, null));
await t("Pick with no confirmed day", "deny", () => setDoc(doc(H, "topicpicks/ladders"), { sess: sess.h, day: date(sess.h), lead: "Jeff Harper", at: 1, by: "harper@x.org" }));
await t("Pick naming another lead", "deny", () => save(H, sess.h, "ladders", "Confirmed", {}, { lead: "Brody Bowman" }));
await t("Pick with extra fields", "deny", () => save(H, sess.h, "ladders", "Confirmed", {}, { x: 1 }));
await t("Pick with the wrong day", "deny", () => save(H, sess.h, "ladders", "Confirmed", {}, { day: "2027-01-01" }));
await t("Only one of the two sessions confirmed", "deny", () => { const b = writeBatch(H); b.update(doc(H, "training/" + sess.h + "am"), { topicId: "ladders", topic: "l", topicStatus: "Confirmed", title: "t", location: "x" }); b.set(doc(H, "topicpicks/ladders"), { sess: sess.h, day: date(sess.h), lead: "Jeff Harper", at: 1, by: "harper@x.org" }); return b.commit(); });
await t("Captain changes the date", "deny", () => save(H, sess.h, "ladders", "Chosen", { date: "2027-06-01" }));
await t("Captain changes the lead", "deny", () => save(H, sess.h, "ladders", "Chosen", { lead: "Brody Bowman" }));
await t("Captain marks it completed", "deny", () => save(H, sess.h, "ladders", "Chosen", { status: "Completed" }));
await t("Made-up topic status", "deny", () => save(H, sess.h, "ladders", "Whatever"));
await t("Over-long location", "deny", () => save(H, sess.h, "ladders", "Chosen", { location: "x".repeat(121) }));
await t("Captain edits ordinary training", "deny", () => updateDoc(doc(H, "training/plain"), { title: "x" }));
await t("Captain adds training", "deny", () => setDoc(doc(H, "training/new"), { title: "x" }));
await t("Captain deletes a training day", "deny", () => deleteDoc(doc(H, "training/" + sess.h + "am")));
await t("Captain edits the topic list", "deny", () => setDoc(doc(H, "config/trainingTopics"), { items: [1] }));
await t("Firefighter saves a topic", "deny", () => save(V, sess.h, "ladders", "Chosen"));
await t("Firefighter reads training and picks", "allow", async () => { await getDocs(collection(V, "training")); await getDocs(collection(V, "topicpicks")); await getDoc(doc(V, "config/trainingTopics")); });
await t("Not on the access list reads picks", "deny", () => getDocs(collection(U, "topicpicks")));
await t("Unconfirmed email saves", "deny", () => save(N, sess.h, "ladders", "Chosen"));
await t("Admin confirms for a Captain", "allow", () => save(A, sess.h, "ladders", "Confirmed", {}, {}, "chad@x.org"));
await t("Admin reopens", "allow", () => reopen(A, sess.h), conf);
await t("Topic free again after a reopen", "allow", () => save(B, sess.b, "ladders", "Confirmed", {}, {}, "bowman@x.org"), async () => { await conf(); await reopen(A, sess.h); });
await t("Admin edits the topic list", "allow", () => setDoc(doc(A, "config/trainingTopics"), { items: [] }));
await t("Admin adds, edits and deletes training", "allow", async () => { await setDoc(doc(A, "training/n"), { title: "x" }); await updateDoc(doc(A, "training/n"), { title: "y" }); await deleteDoc(doc(A, "training/n")); });
await t("Nobody writes balances", "deny", () => setDoc(doc(A, "balances/p"), { x: 1 }));
await t("Captain edits the Roster", "deny", () => setDoc(doc(H, "personnel/p"), { x: 1 }));
console.log(`RESULT ${count - bad} of ${count} passed`);
await env.cleanup(); process.exit(bad ? 1 : 0);
