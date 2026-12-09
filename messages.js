/* TFD District 4-B · Messages
   Admins send a message (subject + text) to everyone, to one or more companies, or to chosen members.
   Each message is saved at messages/{id} with the email addresses it went to (recipients). Members can only
   read messages whose recipients include their own email (database rules); Admins read all of them.
   A phone alert goes to each recipient's devices (Cloud Function messageAlerts): sender's name and subject only,
   so the message itself never shows on a locked phone.
   Opening a message marks it read in msgreads/{email} = { read: { messageId: time } }, which only that member
   writes and only Admins read (for the read count). */
(function(){
const MSG = { list: [], mine: {}, reads: {}, started: false, err: "" };
const SUBJECT_MAX = 100, BODY_MAX = 2000;

/* ---------- who a message reaches ---------- */
const low = e => String(e || "").toLowerCase().trim();
/* a member's sign-in emails: the email on their Roster entry, plus any sign-in linked to their Roster name */
function emailsOf(name, people, access){
  const p = people.find(x => x.name === name) || {}, out = new Set();
  if (low(p.email)) out.add(low(p.email));
  access.forEach(a => { if (a.rosterName === name) out.add(low(a.id)); });
  return [...out];
}
/* the members a message goes to. mode: "all" | "co" | "people". The sender is left out of Everyone and
   company messages; a member picked by name always gets it. */
function pickPeople(mode, picked, people, senderEmail, access){
  let list;
  if (mode === "all") list = people.filter(p => p.name);
  else if (mode === "co") list = people.filter(p => p.name && picked.includes(p.station));
  else list = people.filter(p => picked.includes(p.name));
  const out = [];
  for (const p of list){
    const emails = emailsOf(p.name, people, access);
    if (mode !== "people" && emails.includes(low(senderEmail))) continue;
    out.push({ name: p.name, emails });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
/* read count for one message: who opened it, who hasn't */
function readers(m, allReads){
  const read = [], unread = [];
  for (const p of m.people || []){
    const at = Math.max(0, ...(p.emails || []).map(e => +(((allReads[e] || {}).read || {})[m.id]) || 0));
    (at ? read : unread).push({ name: p.name, at, emails: p.emails || [] });
  }
  return { read, unread };
}

/* ---------- data ---------- */
const isUnread = m => (m.recipients || []).includes(me.email) && !MSG.mine[m.id];
const unreadCount = () => MSG.list.filter(isUnread).length;
let redraw = false;
function changed(){
  if (redraw) return; redraw = true;
  requestAnimationFrame(() => { redraw = false; navBadge(); if (!document.body.classList.contains("locked")) render(); });
}
function navBadge(){
  const a = document.querySelector('#nav a[data-v="messages"]'); if (!a) return;
  const n = unreadCount();
  a.innerHTML = `Messages${n ? `<span class="navct" aria-label="${n} new">${n}</span>` : ""}`;
}
function msgStart(){
  if (MSG.started || !FB || !me.email) return; MSG.started = true;
  const F = FB.fs, col = F.collection(FB.db, "messages");
  const q = isAdmin ? col : F.query(col, F.where("recipients", "array-contains", me.email));
  const fail = what => e => { console.error("messages", what, e); MSG.err = "Messages couldn't be loaded. Reload the page."; changed(); };
  F.onSnapshot(q, s => { MSG.list = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.sent || 0) - (a.sent || 0)); MSG.err = ""; changed(); }, fail("list"));
  F.onSnapshot(F.doc(FB.db, "msgreads", me.email), s => { MSG.mine = (s.exists() && s.data().read) || {}; changed(); }, fail("read"));
  if (isAdmin) F.onSnapshot(F.collection(FB.db, "msgreads"), s => { MSG.reads = {}; s.docs.forEach(d => MSG.reads[d.id] = d.data()); changed(); }, fail("reads"));
}
async function markRead(id){
  if (MSG.mine[id]) return;
  MSG.mine = { ...MSG.mine, [id]: Date.now() }; navBadge();
  try { await FB.fs.setDoc(FB.fs.doc(FB.db, "msgreads", me.email), { read: { [id]: Date.now() } }, { merge: true }); }
  catch(e){ console.error("markRead", e); }
}

/* ---------- views ---------- */
const when = ms => { if (!ms) return ""; const d = new Date(ms); return `${fmt(isoLocal(d))} · ${pad(d.getHours())}${pad(d.getMinutes())}`; };
const firstLine = t => { const s = String(t || "").replace(/\s+/g, " ").trim(); return s.length > 140 ? s.slice(0, 140) + "…" : s; };
function readPill(m){ const r = readers(m, MSG.reads), n = r.read.length + r.unread.length; return pill(`Read ${r.read.length} of ${n}`, r.unread.length ? "" : "ok"); }
function vMessages(){
  const list = MSG.list;
  const item = m => { const nu = isUnread(m); return `<div class="li click" data-a="msgopen" data-id="${esc(m.id)}" tabindex="0" role="button" style="cursor:pointer">
    <div style="min-width:0"><div class="t">${nu ? pill("New", "warn") + " " : ""}${esc(m.subject || "Message")}</div>
    <div class="d">From ${esc(m.fromName || m.from || "")} · ${when(m.sent)}${isAdmin ? ` · to ${esc(m.to || "")}` : ""}</div>
    <div class="d">${esc(firstLine(m.body))}</div></div>
    <div class="tools">${isAdmin ? readPill(m) : ""}</div></div>`; };
  return `<div class="head"><h2>Messages</h2><div class="tools">${isAdmin ? `<button class="btn pri" data-a="msgnew">New message</button>` : ""}</div></div>
  ${MSG.err ? `<div class="banner warn">${esc(MSG.err)}</div>` : ""}
  <div class="hint">${isAdmin ? "Messages you and other Admins have sent. Tap one to see who has read it." : "Messages from the district. Tap one to read it."} New messages also come as a phone alert if you've turned alerts on in Setup.</div>
  <section class="panel"><div class="list">${list.length ? list.map(item).join("") : empty(isAdmin ? "No messages yet. Tap New message to send the first one." : "No messages yet.")}</div></section>`;
}
function openMessage(id){
  const m = MSG.list.find(x => x.id === id); if (!m) return;
  if ((m.recipients || []).includes(me.email)) markRead(id);
  let stats = "";
  if (isAdmin){
    const r = readers(m, MSG.reads), cantSign = p => !p.emails.some(e => state.access.some(a => a.id === e));
    stats = `<div class="fhead">Read ${r.read.length} of ${r.read.length + r.unread.length}</div>
      <div class="hint"><b>Read:</b> ${r.read.length ? r.read.sort((a, b) => a.at - b.at).map(p => `${esc(p.name)} (${when(p.at)})`).join(", ") : "nobody yet"}</div>
      <div class="hint"><b>Not read yet:</b> ${r.unread.length ? r.unread.map(p => esc(p.name) + (cantSign(p) ? " (not signed up)" : "")).join(", ") : "nobody"}</div>`;
  }
  modalCtx = { msg: id, armed: false };
  showModal(`<h2>${esc(m.subject || "Message")}</h2>
    <div class="hint">From ${esc(m.fromName || m.from || "")} · ${when(m.sent)}${isAdmin ? ` · to ${esc(m.to || "")}` : ""}</div>
    <div class="scd">${esc(m.body || "")}</div>
    ${stats}
    <div class="err" id="msgErr"></div>
    <div class="mf"><div>${isAdmin ? `<button class="btn danger" data-a="msgdel">Delete</button>` : ""}</div><button class="btn pri" data-a="close">Close</button></div>`, true);
}

/* ---------- compose (Admins) ---------- */
let draft = null;
function compose(){
  draft = { mode: "all", cos: [], people: [], subject: "", body: "", armed: false };
  modalCtx = { msgNew: true };
  showModal(`<h2>New message</h2>
    <div class="form" style="grid-template-columns:1fr">
      <label for="mg_mode">Send to<select id="mg_mode"><option value="all">Everyone on the Roster</option><option value="co">One or more companies</option><option value="people">Choose members</option></select></label>
      <div id="mg_pick"></div>
      <label for="mg_s">Subject * <span style="text-transform:none;letter-spacing:0;font-weight:400">(shows in the phone alert)</span><input id="mg_s" maxlength="${SUBJECT_MAX}"></label>
      <label for="mg_b">Message *<textarea id="mg_b" rows="7" maxlength="${BODY_MAX}"></textarea></label>
    </div>
    <div class="hint" id="mg_sum"></div>
    <div class="err" id="mg_err"></div>
    <div class="mf"><span></span><div class="tools"><button class="btn" data-a="close">Cancel</button><button class="btn pri" data-a="msgsend">Send</button></div></div>`, true);
  pickList(); summary();
}
function pickList(){
  const el = $("#mg_pick"); if (!el || !draft) return;
  const box = (attr, val, on, label) => `<label style="flex-direction:row;align-items:center;gap:8px;text-transform:none;letter-spacing:0;font-size:14px;color:var(--ink);font-weight:400"><input type="checkbox" ${attr}="${esc(val)}"${on ? " checked" : ""} style="width:auto">${label}</label>`;
  if (draft.mode === "co") el.innerHTML = `<div class="hint">Pick the companies.</div><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:4px 12px">${stationNames().map(c => box("data-mgco", c, draft.cos.includes(c), esc(c))).join("")}</div>`;
  else if (draft.mode === "people") el.innerHTML = `<div class="hint">Pick the members.</div><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:4px 12px;max-height:260px;overflow:auto;border:1px solid var(--line);border-radius:6px;padding:6px 8px">${names().map(n => box("data-mgp", n, draft.people.includes(n), `${esc(n)} <span class="hint">${esc((person(n) || {}).unit || "")}</span>`)).join("")}</div>`;
  else el.innerHTML = "";
}
const targets = () => pickPeople(draft.mode, draft.mode === "co" ? draft.cos : draft.people, state.personnel, me.email, state.access);
function summary(){
  const el = $("#mg_sum"); if (!el || !draft) return;
  const t = targets();
  const onList = p => p.emails.some(e => state.access.some(a => a.id === e));
  const alerts = p => p.emails.some(e => +((state.logins[e] || {}).alerts) > 0);
  const noEmail = t.filter(p => !p.emails.length), notSigned = t.filter(p => p.emails.length && !onList(p));
  el.innerHTML = t.length ? `Goes to <b>${t.length}</b> member${t.length === 1 ? "" : "s"} · ${t.filter(alerts).length} with phone alerts on.`
    + (notSigned.length ? ` ${notSigned.length} ${notSigned.length === 1 ? "hasn't" : "haven't"} signed up yet and will see it when they do (${notSigned.map(p => esc(p.name)).join(", ")}).` : "")
    + (noEmail.length ? ` <b>${noEmail.length} ${noEmail.length === 1 ? "has" : "have"} no email on the Roster and won't get it</b> (${noEmail.map(p => esc(p.name)).join(", ")}).` : "")
    : "Nobody picked yet.";
}
async function send(btn){
  const err = t => { $("#mg_err").textContent = t; };
  draft.subject = $("#mg_s").value.trim(); draft.body = $("#mg_b").value.trim();
  const t = targets().filter(p => p.emails.length);
  if (!t.length) return err(draft.mode === "all" ? "Nobody on the Roster has an email." : "Pick at least one " + (draft.mode === "co" ? "company." : "member."));
  if (!draft.subject) return err("Add a subject.");
  if (!draft.body) return err("Write the message.");
  if (!draft.armed){ draft.armed = true; btn.textContent = `Tap again to send to ${t.length}`; return; }
  btn.disabled = true;
  const to = draft.mode === "all" ? "Everyone" : draft.mode === "co" ? draft.cos.join(", ") : t.length <= 3 ? t.map(p => p.name).join(", ") : `${t.length} members`;
  const data = { subject: draft.subject.slice(0, SUBJECT_MAX), body: draft.body.slice(0, BODY_MAX), from: me.email, fromName: me.name || me.email, to: to.slice(0, 300),
    recipients: [...new Set(t.flatMap(p => p.emails))], people: t.map(p => ({ name: p.name, emails: p.emails })), sent: Date.now() };
  try {
    await FB.fs.setDoc(FB.fs.doc(FB.fs.collection(FB.db, "messages")), data);
    closeModal(); draft = null; toast(`Message sent to ${t.length}`);
    if (view !== "messages") location.hash = "#messages";
  } catch(e){ console.error("send message", e); btn.disabled = false; draft.armed = false; btn.textContent = "Send"; err(e && e.code === "permission-denied" ? "Only Admins can send messages." : "Couldn't send just now. Check your connection and try again."); }
}
async function del(btn){
  const c = modalCtx; if (!c || !c.msg) return;
  if (!c.armed){ c.armed = true; btn.textContent = "Tap again to delete for everyone"; return; }
  btn.disabled = true;
  try { await FB.fs.deleteDoc(FB.fs.doc(FB.db, "messages", c.msg)); closeModal(); toast("Message deleted"); }
  catch(e){ btn.disabled = false; $("#msgErr").textContent = "Couldn't delete just now. Try again."; }
}

/* ---------- wiring ---------- */
if (typeof document !== "undefined"){
  VIEWS.messages = vMessages;
  window.msgStart = msgStart;
  /* Dashboard banner for unread messages */
  window.msgBanner = () => { const n = unreadCount(); return n && view !== "messages" ? `<div class="banner info"><span>You have ${n} new message${n === 1 ? "" : "s"}.</span><a href="#messages" class="btn sm">Open messages</a></div>` : ""; };
  if (location.hash === "#messages" && FB && me.email) route();
  document.addEventListener("click", e => {
    const el = e.target.closest("[data-a]"); if (!el) return;
    const a = el.dataset.a;
    if (a === "msgopen") openMessage(el.dataset.id);
    else if (a === "msgnew") compose();
    else if (a === "msgsend") send(el);
    else if (a === "msgdel") del(el);
  });
  document.addEventListener("keydown", e => { if (e.key === "Enter" && e.target.matches && e.target.matches('[data-a="msgopen"]')) e.target.click(); });
  document.addEventListener("change", e => {
    const t = e.target; if (!draft) return;
    if (t.id === "mg_mode"){ draft.mode = t.value; draft.armed = false; pickList(); summary(); resetSend(); }
    else if (t.dataset && t.dataset.mgco !== undefined){ toggle(draft.cos, t.dataset.mgco, t.checked); summary(); resetSend(); }
    else if (t.dataset && t.dataset.mgp !== undefined){ toggle(draft.people, t.dataset.mgp, t.checked); summary(); resetSend(); }
  });
}
function toggle(arr, v, on){ const i = arr.indexOf(v); if (on && i < 0) arr.push(v); if (!on && i >= 0) arr.splice(i, 1); }
function resetSend(){ draft.armed = false; const b = document.querySelector('[data-a="msgsend"]'); if (b) b.textContent = "Send"; }

/* for the test harness */
if (typeof module !== "undefined") module.exports = { emailsOf, pickPeople, readers };
})();
