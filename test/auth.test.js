// Test di registrazione, conferma email, login e recupero password.
// Vedi la spiegazione dei flussi in server/routes/auth.js e nella documentazione (§7).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');

let t;
before(async () => { t = await setup(); });
after(async () => { await t.stop(); });

const adult = (email) => ({
  email, password: 'password1', role: 'patient', name: 'Anna', ageRange: 'adult',
  birthDate: '1990-01-01', phone: '+39 333 1234567',
});
const pause = (ms) => new Promise(r => setTimeout(r, ms));

test('la registrazione NON fa entrare: serve prima confermare l\'email', async () => {
  const c = t.client();
  const r = await c.post('/api/auth/register', adult('anna@test.it'));
  assert.equal(r.status, 200);
  assert.equal(r.body.verificationSent, true);
  assert.equal(c.hasCookie(), false, 'nessun cookie di sessione dopo la registrazione');
  assert.equal((await c.get('/api/auth/me')).status, 401);
});

test('il login prima della conferma è rifiutato con code EMAIL_NOT_VERIFIED', async () => {
  const r = await t.client().post('/api/auth/login', { email: 'anna@test.it', password: 'password1' });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'EMAIL_NOT_VERIFIED');
});

test('il link di conferma fa entrare, ed è monouso', async () => {
  await pause(200);
  const token = t.lastToken('verifica-email');
  assert.ok(token, 'il link di conferma deve comparire nell\'email');
  const c = t.client();
  const ok = await c.post('/api/auth/verify-email', { token });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.verified, true);
  assert.equal((await c.get('/api/auth/me')).status, 200, 'dopo la conferma si è collegati');
  const again = await t.client().post('/api/auth/verify-email', { token });
  assert.equal(again.status, 400, 'il secondo uso dello stesso link deve fallire');
});

test('un codice di conferma inventato o malformato è rifiutato', async () => {
  const c = t.client();
  assert.equal((await c.post('/api/auth/verify-email', { token: 'A'.repeat(43) })).status, 400);
  assert.equal((await c.post('/api/auth/verify-email', { token: 'x' })).status, 400);
  assert.equal((await c.post('/api/auth/verify-email', {})).status, 400);
});

test('dopo la conferma il login funziona; la password sbagliata no', async () => {
  const c = t.client();
  assert.equal((await c.post('/api/auth/login', { email: 'ANNA@test.it', password: 'password1' })).status, 200);
  assert.equal((await t.client().post('/api/auth/login', { email: 'anna@test.it', password: 'sbagliata1' })).status, 401);
});

test('registrare due volte la stessa email è rifiutato', async () => {
  const r = await t.client().post('/api/auth/register', adult('anna@test.it'));
  assert.equal(r.status, 409);
});

test('"invia di nuovo" risponde uguale per email esistenti e inesistenti', async () => {
  const a = await t.client().post('/api/auth/resend-verification', { email: 'anna@test.it' });
  const b = await t.client().post('/api/auth/resend-verification', { email: 'non-esiste@test.it' });
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.deepEqual(a.body, b.body);
});

test('"nuovo invio" annulla il link precedente', async () => {
  await t.client().post('/api/auth/register', adult('bea@test.it'));
  await pause(200);
  const first = t.lastToken('verifica-email');
  await t.client().post('/api/auth/resend-verification', { email: 'bea@test.it' });
  await pause(200);
  const second = t.lastToken('verifica-email');
  assert.notEqual(first, second);
  assert.equal((await t.client().post('/api/auth/verify-email', { token: first })).status, 400, 'il vecchio link non vale più');
  assert.equal((await t.client().post('/api/auth/verify-email', { token: second })).status, 200);
});

test('un link di conferma scaduto è rifiutato', async () => {
  await t.client().post('/api/auth/register', adult('carla@test.it'));
  await pause(200);
  const token = t.lastToken('verifica-email');
  await t.pool.query("UPDATE email_tokens SET expires_at = now() - interval '1 minute' WHERE used_at IS NULL");
  assert.equal((await t.client().post('/api/auth/verify-email', { token })).status, 400);
});

test('password dimenticata: stessa risposta per email esistenti e inesistenti', async () => {
  const a = await t.client().post('/api/auth/forgot-password', { email: 'anna@test.it' });
  const b = await t.client().post('/api/auth/forgot-password', { email: 'fantasma@test.it' });
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, b.body);
  await pause(200);
  assert.ok(t.lastToken('reimposta-password'));
  assert.equal((await t.client().post('/api/auth/forgot-password', {})).status, 400);
});

