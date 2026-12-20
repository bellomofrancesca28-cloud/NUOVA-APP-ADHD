// routes/admin.js — API dell'area admin (/api/admin/...).
//
// Cosa può fare un admin (prima versione, decisa il 20/12/2026):
//  - vedere l'elenco degli account: nome, email, ruolo, stato, data di creazione.
//    MAI contenuti clinici (agenda, diario, check-in, messaggi, statistiche) né
//    i collegamenti tutor <-> utente;
//  - approvare o rifiutare i tutor in attesa, aprendo il CV;
//  - disattivare e riattivare un account (le sessioni si chiudono subito, i
//    dati restano);
//  - reset degli accessi: chiudere le sessioni su tutti i dispositivi e
//    spedire il link per scegliere una nuova password, o rispedire l'email di
//    conferma. L'admin non vede e non sceglie mai la password di nessuno;
//  - leggere il registro di audit.
// Un admin NON può agire su un altro admin da qui: gli admin si gestiscono solo
// da riga di comando (server/admin-cli.js), così un account admin rubato non
// può chiudere fuori gli altri.
// Ogni azione finisce nel registro di audit, nella stessa transazione
// dell'azione: se il registro non si può scrivere, l'azione non avviene.
const QRCode = require('qrcode');
const db = require('../db');
const storage = require('../storage');
const { Router } = require('../helpers');
const adminAuth = require('../admin-auth');
const mfa = require('../mfa');
const audit = require('../audit');
const emailTokens = require('../email-tokens');
const authEmails = require('../auth-emails');
const tutorApproval = require('../tutor-approval');
const { appBaseUrl } = require('../app-url');
const security = require('../security');

const router = Router();
const { requireAdmin, requireAdminPending } = adminAuth;
const A = audit.ACTIONS;

// Nessuna risposta dell'area admin va in cache (browser o proxy).
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// ===================== ACCESSO E MFA =====================

// Stato dell'accesso, per decidere cosa mostrare nella pagina /admin.
router.get('/session', async (req, res) => {
  const s = await adminAuth.sessionState(req);
  res.json({ state: s.state, admin: s.admin ? { name: s.admin.name, email: s.admin.email } : null });
});

// Configurazione MFA, passo 1: genera il segreto e il QR code.
// Possibile solo con la password appena verificata e MFA non ancora attiva.
router.post('/mfa/setup', requireAdminPending, async (req, res) => {
  if (req.admin.mfa_enabled_at) return res.status(409).json({ error: 'L\'autenticazione a due fattori è già configurata.' });
  const secret = mfa.generateSecret();
  await db.run('UPDATE users SET mfa_secret_enc = ?, mfa_last_step = NULL WHERE id = ? AND mfa_enabled_at IS NULL',
    mfa.encrypt(secret), req.admin.id);
  const uri = mfa.otpauthUri(secret, req.admin.email);
  const svg = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.json({
    qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
    secret: secret.replace(/(.{4})/g, '$1 ').trim(), // per l'inserimento a mano
  });
});

// Configurazione MFA, passo 2: l'admin conferma con il primo codice.
// Restituisce i 10 codici di recupero (mostrati una sola volta) e apre la sessione.
router.post('/mfa/confirm', ...security.mfaLimiters, requireAdminPending, async (req, res) => {
  if (req.admin.mfa_enabled_at) return res.status(409).json({ error: 'L\'autenticazione a due fattori è già configurata.' });
  if (!req.admin.mfa_secret_enc) return res.status(400).json({ error: 'Prima genera il QR code.' });
  const step = mfa.verifyCode(mfa.decrypt(req.admin.mfa_secret_enc), req.body && req.body.code, req.admin.mfa_last_step);
  if (step == null) {
    await audit.log({ req, admin: req.admin, action: A.MFA_FAIL, target: req.admin, details: { fase: 'configurazione' } });
    return res.status(400).json({ error: 'Codice non corretto. Controlla che l\'ora del telefono sia giusta e riprova.' });
  }
  const codes = mfa.generateRecoveryCodes();
  await db.tx(async tx => {
    await tx.run('UPDATE users SET mfa_enabled_at = now(), mfa_last_step = ? WHERE id = ?', step, req.admin.id);
    await tx.run('DELETE FROM mfa_recovery_codes WHERE user_id = ?', req.admin.id);
    for (const c of codes) {
      await tx.run('INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES (?, ?)', req.admin.id, mfa.hashRecoveryCode(c));
    }
    await audit.log({ conn: tx, req, admin: req.admin, action: A.MFA_SETUP_DONE, target: req.admin });
  });
  adminAuth.setSessionCookie(res, req.admin);
  res.json({ ok: true, recoveryCodes: codes });
});

