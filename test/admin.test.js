// Test dell'area admin: creazione da riga di comando, accesso con MFA,
// separazione dai dati clinici, azioni sugli account, registro di audit.
// Vedi server/routes/admin.js e la documentazione di progetto.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');
const mfa = require('../server/mfa');

let t, admin, secret, recoveryCodes, patient, tutor;
const pause = (ms) => new Promise(r => setTimeout(r, ms));

// Codici TOTP: ogni intervallo di 30 secondi si può usare una sola volta, e il
// server accetta l'intervallo precedente, quello attuale e il successivo.
// Per non dipendere dall'orologio usiamo gli intervalli in ordine crescente.
let nextStepOffset = -1;
function nextCode() {
  if (nextStepOffset > 1) throw new Error('Codici TOTP esauriti in questo intervallo');
  return mfa.codeAt(secret, mfa.currentStep() + nextStepOffset++);
}

before(async () => {
  t = await setup();
  patient = await t.createLoggedIn({ email: 'utente@test.it', role: 'patient', name: 'Paola Utente' });
  tutor = await t.createLoggedIn({ email: 'tutor@test.it', role: 'therapist', name: 'Tito Tutor' });
  await t.pool.query("INSERT INTO patient_therapist (patient_id, therapist_id, status) VALUES ($1,$2,'active')", [patient.id, tutor.id]);
});
after(async () => { await t.stop(); });

test('nessuno si registra come admin dall\'app', async () => {
  const r = await t.client().post('/api/auth/register', {
    email: 'furbo@test.it', password: 'password1', role: 'admin', name: 'Furbo',
    birthDate: '1990-01-01', phone: '+39 333 1234567',
  });
  assert.equal(r.status, 400);
});

