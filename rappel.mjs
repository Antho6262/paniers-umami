// Rappel Discord 30 minutes avant chaque réservation client (lancé toutes les 5 minutes par GitHub Actions).
const KEY = process.env.FIREBASE_API_KEY, PROJECT = process.env.FIREBASE_PROJECT;
const USER = process.env.BOT_USER, PASS = process.env.BOT_PASSWORD;
if (!KEY || !PROJECT || !USER || !PASS) { console.error('Configuration incomplète (secret BOT_PASSWORD manquant ?).'); process.exit(1); }

async function call(url, opt) {
  const r = await fetch(url, opt), t = await r.text();
  if (!r.ok) throw new Error(r.status + ' ' + url.split('?')[0] + ' ' + t.slice(0, 300));
  return t ? JSON.parse(t) : {};
}
const mdEsc = (t) => String(t || '').replace(/([\\*_~`|>])/g, '\\$1').replace(/@/g, '@\u200b');
const str = (f, k) => (f[k] && f[k].stringValue) || '';
const num = (f, k) => Number((f[k] && (f[k].integerValue ?? f[k].doubleValue)) || 0);
const bool = (f, k) => !!(f[k] && f[k].booleanValue);
function texte(f) {
  const [, m, d] = str(f, 'date').split('-'), [hh, mm] = str(f, 'time').split(':');
  const when = d + '/' + m + ' à ' + hh + 'h' + (mm === '00' ? '' : mm), persons = num(f, 'persons'), amount = num(f, 'amount').toLocaleString('fr-FR');
  return ['Salle/Table : **' + mdEsc(str(f, 'room')) + ' pour ' + persons + ' personne' + (persons > 1 ? 's' : '') + '**',
    'Nom et Prénom : **' + mdEsc(str(f, 'name')) + '**', 'Date et heure : **' + when + '**',
    'numéro de téléphone : **' + mdEsc(str(f, 'phone')) + '**', 'consommation : **' + mdEsc(str(f, 'conso')) + '**',
    bool(f, 'paid') ? '**Payement effectué : ' + amount + ' $**' : bool(f, 'deposit') ? '**Acompte versé : ' + amount + ' $**' : '**aucun payement Effectué**',
    'Reste à payer : **' + (f.due ? num(f, 'due').toLocaleString('fr-FR') + ' $' : 'à définir') + '**',
    '', '👥 *Serveurs : indiquez votre présence (✅ présent / ❌ absent) en réagissant à ce message.*'].join('\n');
}

const auth = await call('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + KEY, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: USER + '@paniers-umami.app', password: PASS, returnSecureToken: true })
});
const H = { Authorization: 'Bearer ' + auth.idToken, 'Content-Type': 'application/json' };
const base = 'https://firestore.googleapis.com/v1/projects/' + PROJECT + '/databases/(default)/documents';

const cfg = (await call(base + '/meta/discord', { headers: H }).catch(() => ({}))).fields || {};
const role = str(cfg, 'role');

async function reservations() {
  const url = str(cfg, 'url');
  if (!url) { console.log('Salon Discord des réservations non configuré.'); return; }
  
  const now = Date.now();
  const res = await call(base + ':runQuery', {
    method: 'POST', headers: H,
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'resa' }], where: { compositeFilter: { op: 'AND', filters: [
      { fieldFilter: { field: { fieldPath: 'atMs' }, op: 'GREATER_THAN_OR_EQUAL', value: { integerValue: String(now) } } },
      { fieldFilter: { field: { fieldPath: 'atMs' }, op: 'LESS_THAN_OR_EQUAL', value: { integerValue: String(now + 30 * 60000) } } }] } } } })
  });
  const docs = res.filter((x) => x.document).map((x) => x.document).filter((d) => !bool(d.fields, 'reminded'));
  console.log(docs.length + ' rappel(s) à envoyer.');
  for (const d of docs) {
    const f = d.fields, mins = Math.max(1, Math.round((num(f, 'atMs') - now) / 60000));
    await call(url + '?wait=true', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Réservations Umami', allowed_mentions: { roles: role ? [role] : [] },
        content: (role ? '<@&' + role + '>\n' : '') + '⏰ **Rappel : réservation dans ' + mins + ' minutes**\n' + texte(f) })
    });
    await call('https://firestore.googleapis.com/v1/' + d.name + '?updateMask.fieldPaths=reminded', {
      method: 'PATCH', headers: H, body: JSON.stringify({ fields: { reminded: { booleanValue: true } } })
    });
    console.log('Rappel envoyé : ' + str(f, 'name'));
  }
}

// ----- Évènements : rappel la veille (18h, heure de Paris) et 1 h avant -----
function offsetAt(ms) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(ms)).reduce((a, x) => (a[x.type] = x.value, a), {});
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
}
function parisMs(date, time) {
  const [y, m, d] = date.split('-').map(Number), [hh, mm] = (time || '00:00').split(':').map(Number);
  const g = Date.UTC(y, m - 1, d, hh, mm);
  return g - offsetAt(g - offsetAt(g));
}
const prevDay = (date) => { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10); };
function evTexte(f, titre) {
  const [y, m, d] = str(f, 'date').split('-'), time = str(f, 'time'), place = str(f, 'place'), note = str(f, 'note');
  return titre + '\n**' + mdEsc(str(f, 'title')) + '**\n**Date :** ' + d + '/' + m + '/' + y + (time ? ' à ' + time.replace(':', 'h').replace(/h00$/, 'h') : '') +
    (place ? '\n**Lieu :** ' + mdEsc(place) : '') + (note ? '\n' + mdEsc(note) : '');
}
async function evenements() {
  const url = str((await call(base + '/meta/evenements', { headers: H }).catch(() => ({}))).fields || {}, 'url');
  if (!url) { console.log('Salon Discord des évènements non configuré.'); return; }
  const list = (await call(base + '/evplan?pageSize=300', { headers: H })).documents || [];
  const now = Date.now();
  for (const d of list) {
    const f = d.fields, date = str(f, 'date'), time = str(f, 'time'), created = num(f, 'ts');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const start = parisMs(date, time || '23:59'), j1 = parisMs(prevDay(date), '18:00');
    const todo = [];
    if (!bool(f, 'rem1d') && now >= j1 && now < start && created < j1) todo.push(['rem1d', '⏰ **Rappel : évènement demain**']);
    if (time && !bool(f, 'rem1h') && now >= start - 3600000 && now < start && created < start - 3600000) todo.push(['rem1h', '⏰ **Rappel : évènement dans 1 heure**']);
    for (const [flag, titre] of todo) {
      await call(url + '?wait=true', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'Évènements Umami', allowed_mentions: { roles: role ? [role] : [] }, content: (role ? '<@&' + role + '>\n' : '') + evTexte(f, titre) })
      });
      await call('https://firestore.googleapis.com/v1/' + d.name + '?updateMask.fieldPaths=' + flag, {
        method: 'PATCH', headers: H, body: JSON.stringify({ fields: { [flag]: { booleanValue: true } } })
      });
      console.log('Rappel évènement (' + flag + ') : ' + str(f, 'title'));
    }
  }
}

let fail = 0;
for (const job of [reservations, evenements]) { try { await job(); } catch (e) { fail++; console.error(e.message); } }
if (fail) process.exit(1);