// Accesso con MFA già configurata: codice a 6 cifre oppure codice di recupero.
router.post('/mfa/verify', ...security.mfaLimiters, requireAdminPending, async (req, res) => {
  const admin = req.admin;
  if (!admin.mfa_enabled_at) return res.status(409).json({ error: 'Prima configura l\'autenticazione a due fattori.' });
  const { code, recoveryCode } = req.body || {};

  if (recoveryCode) {
    const used = await db.tx(async tx => {
      const row = await tx.get(
        'UPDATE mfa_recovery_codes SET used_at = now() WHERE user_id = ? AND code_hash = ? AND used_at IS NULL RETURNING id',
        admin.id, mfa.hashRecoveryCode(recoveryCode));
      if (!row) return null;
      const left = await tx.get('SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL', admin.id);
      await audit.log({ conn: tx, req, admin, action: A.MFA_RECOVERY_USED, target: admin, details: { codici_rimasti: left.n } });
      return left.n;
    });
    if (used == null) {
      await audit.log({ req, admin, action: A.MFA_FAIL, target: admin, details: { tipo: 'codice di recupero' } });
      return res.status(400).json({ error: 'Codice di recupero non valido o già usato.' });
    }
    adminAuth.setSessionCookie(res, admin);
    return res.json({ ok: true, recoveryCodesLeft: used });
  }

  const step = mfa.verifyCode(mfa.decrypt(admin.mfa_secret_enc), code, admin.mfa_last_step);
  // L'aggiornamento è condizionato all'ultimo step: due richieste simultanee
  // con lo stesso codice non possono passare entrambe.
  const ok = step != null && (await db.run(
    'UPDATE users SET mfa_last_step = ? WHERE id = ? AND (mfa_last_step IS NULL OR mfa_last_step < ?)', step, admin.id, step)).changes === 1;
  if (!ok) {
    await audit.log({ req, admin, action: A.MFA_FAIL, target: admin });
    return res.status(400).json({ error: 'Codice non corretto o già usato. Attendi il prossimo codice e riprova.' });
  }
  await audit.log({ req, admin, action: A.MFA_OK, target: admin });
  adminAuth.setSessionCookie(res, admin);
  res.json({ ok: true });
});

router.post('/logout', async (req, res) => {
  const s = await adminAuth.sessionState(req);
  if (s.state === 'ok') await audit.log({ req, admin: s.admin, action: A.LOGOUT, target: s.admin });
  adminAuth.clearAdminCookies(res);
  res.json({ ok: true });
});

// ===================== DA QUI: SOLO ADMIN CON MFA =====================
router.use(requireAdmin);

router.get('/me', async (req, res) => {
  const left = await db.get('SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL', req.admin.id);
  res.json({ name: req.admin.name, email: req.admin.email, recoveryCodesLeft: left.n, sessionHours: adminAuth.SESSION_TTL_HOURS });
});

// Stato leggibile di un account (lo stesso calcolo nella query qui sotto).
const STATUS_SQL = `CASE
  WHEN u.disabled_at IS NOT NULL THEN 'disattivato'
  WHEN u.email_verified_at IS NULL THEN 'email_da_confermare'
  WHEN u.role = 'therapist' AND u.approved = 0 THEN 'tutor_in_attesa'
  ELSE 'attivo' END`;
// Solo dati anagrafici e di stato: nessun campo clinico.
const USER_FIELDS = `u.id, u.name, u.email, u.role, u.created_at, u.disabled_at, u.disabled_reason, ${STATUS_SQL} AS status`;