test('reset password: cambia la password, chiude le altre sessioni, è monouso', async () => {
  const phone = t.client();
  assert.equal((await phone.post('/api/auth/login', { email: 'anna@test.it', password: 'password1' })).status, 200);
  assert.equal((await phone.get('/api/auth/me')).status, 200);

  await t.client().post('/api/auth/forgot-password', { email: 'anna@test.it' });
  await pause(200);
  const token = t.lastToken('reimposta-password');

  // Una password troppo corta non deve "bruciare" il link.
  assert.equal((await t.client().post('/api/auth/reset-password', { token, password: 'corta' })).status, 400);

  const ok = await t.client().post('/api/auth/reset-password', { token, password: 'nuovapass1' });
  assert.equal(ok.status, 200, 'il link era ancora valido dopo il tentativo con password corta');

  assert.equal((await phone.get('/api/auth/me')).status, 401, 'la sessione aperta prima del reset deve essere chiusa');
  assert.equal((await t.client().post('/api/auth/login', { email: 'anna@test.it', password: 'password1' })).status, 401);
  assert.equal((await t.client().post('/api/auth/login', { email: 'anna@test.it', password: 'nuovapass1' })).status, 200);
  assert.equal((await t.client().post('/api/auth/reset-password', { token, password: 'altrapass1' })).status, 400, 'link già usato');
  assert.match(t.output(), /La tua password è stata cambiata|password è stata cambiata/i, 'email di avviso inviata');
});

test('un link di reset scaduto è rifiutato', async () => {
  await t.client().post('/api/auth/forgot-password', { email: 'anna@test.it' });
  await pause(200);
  const token = t.lastToken('reimposta-password');
  await t.pool.query("UPDATE email_tokens SET expires_at = now() - interval '1 minute' WHERE used_at IS NULL");
  assert.equal((await t.client().post('/api/auth/reset-password', { token, password: 'unaltra123' })).status, 400);
});

test('i codici nel database sono salvati come impronta, non in chiaro', async () => {
  const { rows } = await t.pool.query('SELECT token_hash FROM email_tokens');
  assert.ok(rows.length > 0);
  for (const r of rows) assert.match(r.token_hash, /^[0-9a-f]{64}$/);
  const token = t.lastToken('reimposta-password');
  assert.ok(!rows.some(r => r.token_hash === token));
});

test('tutor: la richiesta all\'amministratrice parte solo dopo la conferma email', async () => {
  const pdf = Buffer.from('%PDF-1.4 finto').toString('base64');
  const c = t.client();
  const r = await c.post('/api/auth/register', {
    email: 'tutor@test.it', password: 'password1', role: 'therapist', name: 'Dott Tutor',
    specialty: 'Psicologia', bio: 'Formazione', orderNumber: '123', cvBase64: `data:application/pdf;base64,${pdf}`,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.pendingApproval, true);
  await pause(200);
  assert.ok(!t.output().includes('LINK PER APPROVARE IL TUTOR'), 'prima della conferma nessuna richiesta all\'amministratrice');

  const v = await c.post('/api/auth/verify-email', { token: t.lastToken('verifica-email') });
  assert.equal(v.body.pendingApproval, true);
  assert.equal(c.hasCookie(), false, 'il tutor non entra finché non è approvato');
  await pause(300);
  assert.ok(t.output().includes('LINK PER APPROVARE IL TUTOR'), 'dopo la conferma la richiesta parte');

  const login = await t.client().post('/api/auth/login', { email: 'tutor@test.it', password: 'password1' });
  assert.equal(login.status, 403, 'tutor non approvato non può accedere');
});

test('limite: troppe richieste di "password dimenticata" per la stessa email', async () => {
  const codes = [];
  for (let i = 0; i < 5; i++) {
    codes.push((await t.client().post('/api/auth/forgot-password', { email: 'spam@test.it' })).status);
  }
  assert.ok(codes.includes(429), `almeno una richiesta deve essere bloccata, ottenuto: ${codes}`);
});

test('limite: troppi login falliti per lo stesso account', async () => {
  const codes = [];
  for (let i = 0; i < 12; i++) {
    codes.push((await t.client().post('/api/auth/login', { email: 'vittima@test.it', password: 'sbagliata' + i })).status);
  }
  assert.ok(codes.includes(429), `almeno un tentativo deve essere bloccato, ottenuto: ${codes}`);
});
