/* Couche d'accès Firebase (connexion + base de données). Le reste du site ne connaît que ce fichier. */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, updatePassword,
  reauthenticateWithCredential, EmailAuthProvider, deleteUser, setPersistence, browserSessionPersistence } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { getFirestore, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, onSnapshot, query, orderBy, limit, writeBatch, where, arrayUnion, arrayRemove }
  from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import cfg from './firebase-config.js';

export const configured = !!(cfg && cfg.apiKey && cfg.projectId && !/COLLE/i.test(cfg.apiKey));
const DOMAIN = '@paniers-umami.app';         // les identifiants deviennent des adresses internes : marco -> marco@paniers-umami.app
const PRICE = 200, PER_TOKEN = 5, PER_DAY = 5;
const DAYKEYS = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'];
const DAYLABEL = { lun: 'Lun', mar: 'Mar', mer: 'Mer', jeu: 'Jeu', ven: 'Ven', sam: 'Sam', dim: 'Dim' };
const DOT_MENUS = {
  'bateau-aloe': { label: 'Menu Bateau de Sushis / Aloe Vera', price: 200 },
  'poulet-aloe': { label: 'Menu Poulet Karaage / Aloe Vera', price: 200 },
  'bateau-coco': { label: 'Menu Bateau de Sushis / Coco Chew', price: 215 },
  'poulet-coco': { label: 'Menu Poulet Karaage / Coco Chew', price: 230 }
};

let auth = null, db = null, secAuth = null, persistReady = Promise.resolve();
if (configured) {
  const app = initializeApp(cfg);
  auth = getAuth(app); db = getFirestore(app);
  secAuth = getAuth(initializeApp(cfg, 'secondary'));   // sert à créer des comptes sans déconnecter l'admin
  persistReady = setPersistence(auth, browserSessionPersistence).catch(() => {});
}

/* ---------- Utilitaires ---------- */
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const money = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' $';
const bad = (m) => { throw new Error(m); };
function cleanStr(v, max, label) {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) bad((label || 'Texte') + ' manquant.');
  if (s.length > max) bad((label || 'Texte') + ' trop long.');
  return s;
}
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
function cleanUsername(v) {
  const u = String(v || '').trim().toLowerCase();
  if (!USERNAME_RE.test(u)) bad('Identifiant : 3 à 32 caractères (lettres, chiffres, point, tiret).');
  return u;
}
function cleanIdu(v, required) {
  const u = String(v || '').trim().toLowerCase();
  if (!u && !required) return '';
  if (!/^[a-z0-9-]{1,20}$/.test(u)) bad('ID Unique : 1 à 20 caractères (lettres, chiffres, tiret).');
  return u;
}
/* L'ID Unique est mêlé au mot de passe côté Firebase : sans le bon ID, la connexion échoue. */
const authPw = (pw, idu) => (idu ? pw + '::' + idu : pw);
function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) bad('Le mot de passe doit faire au moins 8 caractères.');
  if (pw.length > 200) bad('Mot de passe trop long.');
  return pw;
}
export function friendly(e) {
  const c = String((e && e.code) || '');
  if (/invalid-credential|wrong-password|user-not-found|invalid-email|user-disabled/.test(c)) return 'Identifiant ou mot de passe incorrect.';
  if (/too-many-requests/.test(c)) return 'Trop de tentatives. Réessaie dans quelques minutes.';
  if (/email-already-in-use/.test(c)) return 'Cet identifiant existe déjà.';
  if (/weak-password/.test(c)) return 'Mot de passe trop faible (8 caractères minimum).';
  if (/network|unavailable/.test(c)) return 'Pas de connexion. Réessaie dans un instant.';
  if (/permission-denied/.test(c)) return 'Action refusée : ton compte n’a pas ce droit.';
  return (e && e.message && !/^Firebase|^\(auth|^auth\//.test(e.message)) ? e.message : 'Une erreur est survenue. Réessaie.';
}

/* ---------- Session ---------- */
let me = null, suppress = 0, emit = null;
async function loadProfile(u) {
  const s = await getDoc(doc(db, 'users', u.uid));
  if (!s.exists()) return null;
  const d = s.data();
  return { id: s.id, evt: d.evt === true, username: d.username, displayName: d.displayName, role: d.role, active: d.active === true, mustChange: d.mustChange !== false, ver: d.ver || 1, idu: d.idu || '' };
}
async function handle(u, cb) {
  if (!u) { me = null; cb(null); return; }
  try {
    const p = await loadProfile(u);
    if (!p || !p.active) { await signOut(auth); me = null; cb(null, 'Compte inconnu ou désactivé.'); return; }
    me = p; cb(p);
  } catch (e) { me = null; try { await signOut(auth); } catch (_) { /* ok */ } cb(null, friendly(e)); }
}
export function onUser(cb) {
  persistReady.then(() => {
    onAuthStateChanged(auth, (u) => { if (!suppress) handle(u, cb); });
  });
  emit = () => handle(auth.currentUser, cb);
}
export async function setupNeeded() {
  try { return !(await getDoc(doc(db, 'meta', 'public'))).exists(); } catch (e) { return false; }
}
export async function login(username, password, idu) {
  await persistReady;
  const u = String(username || '').trim().toLowerCase();
  let email = null, need = false;
  try { const s = await getDoc(doc(db, 'usernames', u)); if (s.exists()) { email = s.data().email; need = s.data().idu === true; } } catch (_) { /* identifiant inconnu */ }
  const given = String(idu || '').trim().toLowerCase();
  if (!email || (need && !/^[a-z0-9-]{1,20}$/.test(given))) { const e = new Error('x'); e.code = 'auth/invalid-credential'; throw e; }
  await signInWithEmailAndPassword(auth, email, authPw(String(password || ''), need ? given : ''));
}
export async function logout() { try { await signOut(auth); } catch (_) { /* ok */ } }
export async function setupAdmin(o) {
  const username = cleanUsername(o.username), displayName = cleanStr(o.displayName, 60, 'Nom affiché'), pw = checkPassword(o.password);
  const code = cleanStr(o.code, 100, 'Code d’installation');
  await persistReady; suppress++;
  try {
    const email = username + DOMAIN, now = Date.now();
    const cred = await createUserWithEmailAndPassword(auth, email, pw);
    const id = cred.user.uid, b = writeBatch(db);
    b.set(doc(db, 'meta', 'setup'), { code, createdAt: now });
    b.set(doc(db, 'meta', 'public'), { done: true, createdAt: now });
    b.set(doc(db, 'users', id), { username, displayName, role: 'admin', active: true, mustChange: false, authEmail: email, ver: 1, createdAt: now });
    b.set(doc(db, 'usernames', username), { email, uid: id });
    try { await b.commit(); }
    catch (e) {
      try { await deleteUser(cred.user); } catch (_) { /* ok */ }
      if (/permission-denied/.test(String(e.code))) bad('Code d’installation incorrect, ou installation déjà faite.');
      throw e;
    }
    me = { id, username, displayName, role: 'admin', active: true, mustChange: false, ver: 1 };
    return me;
  } finally { suppress--; }
}
export async function changePassword(current, next) {
  const u = auth.currentUser;
  const pw = checkPassword(next);
  if (pw === current) bad('Choisis un mot de passe différent de l’actuel.');
  const idu = (me && me.idu) || '';
  try { await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, authPw(String(current || ''), idu))); }
  catch (_) { bad('Mot de passe actuel incorrect.'); }
  await updatePassword(u, authPw(pw, idu));
  await updateDoc(doc(db, 'users', u.uid), { mustChange: false });
  me = Object.assign({}, me, { mustChange: false });
  audit('password', null, null, '', '');
  return me;
}