const ROLES = ['patient', 'therapist', 'parent', 'admin'];
const STATUSES = ['attivo', 'disattivato', 'email_da_confermare', 'tutor_in_attesa'];

router.get('/users', async (req, res) => {
  const where = [];
  const params = [];
  if (ROLES.includes(req.query.role)) { where.push('u.role = ?'); params.push(req.query.role); }
  if (STATUSES.includes(req.query.status)) { where.push(`(${STATUS_SQL}) = ?`); params.push(req.query.status); }
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q) {
    where.push("(u.name ILIKE ? OR u.email ILIKE ?)");
    const like = `%${q.replace(/[\\%_]/g, c => '\\' + c)}%`;
    params.push(like, like);
  }
  const users = await db.all(
    `SELECT ${USER_FIELDS} FROM users u ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY u.created_at DESC LIMIT 500`, ...params);
  res.json({ users });
});

// Carica l'account su cui agire, rifiutando gli admin (si gestiscono da riga di comando).
async function loadTarget(req, res) {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) { res.status(400).json({ error: 'Account non valido.' }); return null; }
  const user = await db.get('SELECT * FROM users WHERE id = ?', id);
  if (!user) { res.status(404).json({ error: 'Account non trovato.' }); return null; }
  if (user.role === 'admin') {
    res.status(403).json({ error: 'Gli account admin si gestiscono solo da riga di comando sul server.' });
    return null;
  }
  return user;
}

router.post('/users/:id/disable', async (req, res) => {
  const user = await loadTarget(req, res);
  if (!user) return;
  if (user.disabled_at) return res.status(409).json({ error: 'L\'account è già disattivato.' });
  const reason = String((req.body && req.body.reason) || '').trim().slice(0, 500) || null;
  await db.tx(async tx => {
    await tx.run(`UPDATE users SET disabled_at = now(), disabled_reason = ?, session_version = session_version + 1 WHERE id = ?`, reason, user.id);
    await emailTokens.revokeAll(tx, user.id, 'reset_password');
    await audit.log({ conn: tx, req, admin: req.admin, action: A.USER_DISABLED, target: user, details: reason ? { motivo: reason } : null });
  });
  res.json({ ok: true });
});

router.post('/users/:id/enable', async (req, res) => {
  const user = await loadTarget(req, res);
  if (!user) return;
  if (!user.disabled_at) return res.status(409).json({ error: 'L\'account è già attivo.' });
  await db.tx(async tx => {
    await tx.run('UPDATE users SET disabled_at = NULL, disabled_reason = NULL WHERE id = ?', user.id);
    await audit.log({ conn: tx, req, admin: req.admin, action: A.USER_ENABLED, target: user,
      details: user.disabled_reason ? { motivo_precedente: user.disabled_reason } : null });
  });
  res.json({ ok: true });
});

// Chiude le sessioni su tutti i dispositivi (la password resta quella).
router.post('/users/:id/close-sessions', async (req, res) => {
  const user = await loadTarget(req, res);
  if (!user) return;
  await db.tx(async tx => {
    await tx.run('UPDATE users SET session_version = session_version + 1 WHERE id = ?', user.id);
    await audit.log({ conn: tx, req, admin: req.admin, action: A.SESSIONS_CLOSED, target: user });
  });
  res.json({ ok: true });
});

// Reset degli accessi: chiude le sessioni e spedisce il link per una nuova password.
router.post('/users/:id/reset-access', async (req, res) => {
  const user = await loadTarget(req, res);
  if (!user) return;
  if (user.disabled_at) return res.status(409).json({ error: 'L\'account è disattivato: riattivalo prima.' });
  const token = await db.tx(async tx => {
    await tx.run('UPDATE users SET session_version = session_version + 1 WHERE id = ?', user.id);
    const t = await emailTokens.create(tx, user.id, 'reset_password');
    await audit.log({ conn: tx, req, admin: req.admin, action: A.ACCESS_RESET, target: user });
    return t;
  });
  authEmails.sendAccessResetEmail(user, `${appBaseUrl(req)}/#reimposta-password=${token}`);
  res.json({ ok: true });
});

