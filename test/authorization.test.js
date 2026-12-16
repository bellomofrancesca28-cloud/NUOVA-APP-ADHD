// Test sulle autorizzazioni: ognuno vede solo i dati che gli spettano.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');

let t, tutor, otherTutor, patient, parent, otherParent;
before(async () => {
  t = await setup();
  tutor = await t.createLoggedIn({ email: 'tutor1@test.it', role: 'therapist' });
  otherTutor = await t.createLoggedIn({ email: 'tutor2@test.it', role: 'therapist' });
  patient = await t.createLoggedIn({ email: 'utente@test.it', role: 'patient' });
  parent = await t.createLoggedIn({ email: 'genitore@test.it', role: 'parent' });
  otherParent = await t.createLoggedIn({ email: 'genitore2@test.it', role: 'parent' });
  await t.pool.query("INSERT INTO patient_therapist (patient_id, therapist_id, status) VALUES ($1,$2,'active')", [patient.id, tutor.id]);
  await t.pool.query("INSERT INTO parent_child (parent_id, child_id, status) VALUES ($1,$2,'active')", [parent.id, patient.id]);
});
after(async () => { await t.stop(); });

test('senza login le API protette rispondono 401', async () => {
  const anon = t.client();
  for (const p of ['/api/auth/me', '/api/agenda/state/today', '/api/stats/summary', '/api/therapists/patients', '/api/family/children']) {
    assert.equal((await anon.get(p)).status, 401, p);
  }
});

test('un tutor vede i dati del proprio utente collegato', async () => {
  assert.equal((await tutor.client.get(`/api/checkins/patient/${patient.id}`)).status, 200);
  assert.equal((await tutor.client.get(`/api/stats/patient/${patient.id}`)).status, 200);
  assert.equal((await tutor.client.get(`/api/stats/patient/${patient.id}/overview`)).status, 200);
});

test('un tutor NON collegato non vede i dati di quell\'utente', async () => {
  for (const p of [`/api/checkins/patient/${patient.id}`, `/api/checkins/questionnaire/patient/${patient.id}`,
    `/api/stats/patient/${patient.id}`, `/api/stats/patient/${patient.id}/overview`]) {
    assert.equal((await otherTutor.client.get(p)).status, 403, p);
  }
});

test('un tutor con collegamento solo "in attesa" non vede i dati', async () => {
  const p2 = await t.createUser({ email: 'utente2@test.it', role: 'patient' });
  await t.pool.query("INSERT INTO patient_therapist (patient_id, therapist_id, status) VALUES ($1,$2,'pending')", [p2.id, tutor.id]);
  assert.equal((await tutor.client.get(`/api/checkins/patient/${p2.id}`)).status, 403);
});

test('un genitore vede solo i propri figli', async () => {
  assert.equal((await parent.client.get(`/api/family/children/${patient.id}/overview`)).status, 200);
  assert.equal((await otherParent.client.get(`/api/family/children/${patient.id}/overview`)).status, 403);
});

test('i ruoli sbagliati sono respinti (403)', async () => {
  assert.equal((await patient.client.get(`/api/stats/patient/${patient.id}`)).status, 403, 'un utente non usa le viste del tutor');
  assert.equal((await parent.client.get('/api/therapists/patients')).status, 403);
  assert.equal((await tutor.client.get('/api/family/children')).status, 403);
  assert.equal((await tutor.client.get('/api/therapists/')).status, 403, 'l\'elenco tutor è per gli utenti');
});

test('la risposta di /me non contiene campi riservati', async () => {
  const me = (await patient.client.get('/api/auth/me')).body.user;
  for (const k of ['password_hash', 'approval_token', 'session_version']) {
    assert.ok(!(k in me), `${k} non deve uscire dal server`);
  }
});

test('un account con email non confermata non entra anche con cookie valido', async () => {
  const u = await t.createLoggedIn({ email: 'x@test.it', role: 'patient' });
  await t.pool.query('UPDATE users SET email_verified_at = NULL WHERE id = $1', [u.id]);
  assert.equal((await u.client.get('/api/auth/me')).status, 401);
});

test('un tutor non approvato è bloccato anche con cookie valido', async () => {
  const u = await t.createLoggedIn({ email: 'tutor3@test.it', role: 'therapist' });
  await t.pool.query('UPDATE users SET approved = 0 WHERE id = $1', [u.id]);
  assert.equal((await u.client.get('/api/auth/me')).status, 403);
});