/* ---------- Journal ---------- */
function audit(action, company, week, name, detail) {
  if (!auth || !auth.currentUser) return Promise.resolve();
  return setDoc(doc(db, 'audit', uid()), {
    ts: Date.now(), uid: auth.currentUser.uid, by: me ? me.displayName : '', action, company: company || null, week: week || null, name: name || '', detail: detail || ''
  }).catch((e) => console.error(e));
}
export function logLogin() { return audit('login', null, null, '', ''); }


/* ---------- Discord : envoi des tickets ---------- */
const HOOK = /^https:\/\/(ptb\.|canary\.)?discord(app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;
export async function getDiscordCfg() {
  try { const s = await getDoc(doc(db, 'meta', 'discord')); return s.exists() ? { url: String(s.data().url || ''), role: String(s.data().role || '') } : { url: '', role: '' }; } catch (e) { return { url: '', role: '' }; }
}
export async function getDiscord() { return (await getDiscordCfg()).url; }
export async function setDiscord(url, role) {
  url = String(url || '').trim(); role = String(role || '').trim();
  if (!HOOK.test(url)) throw new Error('Ce lien n’est pas une adresse de webhook Discord valide.');
  if (role && !/^\d{5,25}$/.test(role)) throw new Error('L’ID du rôle ne contient que des chiffres.');
  await setDoc(doc(db, 'meta', 'discord'), role ? { url, role } : { url });
  audit('discord-config', null, null, '', 'salon Discord configuré');
}
const slug = (n) => String(n || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'inconnu';
async function getThread(key) {
  try { const s = await getDoc(doc(db, 'discordthreads', key)); return s.exists() ? String(s.data().id || '') : ''; } catch (e) { return ''; }
}
/* ---------- Réservations clients ---------- */
export function parisMs(date, time) {            // « 2026-12-04 » + « 22:00 » (heure de Paris) -> millisecondes
  const guess = Date.parse(date + 'T' + time + ':00Z');
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  return guess - (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - guess);
}
const mdEsc = (t) => String(t || '').replace(/([\\*_~`|>])/g, '\\$1').replace(/@/g, '@\u200b');
export function resaText(r) {
  const [y, m, d] = String(r.date).split('-'), [hh, mm] = String(r.time).split(':');
  const when = d + '/' + m + ' à ' + hh + 'h' + (mm === '00' ? '' : mm);
  return ['Salle/Table : **' + mdEsc(r.room) + ' pour ' + r.persons + ' personne' + (r.persons > 1 ? 's' : '') + '**',
    'Nom et Prénom : **' + mdEsc(r.name) + '**', 'Date et heure : **' + when + '**',
    'numéro de téléphone : **' + mdEsc(r.phone) + '**', 'consommation : **' + mdEsc(r.conso) + '**',
    r.paid ? '**Payement effectué : ' + Number(r.amount).toLocaleString('fr-FR') + ' $**' : r.deposit ? '**Acompte versé : ' + Number(r.amount).toLocaleString('fr-FR') + ' $**' : '**aucun payement Effectué**',
    'Reste à payer : **' + (r.due === undefined || r.due === null ? 'à définir' : Number(r.due).toLocaleString('fr-FR') + ' $') + '**',
    '', '👥 *Serveurs : indiquez votre présence (✅ présent / ❌ absent) en réagissant à ce message.*'].join('\n');
}
export async function addResa(o) {
  const d = { room: cleanStr(o.room, 80, 'Salle / table'), name: cleanStr(o.name, 60, 'Nom et prénom'), phone: cleanStr(o.phone, 30, 'Numéro de téléphone'), conso: cleanStr(o.conso, 120, 'Consommation') };
  const persons = Math.floor(Number(o.persons));
  if (!(persons >= 1 && persons <= 999)) bad('Nombre de personnes invalide.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(o.time)) bad('Date ou heure invalide.');
  const paid = o.pay === 'paid', deposit = o.pay === 'deposit', amount = (paid || deposit) ? Math.floor(Number(o.amount)) : 0;
  if ((paid || deposit) && !(amount >= 1 && amount <= 100000000)) bad('Indique le montant versé.');
  if (o.due !== undefined && o.due !== null) { const due = Math.floor(Number(o.due)); if (!(due >= 0 && due <= 100000000)) bad('Reste à payer invalide.'); d.due = due; }
  Object.assign(d, { persons, date: o.date, time: o.time, atMs: parisMs(o.date, o.time), paid, deposit, amount, reminded: false });
  const id = uid();
  await setDoc(doc(db, 'resa', id), { ...d, createdAt: Date.now(), ...stamp() });
  audit('add', 'resa', o.date, d.name, d.room + ' · ' + o.date + ' ' + o.time);
  return Object.assign({ id }, d);
}
export async function deleteResa(r) {
  await deleteDoc(doc(db, 'resa', r.id));
  audit('delete', 'resa', r.date, r.name, r.room);
}
export async function sendResa(r, title) {
  const cfgD = await getDiscordCfg();
  if (!cfgD.url) throw new Error('Le salon Discord n’est pas encore configuré. Demande à un admin.');
  const ping = cfgD.role ? '<@&' + cfgD.role + '>\n' : '';
  let resp;
  try {
    resp = await fetch(cfgD.url + '?wait=true', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Réservations Umami', content: ping + (title ? title + '\n' : '') + resaText(r), allowed_mentions: { roles: cfgD.role ? [cfgD.role] : [] } }) });
  } catch (e) { throw new Error('Envoi impossible : pas de connexion à Discord.'); }
  if (!resp.ok) {
    if (resp.status === 404 || resp.status === 401) throw new Error('Le salon Discord n’existe plus : demande à un admin de refaire le webhook.');
    if (resp.status === 429) throw new Error('Discord demande d’attendre un peu. Réessaie dans quelques secondes.');
    throw new Error('Discord a refusé l’envoi (erreur ' + resp.status + ').');
  }
}

export async function sendTickets(o) {
  const url = await getDiscord();
  if (!url) throw new Error('Le salon Discord n’est pas encore configuré. Demande à un admin.');
  const name = String(o.name || '').trim().slice(0, 60), company = String(o.company || '').slice(0, 60);
  const content = 'Prénom Nom : ' + name + '\nDate : ' + o.date + '\nEntreprise : ' + company;
  const username = name.replace(/discord|clyde/ig, '·') || 'Umami';
  const form = (extra) => {
    const fd = new FormData();
    fd.append('payload_json', JSON.stringify(Object.assign({ username, content, allowed_mentions: { parse: [] } }, extra || {})));
    fd.append('files[0]', o.file, o.file.name || 'tickets.png');
    return fd;
  };
  const post = async (qs, fd) => {
    try { return await fetch(url + '?wait=true' + qs, { method: 'POST', body: fd }); }
    catch (e) { throw new Error('Envoi impossible : pas de connexion à Discord.'); }
  };
  const key = slug(name);
  let r = null, thread = 'none';
  const tid = await getThread(key);
  if (tid) {                                   // le fil du serveur existe déjà : tout y est posté
    r = await post('&thread_id=' + encodeURIComponent(tid), form());
    if (r.ok) thread = 'existing';
  }
  if (!r || (!r.ok && (r.status === 404 || r.status === 400))) {   // pas de fil (ou fil supprimé) : on le crée
    r = await post('', form({ thread_name: name }));
    if (r.ok) {
      thread = 'new';
      try { const j = await r.json(); if (j && j.channel_id) await setDoc(doc(db, 'discordthreads', key), { id: String(j.channel_id), name }); } catch (e) { /* le message est parti */ }
    } else if (r.status === 400) {               // salon texte classique : pas de fil possible, message normal
      r = await post('', form());
    }
  }
  if (!r.ok) {
    if (r.status === 404 || r.status === 401) throw new Error('Le salon Discord n’existe plus : demande à un admin de refaire le webhook.');
    if (r.status === 413) throw new Error('Image trop lourde pour Discord.');
    if (r.status === 429) throw new Error('Discord demande d’attendre un peu. Réessaie dans quelques secondes.');
    throw new Error('Discord a refusé l’envoi (erreur ' + r.status + ').');
  }
  audit('discord', o.companyId || null, null, name, 'tickets envoyés · ' + company);
  return { thread };
}

/* ---------- Lecture en direct ---------- */
export function watchWeek(key, cb, onErr, range) {
  const res = { marlowe: [], lsevent: [], dot: [], tickets: [], hours: [], resa: [] }, got = {};
  const out = () => ({ marlowe: res.marlowe, lsevent: res.lsevent, dot: res.dot, tickets: res.tickets, hours: res.hours, resa: res.resa });
  const stops = ['marlowe', 'lsevent', 'dot', 'tickets', 'hours'].map((c) => onSnapshot(collection(db, 'weeks', c + '-' + key, 'rows'), (snap) => {
    res[c] = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    got[c] = true; cb(out(), Object.assign({}, got));
  }, onErr));
  if (range) {                                   // réservations : rangées par date de réservation, pas par semaine de saisie
    stops.push(onSnapshot(query(collection(db, 'resa'), where('atMs', '>=', range.from), where('atMs', '<', range.to), orderBy('atMs')), (snap) => {
      res.resa = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
      got.resa = true; cb(out(), Object.assign({}, got));
    }, onErr));
  }
  return () => stops.forEach((s) => s());
}
export function watchRoster(cb, onErr) {
  return onSnapshot(collection(db, 'rosters', 'lsevent', 'people'), (snap) => cb(snap.docs.map((d) => Object.assign({ id: d.id }, d.data()))), onErr);
}
export function watchAudit(cb, onErr) {
  return onSnapshot(query(collection(db, 'audit'), orderBy('ts', 'desc'), limit(150)), (snap) => cb(snap.docs.map((d) => Object.assign({ id: d.id }, d.data()))), onErr);
}
export function watchUsers(cb, onErr) {
  return onSnapshot(collection(db, 'users'), (snap) => cb(snap.docs.map((d) => Object.assign({ id: d.id }, d.data())).filter((u) => !u.replacedBy)
    .map((u) => ({ id: u.id, evt: u.evt === true, username: u.username, displayName: u.displayName, role: u.role, grade: u.grade || 'stagiaire', active: u.active === true, mustChange: u.mustChange !== false, ver: u.ver || 1, idu: u.idu || '' }))), onErr);
}

/* ---------- Écritures ---------- */
const rowDoc = (company, week, id) => doc(db, 'weeks', company + '-' + week, 'rows', id);
const emptyDays = () => Object.fromEntries(DAYKEYS.map((k) => [k, false]));
const stamp = () => ({ ts: Date.now(), by: auth.currentUser.uid });

/* Captures : l'image réduite est rangée à part (collection shots) ; la ligne ne garde qu'une miniature. */
export async function saveShot(data) {
  if (typeof data !== 'string' || data.length > 600000) bad('Capture trop lourde.');
  const id = uid();
  await setDoc(doc(db, 'shots', id), { data, ts: Date.now(), by: auth.currentUser.uid });
  return id;
}
export async function getShot(id) {
  const s = await getDoc(doc(db, 'shots', String(id)));
  return s.exists() ? String(s.data().data || '') : '';
}
async function shotFields(shot) {
  if (!shot || !shot.full) return {};
  const f = { shot: await saveShot(shot.full) };
  if (typeof shot.thumb === 'string' && shot.thumb.length < 30000) f.thumb = shot.thumb;
  if (Number.isInteger(shot.ocr)) f.ocr = shot.ocr;
  return f;
}
export async function addMarlowe(week, name, tokens, menu, shot, server) {
  name = cleanStr(name, 60, 'Nom');
  if (!Number.isInteger(tokens) || tokens < 1 || tokens > 999) bad('Jetons invalides.');
  if (menu !== 'sushis' && menu !== 'karaage') bad('Menu invalide.');
  const t = Date.now();
  const extra = await shotFields(shot);
  if (typeof server === 'string' && server.trim()) extra.server = cleanStr(server, 60, 'Serveur');
  await setDoc(rowDoc('marlowe', week, uid()), { name, tokens, menu, createdAt: t, ...extra, ...stamp() });
  audit('add', 'marlowe', week, name, tokens + ' jeton' + (tokens > 1 ? 's' : '') + ' · ' + (menu === 'sushis' ? 'Sushis' : 'Karaage'));
}
export async function patchMarlowe(week, row, patch) {
  const d = {};
  let action, detail;
  if ('tokens' in patch) {
    if (!Number.isInteger(patch.tokens) || patch.tokens < 1 || patch.tokens > 999) bad('Jetons invalides.');
    d.tokens = patch.tokens; action = 'tokens'; detail = patch.tokens + ' jeton' + (patch.tokens > 1 ? 's' : '');
  }
  if ('menu' in patch) {
    if (patch.menu !== null && patch.menu !== 'sushis' && patch.menu !== 'karaage') bad('Menu invalide.');
    d.menu = patch.menu; action = 'menu'; detail = patch.menu === 'sushis' ? 'Sushis' : patch.menu === 'karaage' ? 'Karaage' : 'aucun menu';
  }
  await updateDoc(rowDoc('marlowe', week, row.id), { ...d, ...stamp() });
  audit(action, 'marlowe', week, row.name, detail);
}
export async function deleteRow(company, week, row) {
  await deleteDoc(rowDoc(company, week, row.id));
  audit('remove', company, week, row.name, '');
}

export async function addStaff(week, name, menu) {
  name = cleanStr(name, 60, 'Nom');
  if (menu !== 'bateau' && menu !== 'poulet') bad('Menu invalide.');
  const id = uid(), t = Date.now(), b = writeBatch(db);
  b.set(doc(db, 'rosters', 'lsevent', 'people', id), { name, menu, active: true, createdAt: t });
  b.set(rowDoc('lsevent', week, id), { name, menu, days: emptyDays(), createdAt: t, ...stamp() });
  await b.commit();
  audit('add', 'lsevent', week, name, menu === 'bateau' ? 'Menu Bateau' : 'Menu Poulet');
}
export async function patchLs(week, row, patch) {
  const days = Object.fromEntries(DAYKEYS.map((k) => [k, !!(row.days && row.days[k])]));
  let menu = row.menu === undefined ? null : row.menu, action, detail;
  if ('menu' in patch) {
    if (patch.menu !== null && patch.menu !== 'bateau' && patch.menu !== 'poulet') bad('Menu invalide.');
    menu = patch.menu; action = 'menu'; detail = menu === 'bateau' ? 'Menu Bateau' : menu === 'poulet' ? 'Menu Poulet' : 'aucun menu';
  }
  if ('days' in patch) {
    const diff = DAYKEYS.filter((k) => !!patch.days[k] !== days[k]);
    DAYKEYS.forEach((k) => { days[k] = patch.days[k] === true; });
    if (diff.length) { action = 'day'; detail = diff.map((k) => (days[k] ? 'coché ' : 'décoché ') + DAYLABEL[k]).join(', '); }
  }
  const data = { name: row.name, menu, days, ...stamp() };
  if (!row.hasRow) data.createdAt = Date.now();
  await setDoc(rowDoc('lsevent', week, row.id), data, { merge: true });
  if ('menu' in patch) await setDoc(doc(db, 'rosters', 'lsevent', 'people', row.id), { name: row.name, menu }, { merge: true });
  if (action) audit(action, 'lsevent', week, row.name, detail);
}
export async function removeStaff(week, row) {
  await setDoc(doc(db, 'rosters', 'lsevent', 'people', row.id), { name: row.name, active: false }, { merge: true });
  if (row.hasRow) await deleteDoc(rowDoc('lsevent', week, row.id));
  audit('remove', 'lsevent', week, row.name, 'retiré de la liste');
}

export async function addDot(week, o) {
  const d = { name: cleanStr(o.name, 60, 'Nom'), badge: true };
  if (o.menuId === 'autre') {
    d.menuId = 'autre'; d.label = cleanStr(o.label, 80, 'Description');
    if (!Number.isInteger(o.amount) || o.amount < 1 || o.amount > 1000000) bad('Montant invalide.');
    d.amount = o.amount;
  } else {
    const m = DOT_MENUS[o.menuId]; if (!m) bad('Menu invalide.');
    d.menuId = o.menuId; d.label = m.label; d.amount = m.price;
  }
  await setDoc(rowDoc('dot', week, uid()), { ...d, createdAt: Date.now(), ...stamp() });
  audit('add', 'dot', week, d.name, d.label + ' · ' + money(d.amount));
}

export async function addTickets(week, o) {
  const d = { name: cleanStr(o.name, 60, 'Serveur'), company: cleanStr(o.company, 60, 'Entreprise') };
  if (!Number.isInteger(o.count) || o.count < 1 || o.count > 9999) bad('Nombre de tickets invalide.');
  d.count = o.count;
  if (typeof o.date === 'string' && /^\d{2}\/\d{2}\/\d{4}$/.test(o.date)) d.date = o.date;
  Object.assign(d, await shotFields(o.shot));
  await setDoc(rowDoc('tickets', week, uid()), { ...d, createdAt: Date.now(), ...stamp() });
  audit('add', 'tickets', week, d.name, d.count + ' ticket' + (d.count > 1 ? 's' : '') + ' · ' + d.company);
}

export async function addHours(week, o) {
  const d = { name: cleanStr(o.name, 60, 'Prénom / Nom'), event: cleanStr(o.event, 80, 'Nom de l’évènement') };
  if (typeof o.date !== 'string' || !/^\d{2}\/\d{2}\/\d{4}$/.test(o.date)) bad('Date invalide.');
  const hm = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!hm.test(o.start) || !hm.test(o.end)) bad('Heures invalides.');
  const m = (t) => parseInt(t.slice(0, 2), 10) * 60 + parseInt(t.slice(3), 10);
  let mins = m(o.end) - m(o.start); if (mins <= 0) mins += 1440;
  if (mins < 1 || mins > 1440) bad('Durée invalide.');
  Object.assign(d, { date: o.date, start: o.start, end: o.end, minutes: mins });
  await setDoc(rowDoc('hours', week, uid()), { ...d, createdAt: Date.now(), ...stamp() });
  audit('add', 'hours', week, d.name, d.event + ' · ' + o.start + '-' + o.end);
}

/* ---------- Comptes (administrateurs) ---------- */
async function createAuthUser(email, password) {
  const cred = await createUserWithEmailAndPassword(secAuth, email, password);
  const id = cred.user.uid;
  await signOut(secAuth);
  return id;
}
export async function createUser(o) {
  const username = cleanUsername(o.username), displayName = cleanStr(o.displayName, 60, 'Nom affiché');
  const role = ['admin', 'vendeur', 'rsb', 'rh'].includes(o.role) ? o.role : 'staff', pw = checkPassword(o.password), idu = cleanIdu(o.idu, true);
  if ((await getDoc(doc(db, 'usernames', username))).exists()) bad('Cet identifiant existe déjà.');
  const email = username + DOMAIN, id = await createAuthUser(email, authPw(pw, idu)), b = writeBatch(db);
  b.set(doc(db, 'users', id), { username, displayName, role, active: true, mustChange: true, authEmail: email, ver: 1, idu, createdAt: Date.now() });
  b.set(doc(db, 'usernames', username), { email, uid: id, idu: true });
  await b.commit();
  audit('user-add', null, null, displayName, 'compte créé (' + (role === 'admin' ? 'admin' : role === 'vendeur' ? 'vendeur' : role === 'rsb' ? 'RS boutique' : role === 'rh' ? 'RH' : 'équipe') + ')');
}
export async function updateUser(user, patch) {
  const d = {}, ch = [];
  if ('displayName' in patch) { d.displayName = cleanStr(patch.displayName, 60, 'Nom affiché'); ch.push('nom'); }
  if ('role' in patch) { d.role = ['admin', 'vendeur', 'rsb', 'rh'].includes(patch.role) ? patch.role : 'staff'; ch.push('rôle ' + (d.role === 'admin' ? 'admin' : d.role === 'vendeur' ? 'vendeur' : d.role === 'rsb' ? 'RS boutique' : d.role === 'rh' ? 'RH' : 'équipe')); }
  if ('grade' in patch) { d.grade = ['stagiaire', 'vendeur', 'confirme'].includes(patch.grade) ? patch.grade : 'stagiaire'; ch.push('grade ' + d.grade); }
  if ('evt' in patch) { d.evt = !!patch.evt; ch.push(d.evt ? 'évènementiel' : 'plus évènementiel'); }
  if ('active' in patch) { d.active = !!patch.active; ch.push(d.active ? 'réactivé' : 'désactivé'); }
  await updateDoc(doc(db, 'users', user.id), d);
  audit('user-edit', null, null, user.displayName, ch.join(', '));
}
export async function removeUser(user, all) {
  if (user.active) bad('Désactive d’abord le compte.');
  const b = writeBatch(db);
  all.filter(u => u.username === user.username).forEach(u => b.delete(doc(db, 'users', u.id)));
  b.delete(doc(db, 'usernames', user.username));
  await b.commit();
  audit('user-edit', null, null, user.displayName, 'compte supprimé');
}
/* Sans serveur, un mot de passe ne peut pas être changé pour quelqu'un d'autre : on crée un nouveau compte pour le même identifiant et on désactive l'ancien. */
export async function resetUser(user, password, newIdu) {
  const pw = checkPassword(password), ver = (user.ver || 1) + 1;
  const idu = String(newIdu || '').trim() ? cleanIdu(newIdu, true) : (user.idu || '');
  const email = user.username + '+v' + ver + DOMAIN, id = await createAuthUser(email, authPw(pw, idu)), b = writeBatch(db);
  b.set(doc(db, 'users', id), { username: user.username, displayName: user.displayName, role: user.role, active: true, mustChange: true, authEmail: email, ver, idu, createdAt: Date.now() });
  b.update(doc(db, 'usernames', user.username), { email, uid: id, idu: !!idu });
  b.update(doc(db, 'users', user.id), { active: false, replacedBy: id });
  await b.commit();
  audit('user-edit', null, null, user.displayName, 'mot de passe réinitialisé');
}

/* ---------- Calendrier de l'avent : suivi des clients ---------- */
const cleanDays = (l) => Array.from(new Set((Array.isArray(l) ? l : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 24))).sort((a, b) => a - b);
export function watchAvent(cb, onErr) {
  return onSnapshot(collection(db, 'avent'), (snap) => cb(snap.docs.map((d) => Object.assign({ id: d.id }, d.data()))), onErr);
}
export async function addAventClient(o) {
  const nom = cleanStr(o.nom, 60, 'Nom'), prenom = cleanStr(o.prenom, 60, 'Prénom'), tel = String(o.tel || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (tel.length > 30) bad('Téléphone trop long.');
  await setDoc(doc(db, 'avent', uid()), { nom, prenom, tel, days: cleanDays(o.days), ...stamp() });
  audit('add', 'avent', null, prenom + ' ' + nom, 'Calendrier de l’avent');
}
export async function setAventDay(c, day, on) {
  if (!(Number.isInteger(day) && day >= 1 && day <= 24)) bad('Jour invalide.');
  await updateDoc(doc(db, 'avent', c.id), { days: on ? arrayUnion(day) : arrayRemove(day) });
  audit('day', 'avent', null, c.prenom + ' ' + c.nom, 'Calendrier de l’avent · jour ' + day + (on ? '' : ' (retiré)'));
}
export async function deleteAventClient(c) {
  await deleteDoc(doc(db, 'avent', c.id));
  audit('remove', 'avent', null, c.prenom + ' ' + c.nom, 'Calendrier de l’avent');
}
export async function importAvent(list) {
  if (!Array.isArray(list) || !list.length || list.length > 450) bad('Fichier invalide.');
  const b = writeBatch(db);
  list.forEach((o) => {
    const nom = cleanStr(o.nom, 60, 'Nom'), prenom = cleanStr(o.prenom, 60, 'Prénom'), tel = String(o.tel || '').replace(/\s+/g, ' ').trim().slice(0, 30);
    b.set(doc(db, 'avent', uid()), { nom, prenom, tel, days: cleanDays(o.days), ...stamp() });
  });
  await b.commit();
  audit('add', 'avent', null, list.length + ' clients', 'Import du suivi clients');
}

/* ---------- Démission ---------- */
export async function getDemUrl() {
  try { const s = await getDoc(doc(db, 'meta', 'demission')); return s.exists() ? String(s.data().url || '') : ''; } catch (e) { return ''; }
}
export async function setDemUrl(url) {
  url = String(url || '').trim();
  if (!HOOK.test(url)) throw new Error('Ce lien n’est pas une adresse de webhook Discord valide.');
  await setDoc(doc(db, 'meta', 'demission'), { url });
  audit('discord-config', null, null, '', 'salon Discord des démissions configuré');
}
export function demText(o) {
  const l = ['**Nom :** ' + absEsc(o.nom), '**Prénom :** ' + absEsc(o.prenom), '**Date de départ :** ' + dayFr(o.date, true)];
  if (o.motif) l.push('**Motif :** ' + absEsc(o.motif));
  l.push('', 'Merci pour votre travail au sein d’Umami Restaurant.');
  return l.join('\n');
}
export async function sendDemission(o) {
  const nom = cleanStr(o.nom, 60, 'Nom'), prenom = cleanStr(o.prenom, 60, 'Prénom');
  const motif = String(o.motif || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date) || isNaN(Date.parse(o.date))) bad('Choisis la date de départ.');
  const url = await getDemUrl();
  if (!url) throw new Error('Le salon Discord des démissions n’est pas encore configuré. Demande à un admin.');
  let resp;
  try {
    resp = await fetch(url + '?wait=true', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Démissions Umami', content: demText({ nom, prenom, date: o.date, motif }), allowed_mentions: { parse: [] } }) });
  } catch (e) { throw new Error('Envoi impossible : pas de connexion à Discord.'); }
  if (!resp.ok) {
    if (resp.status === 404 || resp.status === 401) throw new Error('Le salon Discord n’existe plus : demande à un admin de refaire le webhook.');
    if (resp.status === 429) throw new Error('Discord demande d’attendre un peu. Réessaie dans quelques secondes.');
    throw new Error('Discord a refusé l’envoi (erreur ' + resp.status + ').');
  }
  audit('demission', null, null, prenom + ' ' + nom, 'départ le ' + dayFr(o.date, true));
}

/* ---------- Absences ---------- */
export async function getAbsUrl() {
  try { const s = await getDoc(doc(db, 'meta', 'absences')); return s.exists() ? String(s.data().url || '') : ''; } catch (e) { return ''; }
}
export async function setAbsUrl(url) {
  url = String(url || '').trim();
  if (!HOOK.test(url)) throw new Error('Ce lien n’est pas une adresse de webhook Discord valide.');
  await setDoc(doc(db, 'meta', 'absences'), { url });
  audit('discord-config', null, null, '', 'salon Discord des absences configuré');
}
const absEsc = (t) => String(t || '').replace(/[*_~`|>\\]/g, '\\$&').replace(/@/g, '@\u200b');
const dayFr = (iso, withYear, withMonth) => new Date(iso + 'T12:00:00Z').toLocaleDateString('fr-FR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: withMonth === false ? undefined : 'long', year: withYear ? 'numeric' : undefined });
export function absDuree(from, to) {
  const n = Math.round((Date.parse(to + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / 86400000) + 1;
  const txt = from === to ? 'le ' + dayFr(from, true)
    : 'du ' + dayFr(from, from.slice(0, 4) !== to.slice(0, 4), from.slice(0, 7) !== to.slice(0, 7) || from.slice(0, 4) !== to.slice(0, 4)) + ' au ' + dayFr(to, true);
  return txt + ' (' + n + ' jour' + (n > 1 ? 's' : '') + ')';
}
export function absText(o) {
  return ['**Nom :** ' + absEsc(o.nom), '**Prénom :** ' + absEsc(o.prenom), '**Durée de l’absence :** ' + absDuree(o.from, o.to),
    'Merci de votre coopération.', '',
    '⚠️ **Attention à votre absence dans l’entreprise : des postes sont à pourvoir. Soyez vigilant, la RH peut procéder à des licenciements si la durée est trop longue**.'].join('\n');
}
export async function sendAbsence(o) {
  const nom = cleanStr(o.nom, 60, 'Nom'), prenom = cleanStr(o.prenom, 60, 'Prénom');
  const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
  if (!ok(o.from) || !ok(o.to)) bad('Choisis les dates de début et de fin.');
  if (o.to < o.from) bad('La date de fin est avant la date de début.');
  if ((Date.parse(o.to) - Date.parse(o.from)) / 86400000 > 365) bad('Durée trop longue.');
  const url = await getAbsUrl();
  if (!url) throw new Error('Le salon Discord des absences n’est pas encore configuré. Demande à un admin.');
  let resp;
  try {
    resp = await fetch(url + '?wait=true', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Absences Umami', content: absText({ nom, prenom, from: o.from, to: o.to }), allowed_mentions: { parse: [] } }) });
  } catch (e) { throw new Error('Envoi impossible : pas de connexion à Discord.'); }
  if (!resp.ok) {
    if (resp.status === 404 || resp.status === 401) throw new Error('Le salon Discord n’existe plus : demande à un admin de refaire le webhook.');
    if (resp.status === 429) throw new Error('Discord demande d’attendre un peu. Réessaie dans quelques secondes.');
    throw new Error('Discord a refusé l’envoi (erreur ' + resp.status + ').');
  }
  audit('absence', null, null, prenom + ' ' + nom, absDuree(o.from, o.to));
}

/* ---------- Hall of Fame + profils ---------- */
export function watchProfiles(cb, onErr) {
  return onSnapshot(collection(db, 'profiles'), (snap) => cb(snap.docs.map((d) => Object.assign({ id: d.id }, d.data()))), onErr);
}
export function watchFame(cb, onErr) {
  return onSnapshot(collection(db, 'fame'), (snap) => cb(snap.docs.map((d) => Object.assign({ id: d.id }, d.data()))), onErr);
}
export async function setMyPhoto(photo) {
  if (typeof photo !== 'string' || !/^data:image\/jpeg;base64,/.test(photo) || photo.length > 90000) bad('Photo invalide.');
  await setDoc(doc(db, 'profiles', auth.currentUser.uid), { name: me.displayName, photo, ts: Date.now() });
}
export async function removeMyPhoto() {
  await deleteDoc(doc(db, 'profiles', auth.currentUser.uid));
}
export async function setEotw(week, who, note, factures) {
  const nf = Math.floor(Number(factures));
  if (!(nf >= 0 && nf <= 100000)) bad('Nombre de factures invalide.');
  if (!/^\d{4}-W\d{2}$/.test(String(week))) bad('Semaine invalide.');
  who = cleanStr(who, 60, 'Nom');
  note = String(note || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  await setDoc(doc(db, 'fame', 'eotw-' + week), { kind: 'eotw', week, who, note, factures: nf, ts: Date.now(), by: auth.currentUser.uid });
  audit('add', null, week, who, 'Employé de la semaine');
}
export async function addRecord(o) {
  const title = cleanStr(o.title, 80, 'Titre'), value = cleanStr(o.value, 80, 'Record'), who = cleanStr(o.who, 200, 'Nom');
  const note = String(o.note || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  await setDoc(doc(db, 'fame', uid()), { kind: 'record', title, value, who, note, ts: Date.now(), by: auth.currentUser.uid });
  audit('add', null, null, title + ' : ' + who, 'Hall of Fame');
}
export async function deleteFame(f) {
  await deleteDoc(doc(db, 'fame', f.id));
  audit('remove', null, null, f.kind === 'eotw' ? f.who : f.title + ' : ' + f.who, 'Hall of Fame');
}

/* ---------- Pôle boutique ---------- */
export function watchBoutique(week, cb, onErr) {
  return onSnapshot(query(collection(db, 'boutique'), where('week', '==', week)), (snap) => cb(snap.docs.map((d) => Object.assign({ id: d.id }, d.data()))), onErr);
}
export async function setBoutique(week, name, total) {
  if (!/^\d{4}-W\d{2}$/.test(String(week))) bad('Semaine invalide.');
  name = cleanStr(name, 60, 'Vendeur');
  total = Math.round(Number(total));
  if (!(total >= 0 && total <= 1000000000)) bad('Total invalide.');
  const slug = name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'x';
  await setDoc(doc(db, 'boutique', week + '__' + slug), { week, name, total, ts: Date.now(), by: auth.currentUser.uid });
  audit('add', null, week, name, 'Boutique : total facturé ' + total + ' $');
}
export async function deleteBoutique(r) {
  await deleteDoc(doc(db, 'boutique', r.id));
  audit('remove', null, r.week, r.name, 'Boutique');
}

/* ---------- Planning évènements ---------- */
export async function getEvUrl() {
  try { const s = await getDoc(doc(db, 'meta', 'evenements')); return s.exists() ? String(s.data().url || '') : ''; } catch (e) { return ''; }
}
export async function setEvUrl(url) {
  url = String(url || '').trim();
  if (!HOOK.test(url)) throw new Error('Ce lien n’est pas une adresse de webhook Discord valide.');
  await setDoc(doc(db, 'meta', 'evenements'), { url });
  audit('discord-config', null, null, '', 'salon Discord des évènements configuré');
}
export function watchEvPlan(cb, onErr) {
  return onSnapshot(collection(db, 'evplan'), (snap) => cb(snap.docs.map((d) => Object.assign({ id: d.id }, d.data()))), onErr);
}
function evText(e, kind) {
  const [y, m, d] = e.date.split('-');
  const head = kind === 'rappel' ? '⏰ **Rappel évènement**' : '📅 **Nouvel évènement**';
  return head + '\n**' + absEsc(e.title) + '**\n**Date :** ' + d + '/' + m + '/' + y + (e.time ? ' à ' + e.time : '') + (e.place ? '\n**Lieu :** ' + absEsc(e.place) : '') + (e.note ? '\n' + absEsc(e.note) : '');
}
async function postEvent(e, kind) {
  const url = await getEvUrl();
  if (!url) throw new Error('Le salon Discord des évènements n’est pas configuré : demande à un admin (Paramètres).');
  const role = (await getDiscordCfg()).role;
  const ping = role ? '<@&' + role + '>\n' : '';
  let resp;
  try {
    resp = await fetch(url + '?wait=true', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Évènements Umami', content: ping + evText(e, kind), allowed_mentions: { roles: role ? [role] : [] } }) });
  } catch (x) { throw new Error('Envoi impossible : pas de connexion à Discord.'); }
  if (!resp.ok) {
    if (resp.status === 404 || resp.status === 401) throw new Error('Le salon Discord n’existe plus : demande à un admin de refaire le webhook.');
    if (resp.status === 429) throw new Error('Discord demande d’attendre un peu. Réessaie dans quelques secondes.');
    throw new Error('Discord a refusé le message (' + resp.status + ').');
  }
}
export async function addEvent(o) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(o.date))) bad('Date invalide.');
  const t = String(o.time || '').trim();
  if (t && !/^\d{2}:\d{2}$/.test(t)) bad('Heure invalide.');
  const clip = (v, n) => String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  const e = { date: o.date, time: t, title: cleanStr(o.title, 100, 'Titre'), place: clip(o.place, 100), note: clip(o.note, 400), ts: Date.now(), by: auth.currentUser.uid, byName: me.displayName };
  await setDoc(doc(db, 'evplan', uid()), e);
  audit('add', null, o.date, e.title, 'Planning évènements');
  if (o.announce) await postEvent(e, 'nouveau');
}
export async function remindEvent(e) { await postEvent(e, 'rappel'); }
export async function deleteEvent(e) {
  await deleteDoc(doc(db, 'evplan', e.id));
  audit('remove', null, e.date, e.title, 'Planning évènements');
}

/* ---------- Boîte à idées / signalements ---------- */
export async function getIdeaUrl() {
  try { const s = await getDoc(doc(db, 'meta', 'suggestions')); return s.exists() ? String(s.data().url || '') : ''; } catch (e) { return ''; }
}
export async function setIdeaUrl(url) {
  url = String(url || '').trim();
  if (!HOOK.test(url)) throw new Error('Ce lien n’est pas une adresse de webhook Discord valide.');
  await setDoc(doc(db, 'meta', 'suggestions'), { url });
  audit('discord-config', null, null, '', 'salon Discord des suggestions configuré');
}
export function ideaText(o) {
  return (o.kind === 'signalement' ? '🚨 **Signalement**' : '💡 **Suggestion**') + '\n**De :** ' + (o.anon ? 'Anonyme' : absEsc(o.from)) + '\n\n' + absEsc(o.text);
}
export async function sendIdea(o) {
  const kind = o.kind === 'signalement' ? 'signalement' : 'suggestion';
  const text = String(o.text || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
  if (text.length < 3) bad('Écris ton message.');
  if (text.length > 1000) bad('Message trop long (1000 caractères maximum).');
  const url = await getIdeaUrl();
  if (!url) throw new Error('Le salon Discord n’est pas encore configuré. Demande à un admin.');
  let resp;
  try {
    resp = await fetch(url + '?wait=true', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: kind === 'signalement' ? 'Signalements Umami' : 'Suggestions Umami', content: ideaText({ kind, text, anon: !!o.anon, from: me.displayName }), allowed_mentions: { parse: [] } }) });
  } catch (e) { throw new Error('Envoi impossible : pas de connexion à Discord.'); }
  if (!resp.ok) {
    if (resp.status === 404 || resp.status === 401) throw new Error('Le salon Discord n’existe plus : demande à un admin de refaire le webhook.');
    if (resp.status === 429) throw new Error('Discord demande d’attendre un peu. Réessaie dans quelques secondes.');
    throw new Error('Discord a refusé l’envoi (erreur ' + resp.status + ').');
  }
}

/* ---------- Demandes RS boutique ---------- */
export async function getReqUrl() {
  try { const s = await getDoc(doc(db, 'meta', 'demandes')); return s.exists() ? String(s.data().url || '') : ''; } catch (e) { return ''; }
}
export async function setReqUrl(url) {
  url = String(url || '').trim();
  if (!HOOK.test(url)) throw new Error('Ce lien n’est pas une adresse de webhook Discord valide.');
  await setDoc(doc(db, 'meta', 'demandes'), { url });
  audit('discord-config', null, null, '', 'salon Discord des demandes RS configuré');
}
const KINDS = { conge: 'Congé', materiel: 'Matériel', question: 'Question' };
export function watchDemandes(cb, onErr) {
  const q = me && me.role === 'vendeur' ? query(collection(db, 'demandes'), where('by', '==', auth.currentUser.uid)) : collection(db, 'demandes');
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => Object.assign({ id: d.id }, d.data()))), onErr);
}
export async function sendDemande(kind, text) {
  if (!KINDS[kind]) bad('Choisis le type de demande.');
  text = String(text || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').replace(/[ \t]+/g, ' ').trim();
  if (text.length < 3) bad('Écris ta demande.');
  if (text.length > 1000) bad('Demande trop longue (1 000 caractères maximum).');
  const url = await getReqUrl();
  if (!url) throw new Error('Le salon Discord des demandes n’est pas encore configuré. Demande à un admin.');
  const content = ['📩 **Nouvelle demande pour le RS boutique**', '**Vendeur :** ' + absEsc(me.displayName), '**Type :** ' + KINDS[kind], '**Demande :** ' + absEsc(text)].join('\n');
  let resp;
  try {
    resp = await fetch(url + '?wait=true', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Demandes RS Umami', content, allowed_mentions: { parse: [] } }) });
  } catch (e) { throw new Error('Envoi impossible : pas de connexion à Discord.'); }
  if (!resp.ok) {
    if (resp.status === 404 || resp.status === 401) throw new Error('Le salon Discord n’existe plus : demande à un admin de refaire le webhook.');
    if (resp.status === 429) throw new Error('Discord demande d’attendre un peu. Réessaie dans quelques secondes.');
    throw new Error('Discord a refusé l’envoi (erreur ' + resp.status + ').');
  }
  await setDoc(doc(db, 'demandes', uid()), { kind, text, name: me.displayName, status: 'pending', ts: Date.now(), by: auth.currentUser.uid });
  audit('add', null, null, me.displayName, 'Demande RS : ' + KINDS[kind]);
}
export async function setDemandeStatus(d, done) {
  await updateDoc(doc(db, 'demandes', d.id), done ? { status: 'done', doneBy: me.displayName, doneAt: Date.now() } : { status: 'pending', doneBy: '', doneAt: 0 });
  audit('add', null, null, d.name, 'Demande RS ' + (done ? 'traitée' : 'remise en attente'));
}
export async function deleteDemande(d) {
  await deleteDoc(doc(db, 'demandes', d.id));
  audit('remove', null, null, d.name, 'Demande RS');
}

/* ---------- Planning boutique ---------- */
const PLSLOTS = [];
for (let i = 0; i < 7; i++) for (const k of ['m', 'a', 's']) PLSLOTS.push('d' + i + k);
export function watchPlanning(week, cb, onErr) {
  return onSnapshot(query(collection(db, 'planning'), where('week', '==', week)), (snap) => cb(snap.docs.map((d) => Object.assign({ id: d.id }, d.data()))), onErr);
}
export async function setMySlots(week, slots) {
  if (!/^\d{4}-W\d{2}$/.test(String(week))) bad('Semaine invalide.');
  const l = PLSLOTS.filter((k) => (slots || []).includes(k));
  await setDoc(doc(db, 'planning', week + '__' + auth.currentUser.uid), { week, uid: auth.currentUser.uid, name: me.displayName, slots: l, ts: Date.now() });
}

/* ---------- Relevé d'heures boutique ---------- */
export function watchBoutHours(week, cb, onErr) {
  const q = me && me.role === 'vendeur' ? query(collection(db, 'boutiquehours'), where('week', '==', week), where('by', '==', auth.currentUser.uid)) : query(collection(db, 'boutiquehours'), where('week', '==', week));
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => Object.assign({ id: d.id }, d.data()))), onErr);
}
export async function addBoutHours(week, o) {
  if (!/^\d{4}-W\d{2}$/.test(String(week))) bad('Semaine invalide.');
  const t = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date) || !t.test(o.start) || !t.test(o.end)) bad('Choisis la date, l’heure de début et l’heure de fin.');
  const mn = (x) => +x.slice(0, 2) * 60 + +x.slice(3);
  let mins = mn(o.end) - mn(o.start);
  if (mins <= 0) mins += 1440;
  if (mins < 1 || mins > 960) bad('Durée invalide.');
  await setDoc(doc(db, 'boutiquehours', uid()), { week, name: me.displayName, date: o.date, start: o.start, end: o.end, mins, ts: Date.now(), by: auth.currentUser.uid });
  audit('add', null, week, me.displayName, 'Relevé d’heures boutique : ' + o.start + ' à ' + o.end);
}
export async function deleteBoutHours(r) {
  await deleteDoc(doc(db, 'boutiquehours', r.id));
  audit('remove', null, r.week, r.name, 'Relevé d’heures boutique');
}

