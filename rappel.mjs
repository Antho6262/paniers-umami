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

const cfg = (await call(base + '/meta/discord', { headers: H })).fields || {};
const url = str(cfg, 'url'), role = str(cfg, 'role');
if (!url) { console.log('Salon Discord non configuré : rien à faire.'); process.exit(0); }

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