test('l\'admin si crea da riga di comando e riceve il link per la password', async () => {
  const r = await t.runCli(['create', '--email', 'Admin1@test.local', '--name', 'Ada_Admin']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Admin creato: admin1@test\.local/);
  const m = r.out.match(/#reimposta-password=([A-Za-z0-9_-]+)/);
  assert.ok(m, 'il link deve comparire (invio email non configurato nei test)');
  const reset = await t.client().post('/api/auth/reset-password', { token: m[1], password: 'adminpass1' });
  assert.equal(reset.status, 200);
  const dup = await t.runCli(['create', '--email', 'utente@test.it', '--name', 'X']);
  assert.notEqual(dup.code, 0, 'un admin deve avere un account dedicato');
});

test('login admin: nessuna sessione normale, solo il passo MFA', async () => {
  admin = t.client();
  const r = await admin.post('/api/auth/login', { email: 'admin1@test.local', password: 'adminpass1' });
  assert.equal(r.status, 200);
  assert.equal(r.body.admin, true);
  assert.equal(r.body.mfaSetup, true);
  assert.equal(admin.hasCookie('adhd_coach_token'), false);
  assert.equal(admin.hasCookie('adhd_admin_mfa'), true);
  assert.equal((await admin.get('/api/auth/me')).status, 401);
  assert.equal((await admin.get('/api/admin/users')).status, 401, 'senza MFA niente area admin');
  assert.equal((await admin.get('/api/admin/session')).body.state, 'mfa_setup');
});

test('configurazione MFA: codice sbagliato rifiutato, poi codici di recupero', async () => {
  const s = await admin.post('/api/admin/mfa/setup');
  assert.equal(s.status, 200);
  assert.match(s.body.qr, /^data:image\/svg\+xml;base64,/);
  secret = s.body.secret;
  const row = (await t.pool.query("SELECT mfa_secret_enc FROM users WHERE email = 'admin1@test.local'")).rows[0];
  assert.ok(!row.mfa_secret_enc.includes(secret.replace(/ /g, '')), 'il segreto nel database deve essere cifrato');

  assert.equal((await admin.post('/api/admin/mfa/confirm', { code: '000000' })).status, 400);
  const ok = await admin.post('/api/admin/mfa/confirm', { code: nextCode() });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  recoveryCodes = ok.body.recoveryCodes;
  assert.equal(recoveryCodes.length, 10);
  assert.equal(admin.hasCookie('adhd_admin_session'), true);
  assert.equal((await admin.get('/api/admin/users')).status, 200);
});

test('l\'admin non vede dati clinici: le API dell\'app gli sono chiuse', async () => {
  for (const p of ['/api/auth/me', '/api/agenda/state/today', '/api/stats/summary', '/api/therapists/patients',
    `/api/checkins/patient/${patient.id}`, `/api/stats/patient/${patient.id}`, '/api/messages']) {
    const r = await admin.get(p);
    assert.ok([401, 403].includes(r.status), `${p} -> ${r.status}`);
  }
  const { body } = await admin.get('/api/admin/users');
  const u = body.users.find(x => x.email === 'utente@test.it');
  assert.deepEqual(Object.keys(u).sort(), ['created_at', 'disabled_at', 'disabled_reason', 'email', 'id', 'name', 'role', 'status']);
});

test('utenti e tutor non accedono all\'area admin', async () => {
  assert.equal((await patient.client.get('/api/admin/users')).status, 401);
  assert.equal((await tutor.client.get('/api/admin/audit')).status, 401);
  assert.equal((await t.client().get('/api/admin/users')).status, 401);
});

test('accesso successivo: codice MFA monouso e codice di recupero monouso', async () => {
  const c = t.client();
  await c.post('/api/auth/login', { email: 'admin1@test.local', password: 'adminpass1' });
  assert.equal((await c.get('/api/admin/session')).body.state, 'mfa_verify');
  const code = nextCode();
  assert.equal((await c.post('/api/admin/mfa/verify', { code })).status, 200);

  const c2 = t.client();
  await c2.post('/api/auth/login', { email: 'admin1@test.local', password: 'adminpass1' });
  assert.equal((await c2.post('/api/admin/mfa/verify', { code })).status, 400, 'lo stesso codice non vale due volte');
  assert.equal((await c2.post('/api/admin/mfa/verify', { recoveryCode: recoveryCodes[0].toLowerCase() })).status, 200);

  const c3 = t.client();
  await c3.post('/api/auth/login', { email: 'admin1@test.local', password: 'adminpass1' });
  assert.equal((await c3.post('/api/admin/mfa/verify', { recoveryCode: recoveryCodes[0] })).status, 400, 'codice di recupero già usato');
});

test('disattivare chiude subito le sessioni e blocca il login; riattivare lo sblocca', async () => {
  const r = await admin.post(`/api/admin/users/${patient.id}/disable`, { reason: 'Prova di disattivazione' });
  assert.equal(r.status, 200);
  assert.equal((await patient.client.get('/api/auth/me')).status, 401);
  const login = await t.client().post('/api/auth/login', { email: 'utente@test.it', password: 'password1' });
  assert.equal(login.status, 403);
  assert.equal(login.body.code, 'ACCOUNT_DISABLED');
  assert.equal((await admin.post(`/api/admin/users/${patient.id}/enable`)).status, 200);
  const again = t.client();
  assert.equal((await again.post('/api/auth/login', { email: 'utente@test.it', password: 'password1' })).status, 200);
  patient.client = again;
});

test('reset accessi: sessioni chiuse e link per la nuova password', async () => {
  const before = t.lastToken('reimposta-password');
  assert.equal((await admin.post(`/api/admin/users/${patient.id}/reset-access`)).status, 200);
  assert.equal((await patient.client.get('/api/auth/me')).status, 401);
  await pause(200);
  const token = t.lastToken('reimposta-password');
  assert.ok(token && token !== before);
  assert.equal((await t.client().post('/api/auth/reset-password', { token, password: 'nuovapass1' })).status, 200);
  const c = t.client();
  assert.equal((await c.post('/api/auth/login', { email: 'utente@test.it', password: 'nuovapass1' })).status, 200);
  patient.client = c;
});

test('un admin non può agire su un altro admin dall\'area web', async () => {
  await t.runCli(['create', '--email', 'admin2@test.local', '--name', 'Bruno_Admin']);
  const id = (await t.pool.query("SELECT id FROM users WHERE email = 'admin2@test.local'")).rows[0].id;
  for (const a of ['disable', 'close-sessions', 'reset-access']) {
    assert.equal((await admin.post(`/api/admin/users/${id}/${a}`)).status, 403, a);
  }
});

test('approvazione e rifiuto dei tutor dall\'area admin; i tutor in attesa non sono scelti dagli utenti', async () => {
  const a = await t.createUser({ email: 'nuovo-tutor@test.it', role: 'therapist', name: 'Nuovo Tutor', approved: 0 });
  const b = await t.createUser({ email: 'altro-tutor@test.it', role: 'therapist', name: 'Altro Tutor', approved: 0 });
  const p2 = await t.createLoggedIn({ email: 'utente2@test.it', role: 'patient' });
  const list = await p2.client.get('/api/therapists');
  assert.ok(!list.body.therapists.some(x => x.id === a.id), 'un tutor in attesa non deve comparire nell\'elenco');

  const pending = await admin.get('/api/admin/tutors/pending');
  assert.deepEqual(pending.body.tutors.map(x => x.id).sort(), [a.id, b.id].sort());
  assert.equal((await admin.post(`/api/admin/tutors/${a.id}/approve`)).status, 200);
  assert.equal((await t.client().post('/api/auth/login', { email: 'nuovo-tutor@test.it', password: 'password1' })).status, 200);
  assert.equal((await admin.post(`/api/admin/tutors/${b.id}/reject`, { reason: 'Documenti incompleti' })).status, 200);
  assert.equal((await t.pool.query('SELECT id FROM users WHERE id = $1', [b.id])).rowCount, 0);
  assert.equal((await admin.post(`/api/admin/tutors/${b.id}/approve`)).status, 404);
});

test('la richiesta di approvazione di un nuovo tutor va agli admin attivi', async () => {
  const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 prova').toString('base64');
  const r = await t.client().post('/api/auth/register', {
    email: 'candidato@test.it', password: 'password1', role: 'therapist', name: 'Carla Candidata',
    specialty: 'Psicologia', bio: 'Formazione di prova', orderNumber: 'AB123', cvBase64: pdf,
  });
  assert.equal(r.status, 200);
  await pause(200);
  const out0 = t.output().length;
  assert.equal((await t.client().post('/api/auth/verify-email', { token: t.lastToken('verifica-email') })).status, 200);
  await pause(300);
  const out = t.output().slice(out0);
  assert.match(out, /A: admin1@test\.local \nOggetto: Nuova richiesta account Tutor/);
  assert.doesNotMatch(out, /A: admin2@test\.local/, 'admin2 non ha ancora configurato la MFA');
  assert.doesNotMatch(out, /A: admin@test\.local/, 'ADMIN_EMAIL è solo il ripiego');
});

test('il registro di audit raccoglie le azioni ed è in sola aggiunta', async () => {
  const { body } = await admin.get('/api/admin/audit?limit=500');
  const actions = body.entries.map(e => e.action);
  for (const a of ['admin_creato', 'accesso_password_ok', 'mfa_configurata', 'mfa_ok', 'mfa_errata', 'mfa_codice_recupero_usato',
    'account_disattivato', 'account_riattivato', 'reset_accessi', 'tutor_approvato', 'tutor_rifiutato']) {
    assert.ok(actions.includes(a), `manca ${a}`);
  }
  const dis = body.entries.find(e => e.action === 'account_disattivato');
  assert.equal(dis.admin_email, 'admin1@test.local');
  assert.equal(dis.target_email, 'utente@test.it');
  assert.equal(dis.details.motivo, 'Prova di disattivazione');
  assert.equal(body.entries.find(e => e.action === 'admin_creato').source, 'cli');

  await assert.rejects(t.pool.query("UPDATE admin_audit_log SET action = 'x'"), /solo aggiunte/);
  await assert.rejects(t.pool.query('DELETE FROM admin_audit_log'), /solo aggiunte/);
  await assert.rejects(t.pool.query('TRUNCATE admin_audit_log'), /solo aggiunte/);
});

test('reset della MFA da riga di comando: sessioni chiuse, si riconfigura al prossimo accesso', async () => {
  const r = await t.runCli(['reset-mfa', '--email', 'admin1@test.local']);
  assert.equal(r.code, 0, r.out);
  assert.equal((await admin.get('/api/admin/users')).status, 401);
  const c = t.client();
  await c.post('/api/auth/login', { email: 'admin1@test.local', password: 'adminpass1' });
  assert.equal((await c.get('/api/admin/session')).body.state, 'mfa_setup');
});

test('admin disattivato da riga di comando non entra', async () => {
  assert.equal((await t.runCli(['disable', '--email', 'admin2@test.local'])).code, 0);
  const r = await t.client().post('/api/auth/login', { email: 'admin2@test.local', password: 'qualsiasi1' });
  assert.equal(r.status, 401, 'password sbagliata: nessun indizio sullo stato');
});