/* ---------- RH : recrutement ---------- */
export async function getRhUrl() {
  try { const s = await getDoc(doc(db, 'rhhooks', auth.currentUser.uid)); return s.exists() ? String(s.data().url || '') : ''; } catch (e) { return ''; }
}
export async function getRhHooks() {
  const out = {};
  try { (await getDocs(collection(db, 'rhhooks'))).forEach((d) => { out[d.id] = String(d.data().url || ''); }); } catch (e) { /* admin seulement */ }
  return out;
}
export async function setRhUrl(userId, url) {
  url = String(url || '').trim();
  if (!HOOK.test(url)) throw new Error('Ce lien n’est pas une adresse de webhook Discord valide.');
  await setDoc(doc(db, 'rhhooks', String(userId)), { url });
  audit('discord-config', null, null, '', 'salon de recrutement configuré');
}
export function watchRecrut(cb, onErr) {
  return onSnapshot(collection(db, 'recrutements'), (snap) => cb(snap.docs.map((d) => Object.assign({ id: d.id }, d.data()))), onErr);
}
export function numEmoji(n) { return String(n).split('').map((c) => c + '\uFE0F\u20E3').join(''); }
export function recrutText(o) {
  return [numEmoji(o.num), 'Prénom Nom : ' + absEsc(o.nom), 'Age : ' + o.age, 'Numéro téléphone : ' + absEsc(o.tel), 'Numéro Bancaire : ' + absEsc(o.iban), 'ID Unique : ' + absEsc(o.idu)].join('\n');
}
export async function sendRecrut(o) {
  const clean1 = (v, max, lab) => cleanStr(v, max, lab);
  const nom = clean1(o.nom, 80, 'Prénom Nom'), tel = clean1(o.tel, 30, 'Numéro de téléphone'), iban = clean1(o.iban, 40, 'Numéro bancaire'), idu = clean1(o.idu, 30, 'ID Unique');
  const age = Math.floor(Number(o.age)), num = Math.floor(Number(o.num));
  if (!(age >= 10 && age <= 99)) bad('Âge invalide.');
  if (!(num >= 1 && num <= 9999)) bad('Numéro invalide.');
  const url = await getRhUrl();
  if (!url) throw new Error('Ton salon Discord de recrutement n’est pas encore configuré : demande à un admin (Paramètres).');
  let resp;
  try {
    resp = await fetch(url + '?wait=true', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Recrutement Umami', content: recrutText({ num, nom, age, tel, iban, idu }), allowed_mentions: { parse: [] } }) });
  } catch (e) { throw new Error('Envoi impossible : pas de connexion à Discord.'); }
  if (!resp.ok) {
    if (resp.status === 404 || resp.status === 401) throw new Error('Le salon Discord n’existe plus : demande à un admin de refaire le webhook (Paramètres).');
    if (resp.status === 429) throw new Error('Discord demande d’attendre un peu. Réessaie dans quelques secondes.');
    throw new Error('Discord a refusé l’envoi (erreur ' + resp.status + ').');
  }
  await setDoc(doc(db, 'recrutements', uid()), { nom, age, idu, num, by: auth.currentUser.uid, byName: me.displayName, ts: Date.now() });
  audit('add', null, null, nom, 'Recrutement n° ' + num);
}
export async function deleteRecrut(r) {
  await deleteDoc(doc(db, 'recrutements', r.id));
  audit('remove', null, null, r.nom, 'Recrutement n° ' + r.num);
}
