/* TFD District 4-B · District training topics
   Each district training day is two entries in training/ (dtYYYYMMDDam and dtYYYYMMDDpm): the same topic, taught twice, so half the
   companies stay in service. Both carry program (the year), lead (the Roster name of whoever teaches it), topicId, topic and
   topicStatus: Open (no topic), Chosen (picked, can still change) or Confirmed.
   Captains choose and confirm the topic for their own days; Admins can do it for any day, and only an Admin can reopen one.
   Confirming saves topicpicks/{topicId} in the same step, so a topic can be confirmed for one day only (database rules check it too).
   The topic list is config/trainingTopics = { items: [{ id, name, must, category, cover, format, best }] }, changed by Admins. */
(function(){
const TP = { topics: null, picks: {}, started: false, err: "", showAll: false };
const CATS = ["Fire suppression","EMS","Hazmat","Technical rescue","Driver/Operator","Officer development","Safety","Other"];
const PLACES = ["Training Center","Station 3","Station 10","Station 15","Station 16","Station 17","Station 19","Station 24","Other site"];
const NONE = "Topic to be chosen", NAME_MAX = 80, PLACE_MAX = 120;

/* ---------- pure helpers (tested without a browser) ---------- */
/* one record per training day, from its two sessions */
function daysOf(training){
  const m = new Map();
  for (const t of training){
    const k = /^(dt\d{8})(am|pm)$/.exec(t.id || ""); if (!k || !t.program || t.status === "Cancelled") continue;
    const d = m.get(k[1]) || { sess: k[1], date: t.date, lead: t.lead, program: t.program, parts: [] };
    d.parts.push(t); m.set(k[1], d);
  }
  return [...m.values()].map(d => {
    d.parts.sort((a, b) => a.id.localeCompare(b.id));
    const a = d.parts[0];
    return { ...d, topicId: a.topicId || "", topic: a.topic || "", state: a.topicStatus || "Open", location: a.location || "" };
  }).sort((a, b) => a.date.localeCompare(b.date));
}
/* the topics a day may pick: everything not confirmed for another day */
const openFor = (topics, picks, sess) => topics.filter(t => !picks[t.id] || picks[t.id].sess === sess);
const titleFor = (topic, half) => `District training: ${topic || NONE} (Session ${half === "pm" ? 2 : 1})`;
const slug = s => String(s).toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
if (typeof module !== "undefined"){ module.exports = { daysOf, openFor, titleFor, slug }; return; }

/* ---------- data ---------- */
const topics = () => TP.topics || [];
const topic = id => topics().find(t => t.id === id);
const days = () => daysOf(state.training).filter(d => d.date.slice(0, 4) >= today().slice(0, 4));
const mine = d => !!d.lead && d.lead === myName();
const may = d => isAdmin || (canWrite && mine(d));
let redraw = false;
function changed(){ if (redraw) return; redraw = true; requestAnimationFrame(() => { redraw = false; if (!document.body.classList.contains("locked") && view === "training") render(); }); }
function tpStart(){
  if (TP.started || !FB) return; TP.started = true;
  const F = FB.fs, fail = e => { console.error("training topics", e); TP.err = "The training topics couldn't be loaded. Reload the page."; changed(); };
  F.onSnapshot(F.doc(FB.db, "config", "trainingTopics"), s => { TP.topics = (s.exists() && s.data().items) || []; changed(); }, fail);
  F.onSnapshot(F.collection(FB.db, "topicpicks"), s => { TP.picks = {}; s.docs.forEach(d => TP.picks[d.id] = d.data()); changed(); }, fail);
}

/* ---------- views ---------- */
const STATE = { Open: ["No topic yet", "warn"], Chosen: ["Chosen · not confirmed", "info"], Confirmed: ["Confirmed", "ok"] };
const leadName = d => (d.parts[0].instructor || d.lead || "").trim();
function dayRow(d){
  const pk = TP.picks[d.topicId], taken = d.state === "Chosen" && pk && pk.sess !== d.sess, past = d.date < today();
  const s = taken ? ["Taken · choose another", "crit"] : STATE[d.state] || STATE.Open;
  const btn = past || !may(d) ? "" : d.state === "Confirmed"
    ? (isAdmin ? `<button class="btn sm" data-a="tpreopen" data-s="${esc(d.sess)}">Reopen</button>` : "")
    : `<button class="btn sm${mine(d) ? " pri" : ""}" data-a="tppick" data-s="${esc(d.sess)}">${d.state === "Chosen" ? "Change or confirm" : "Choose topic"}</button>`;
  return `<div class="li"><div style="min-width:0"><div class="t">${dowOf(d.date)}, ${fmtShort(d.date)} · ${esc(leadName(d))}</div>
    <div class="d">${esc(d.topic || NONE)}${d.location ? ` · ${esc(d.location)}` : ""}</div></div><div class="tools">${pill(s[0], s[1])}${btn}</div></div>`;
}
/* top of the Training tab: a Captain's own days; for Admins, every day still ahead */
function tpPanel(){
  if (!canWrite) return "";
  const all = days(), own = all.filter(mine), list = isAdmin ? all.filter(d => d.date >= today()) : own;
  if (!all.length) return "";
  if (TP.err) return `<section class="panel"><h3>District training topics</h3><div class="err">${esc(TP.err)}</div></section>`;
  if (TP.topics === null) return `<section class="panel"><h3>District training topics</h3><div class="hint">Loading topics…</div></section>`;
  const conf = all.filter(d => d.state === "Confirmed").length, must = topics().filter(t => t.must), mustLeft = must.filter(t => !TP.picks[t.id]);
  const show = isAdmin && !TP.showAll ? list.slice(0, 6) : list;
  return `<section class="panel"><div class="ph"><h3>${isAdmin ? "District training topics" : "Your district training days"}</h3>${isAdmin ? `<button class="btn sm" data-a="tplist">Topic list</button>` : ""}</div>
    <div class="hint">Each day is the same topic taught twice, 8 AM to 12 PM and 1 PM to 5 PM. ${isAdmin
      ? `${conf} of ${all.length} days confirmed. ${mustLeft.length ? `${mustLeft.length} of ${must.length} must-cover topics still open.` : must.length ? "Every must-cover topic is confirmed." : ""}`
      : "Choose your topic and where you'll teach it, then confirm. Once it's confirmed, only an Admin can change it."}</div>
    <div class="list">${show.length ? show.map(dayRow).join("") : empty(isAdmin ? "No district training days ahead." : "You aren't leading a district training day.")}</div>
    ${isAdmin && list.length > 6 ? `<div><button class="btn sm" data-a="tpall">${TP.showAll ? "Show fewer" : `Show all ${list.length} days`}</button></div>` : ""}</section>`;
}
function openPick(sess){
  const d = days().find(x => x.sess === sess); if (!d || !may(d) || d.state === "Confirmed") return;
  const list = openFor(topics(), TP.picks, sess), other = days().filter(x => x.sess !== sess && x.state === "Chosen");
  const opt = t => { const o = other.find(x => x.topicId === t.id); return `<option value="${esc(t.id)}"${t.id === d.topicId ? " selected" : ""}>${esc(t.name)}${o ? ` (also chosen by ${esc(leadName(o))})` : ""}</option>`; };
  const grp = (label, l) => l.length ? `<optgroup label="${label}">${l.map(opt).join("")}</optgroup>` : "";
  const known = !d.location || PLACES.includes(d.location);
  modalCtx = { tp: { sess, armed: false } };
  showModal(`<h2>Training topic</h2><div class="hint">${dowOf(d.date)}, ${fmt(d.date)} · led by ${esc(leadName(d))} · two sessions, 8 AM and 1 PM</div>
    <form class="form" id="tpForm" novalidate style="grid-template-columns:1fr">
      <label for="tp_t">Topic<select id="tp_t"><option value="">Choose a topic…</option>${grp("Must cover this year", list.filter(t => t.must))}${grp("More topics", list.filter(t => !t.must))}</select></label>
      <div class="hint" id="tp_info"></div>
      <label for="tp_l">Location<select id="tp_l"><option value="">Not decided yet</option>${PLACES.map(p => `<option${(known ? d.location : "Other site") === p ? " selected" : ""}>${esc(p)}</option>`).join("")}</select></label>
      <label for="tp_o" id="tp_ow">Name or address of the other site<input id="tp_o" maxlength="${PLACE_MAX}" value="${esc(known ? "" : d.location)}"></label>
    </form><div class="err" id="tpErr"></div>
    <div class="mf"><button class="btn" data-a="close">Cancel</button><div class="tools"><button class="btn" data-a="tpsave">Save, not final</button><button class="btn pri" data-a="tpconfirm">Confirm topic</button></div></div>`);
  info();
}
function info(){
  const t = topic(($("#tp_t") || {}).value), el = $("#tp_info"), l = $("#tp_l"), w = $("#tp_ow");
  if (el) el.innerHTML = t ? `<b>${esc(t.category || "")}${t.format ? ` · ${esc(t.format)}` : ""}${t.best && t.best !== "Any" ? ` · best in ${esc(t.best.toLowerCase().replace(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/g, x => x[0].toUpperCase() + x.slice(1)))}` : ""}</b>${t.cover ? `<br>${esc(t.cover)}` : ""}` : "";
  if (w && l) w.style.display = l.value === "Other site" ? "" : "none";
}

/* ---------- saving ---------- */
class Stop extends Error {}
const say = e => e instanceof Stop ? e.message : e && e.code === "permission-denied" ? "The portal didn't allow that change. Someone may have just confirmed this topic; close this and look again." : "Couldn't save. Check your connection and try again.";
/* Saves the topic on both sessions. Reads everything fresh inside one transaction, so two people can't confirm the same topic. */
async function savePick(sess, topicId, location, confirm){
  const F = FB.fs, t = topic(topicId); if (topicId && !t) throw new Stop("That topic is no longer on the list. Choose another.");
  await F.runTransaction(FB.db, async tx => {
    const refs = ["am", "pm"].map(h => F.doc(FB.db, "training", sess + h)), snaps = [];
    for (const r of refs) snaps.push(await tx.get(r));
    const pick = topicId ? F.doc(FB.db, "topicpicks", topicId) : null, held = pick ? await tx.get(pick) : null;
    if (snaps.some(s => !s.exists())) throw new Stop("This training day was removed. Reload the page.");
    if (snaps.some(s => s.data().topicStatus === "Confirmed")) throw new Stop("This day's topic is already confirmed. An Admin can reopen it.");
    if (held && held.exists()) throw new Stop(`${t.name} was just confirmed for another day. Choose another topic.`);
    const now = Date.now(), st = confirm ? "Confirmed" : t ? "Chosen" : "Open";
    snaps.forEach((s, i) => tx.update(refs[i], { title: titleFor(t && t.name, s.data().half), category: t ? t.category || "Other" : "Other", location, topicId: t ? t.id : "", topic: t ? t.name : "", topicStatus: st, topicBy: me.name || me.email, topicAt: now }));
    if (confirm) tx.set(pick, { sess, day: snaps[0].data().date, lead: snaps[0].data().lead, at: now, by: me.email });
  });
}
/* Admins: lets the lead change a confirmed topic. The topic goes back on everyone's list; the day keeps it as Chosen. */
async function reopen(sess){
  const F = FB.fs;
  await F.runTransaction(FB.db, async tx => {
    const refs = ["am", "pm"].map(h => F.doc(FB.db, "training", sess + h)), snaps = [];
    for (const r of refs) snaps.push(await tx.get(r));
    if (snaps.some(s => !s.exists())) throw new Stop("This training day was removed. Reload the page.");
    const id = snaps[0].data().topicId, pick = id ? F.doc(FB.db, "topicpicks", id) : null, held = pick ? await tx.get(pick) : null;
    refs.forEach(r => tx.update(r, { topicStatus: id ? "Chosen" : "Open", topicBy: me.name || me.email, topicAt: Date.now() }));
    if (held && held.exists() && held.data().sess === sess) tx.delete(pick);
  });
}
async function onSave(btn, confirm){
  const c = modalCtx && modalCtx.tp; if (!c) return;
  const id = $("#tp_t").value, l = $("#tp_l").value, loc = l === "Other site" ? ($("#tp_o").value.trim() || (confirm ? "" : "Other site")) : l;
  if (confirm && !id){ $("#tpErr").textContent = "Choose a topic first."; return; }
  if (confirm && !loc){ $("#tpErr").textContent = l === "Other site" ? "Enter the name or address of the other site." : "Choose a location first."; return; }
  if (confirm && !c.armed){ c.armed = true; btn.textContent = "Tap again to confirm"; return; }
  btn.disabled = true; $("#tpErr").textContent = "";
  try { await savePick(c.sess, id, loc, confirm); closeModal(); toast(confirm ? "Topic confirmed" : id ? "Topic saved. Confirm it when it's final." : "Saved"); }
  catch(e){ if (!(e instanceof Stop)) console.error("training topic", e); btn.disabled = false; c.armed = false; const cb = document.querySelector('[data-a="tpconfirm"]'); if (cb) cb.textContent = "Confirm topic"; const el = $("#tpErr"); if (el) el.textContent = say(e); }
}

/* ---------- topic list (Admins) ---------- */
function openList(){
  if (!isAdmin) return;
  modalCtx = { tplist: true };
  const row = t => { const p = TP.picks[t.id], used = !p && days().find(d => d.topicId === t.id);
    return `<div class="li"><div style="min-width:0"><div class="t">${esc(t.name)}</div><div class="d">${esc(t.category || "Other")}${p ? ` · confirmed for ${fmtShort(p.day)}` : used ? ` · chosen for ${fmtShort(used.date)}` : ""}</div></div>
    <div class="tools"><label class="inline" style="flex-direction:row;align-items:center;gap:6px;text-transform:none;letter-spacing:0"><input type="checkbox" style="width:auto" data-tpmust="${esc(t.id)}"${t.must ? " checked" : ""}> Must cover</label>
    ${p || used ? "" : `<button class="btn sm danger" data-a="tpdel" data-id="${esc(t.id)}">Remove</button>`}</div></div>`; };
  showModal(`<h2>Training topics</h2><div class="hint">${topics().length} topics for ${days().length} training days. A topic that's chosen or confirmed can't be removed.</div>
    <div class="form"><label for="tpn_n">New topic<input id="tpn_n" maxlength="${NAME_MAX}"></label><label for="tpn_c">Category<select id="tpn_c">${CATS.map(c => `<option>${c}</option>`).join("")}</select></label>
    <label class="full" for="tpn_d">What to cover (optional)<input id="tpn_d" maxlength="300"></label></div>
    <div class="err" id="tplErr"></div><div><button class="btn pri" data-a="tpadd">Add topic</button></div>
    <div class="list">${topics().map(row).join("") || empty("No topics yet.")}</div>
    <div class="mf"><span></span><button class="btn" data-a="close">Done</button></div>`, true);
}
/* changes the list inside a transaction, so two Admins editing at once don't undo each other */
async function editTopics(fn, msg){
  const F = FB.fs, ref = F.doc(FB.db, "config", "trainingTopics");
  try {
    const items = await F.runTransaction(FB.db, async tx => { const s = await tx.get(ref), next = fn(((s.exists() && s.data().items) || []).map(t => ({ ...t }))); tx.set(ref, { items: next, updated: Date.now(), by: me.email }); return next; });
    TP.topics = items; openList(); toast(msg);
  } catch(e){ if (!(e instanceof Stop)) console.error("topic list", e); const el = $("#tplErr"); if (el) el.textContent = say(e); }
}

document.addEventListener("click", async e => {
  const el = e.target.closest("[data-a]"); if (!el) return; const a = el.dataset.a;
  if (a === "tppick") openPick(el.dataset.s);
  else if (a === "tpsave") onSave(el, false);
  else if (a === "tpconfirm") onSave(el, true);
  else if (a === "tpall"){ TP.showAll = !TP.showAll; render(); }
  else if (a === "tplist") openList();
  else if (a === "tpreopen" && isAdmin){
    if (el.dataset.armed !== "1"){ el.dataset.armed = "1"; el.textContent = "Tap again to reopen"; return; }
    el.disabled = true; try { await reopen(el.dataset.s); toast("Reopened. The topic is back on the list."); } catch(x){ console.error("reopen", x); el.disabled = false; toast(say(x)); }
  }
  else if (a === "tpadd" && isAdmin){
    const name = $("#tpn_n").value.trim(), category = $("#tpn_c").value, cover = $("#tpn_d").value.trim(), id = slug(name);
    if (!id){ $("#tplErr").textContent = "Enter the topic's name."; return; }
    editTopics(l => { if (l.some(t => t.id === id || t.name.toLowerCase() === name.toLowerCase())) throw new Stop("That topic is already on the list."); return [...l, { id, name, must: false, category, cover, format: "", best: "Any" }]; }, "Topic added");
  }
  else if (a === "tpdel" && isAdmin){
    if (el.dataset.armed !== "1"){ el.dataset.armed = "1"; el.textContent = "Tap again to remove"; return; }
    const id = el.dataset.id; if (TP.picks[id] || days().some(d => d.topicId === id)){ $("#tplErr").textContent = "Someone just chose that topic, so it can't be removed."; return; }
    editTopics(l => l.filter(t => t.id !== id), "Topic removed");
  }
});
document.addEventListener("change", e => {
  if (["tp_t", "tp_l"].includes(e.target.id)){ info(); const c = modalCtx && modalCtx.tp; if (c && c.armed){ c.armed = false; const b = document.querySelector('[data-a="tpconfirm"]'); if (b) b.textContent = "Confirm topic"; } }
  const id = e.target.dataset && e.target.dataset.tpmust;
  if (id && isAdmin){ const on = e.target.checked; editTopics(l => l.map(t => t.id === id ? { ...t, must: on } : t), on ? "Marked must cover" : "No longer must cover"); }
});
window.tpStart = tpStart; window.tpPanel = tpPanel;
})();