router.post('/users/:id/resend-verification', async (req, res) => {
  const user = await loadTarget(req, res);
  if (!user) return;
  if (user.email_verified_at) return res.status(409).json({ error: 'L\'email di questo account è già confermata.' });
  if (user.disabled_at) return res.status(409).json({ error: 'L\'account è disattivato: riattivalo prima.' });
  const token = await db.tx(async tx => {
    const t = await emailTokens.create(tx, user.id, 'verify_email');
    await audit.log({ conn: tx, req, admin: req.admin, action: A.VERIFICATION_RESENT, target: user });
    return t;
  });
  authEmails.sendVerificationEmail(user, `${appBaseUrl(req)}/#verifica-email=${token}`);
  res.json({ ok: true });
});

// ---- Tutor in attesa ----
// Dati professionali del tutor (gli stessi dell'email di approvazione): non sono dati clinici.
router.get('/tutors/pending', async (req, res) => {
  const tutors = await db.all(`
    SELECT id, name, email, specialty, bio, order_number, created_at, email_verified_at,
           (cv_file IS NOT NULL) AS has_cv
    FROM users WHERE role = 'therapist' AND approved = 0 AND disabled_at IS NULL
    ORDER BY created_at ASC`);
  res.json({ tutors });
});

router.get('/tutors/:id/cv', async (req, res) => {
  const tutor = await tutorApproval.pendingTutorById(Number.parseInt(req.params.id, 10) || 0);
  if (!tutor || !tutor.cv_file) return res.status(404).json({ error: 'CV non trovato.' });
  const file = await storage.read(`cv/${tutor.cv_file}`);
  if (!file) return res.status(404).json({ error: 'CV non trovato.' });
  await audit.log({ req, admin: req.admin, action: A.CV_VIEWED, target: tutor });
  res.type('application/pdf');
  res.set('Content-Disposition', 'inline; filename="cv.pdf"');
  if (file.length != null) res.set('Content-Length', String(file.length));
  file.stream.on('error', err => { console.error('CV: errore di lettura', err.message); res.destroy(err); });
  file.stream.pipe(res);
});

router.post('/tutors/:id/approve', async (req, res) => {
  const tutor = await tutorApproval.pendingTutorById(Number.parseInt(req.params.id, 10) || 0);
  if (!tutor) return res.status(404).json({ error: 'Richiesta non trovata o già gestita.' });
  if (!tutor.email_verified_at) return res.status(409).json({ error: 'Il tutor non ha ancora confermato la sua email.' });
  if (!(await tutorApproval.approve(tutor, { req, admin: req.admin, source: 'web' }))) {
    return res.status(409).json({ error: 'Richiesta già gestita.' });
  }
  res.json({ ok: true });
});

router.post('/tutors/:id/reject', async (req, res) => {
  const tutor = await tutorApproval.pendingTutorById(Number.parseInt(req.params.id, 10) || 0);
  if (!tutor) return res.status(404).json({ error: 'Richiesta non trovata o già gestita.' });
  const reason = String((req.body && req.body.reason) || '').trim();
  if (!(await tutorApproval.reject(tutor, { req, admin: req.admin, source: 'web', reason }))) {
    return res.status(409).json({ error: 'Richiesta già gestita.' });
  }
  res.json({ ok: true });
});

// ---- Registro di audit (sola lettura, i più recenti in cima) ----
router.get('/audit', async (req, res) => {
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 100, 1), 500);
  const before = Number.parseInt(req.query.before, 10);
  const rows = await db.all(`
    SELECT id, created_at, admin_email, source, action, target_user_id, target_email, ip, details
    FROM admin_audit_log ${Number.isInteger(before) ? 'WHERE id < ?' : ''}
    ORDER BY id DESC LIMIT ${limit}`, ...(Number.isInteger(before) ? [before] : []));
  res.json({ entries: rows.map(r => ({ ...r, id: Number(r.id) })) });
});

module.exports = router;
