const express = require('express'); // serve ancora per express.urlencoded
const crypto = require('crypto');
// I CV stanno nello storage PRIVATO (vedi server/storage.js): nessun URL pubblico,
// si aprono solo dal link con token segreto dell'email di approvazione.
const storage = require('../storage');
const MAX_CV_BYTES = 3 * 1024 * 1024;
const bcrypt = require('bcryptjs');
const db = require('../db');
const { setAuthCookie, clearAuthCookie } = require('../auth-utils');
const emailTokens = require('../email-tokens');
const { appBaseUrl } = require('../app-url');
const authEmails = require('../auth-emails');
const security = require('../security');
const { requireAuth } = require('../middleware');
const tutorApproval = require('../tutor-approval');
const adminAuth = require('../admin-auth');
const audit = require('../audit');
const mfa = require('../mfa');
const { ageGroupFromRange, publicUser, Router } = require('../helpers');

const router = Router();

const VALID_AGE_RANGES = ['teen', 'adult']; // teen = 14-17, adult = >18 (solo pazienti)

router.post('/register', async (req, res) => {
  const { email, password, role, name, ageRange, job, goal, bio, specialty, cvBase64, orderNumber } = req.body || {};

  if (!email || !password || !role || !name) {
    return res.status(400).json({ error: 'Compila email, password, nome e ruolo.' });
  }
  if (!['patient', 'therapist', 'parent'].includes(role)) {
    return res.status(400).json({ error: 'Ruolo non valido.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'La password deve avere almeno 8 caratteri.' });
  }
  if (role === 'patient' && !VALID_AGE_RANGES.includes(ageRange)) {
    return res.status(400).json({ error: 'Seleziona 14-17 oppure >18.' });
  }

  // Utenti e genitori: data di nascita e cellulare obbligatori (li vede il tutor).
  let birthDate = null, phone = null;
  if (role !== 'therapist') {
    birthDate = typeof req.body.birthDate === 'string' ? req.body.birthDate : '';
    phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate) || isNaN(new Date(birthDate).getTime())) {
      return res.status(400).json({ error: 'Inserisci la tua data di nascita.' });
    }
    if (!/^\+?[\d\s]{6,20}$/.test(phone)) {
      return res.status(400).json({ error: 'Inserisci un numero di cellulare valido.' });
    }
    const now = new Date();
    const b = new Date(birthDate);
    let age = now.getFullYear() - b.getFullYear();
    if (now.getMonth() < b.getMonth() || (now.getMonth() === b.getMonth() && now.getDate() < b.getDate())) age--;
    if (age < 0 || age > 110) return res.status(400).json({ error: 'Data di nascita non valida.' });
    if (role === 'patient' && ageRange === 'teen' && (age < 14 || age > 17)) {
      return res.status(400).json({ error: 'La data di nascita non corrisponde alla fascia 14-17.' });
    }
    if (role === 'patient' && ageRange === 'adult' && age < 18) {
      return res.status(400).json({ error: 'La data di nascita non corrisponde alla fascia >18.' });
    }
    if (role === 'parent' && age < 18) {
      return res.status(400).json({ error: 'Un genitore deve essere maggiorenne.' });
    }
  }

  // Per i tutor sono obbligatori specializzazione, breve descrizione e CV (PDF).
  let cvBuffer = null;
  if (role === 'therapist') {
    if (!specialty || !specialty.trim()) return res.status(400).json({ error: 'Inserisci la tua specializzazione.' });
    if (!bio || !bio.trim()) return res.status(400).json({ error: 'Inserisci una breve descrizione della tua formazione.' });
    if (typeof orderNumber !== 'string' || !orderNumber.trim()) return res.status(400).json({ error: 'Inserisci il numero di iscrizione all\'ordine.' });
    if (orderNumber.trim().length > 40) return res.status(400).json({ error: 'Numero di iscrizione troppo lungo.' });
    const m = typeof cvBase64 === 'string' && cvBase64.match(/^data:application\/pdf;base64,(.+)$/);
    if (!m) return res.status(400).json({ error: 'Carica il tuo CV in formato PDF.' });
    cvBuffer = Buffer.from(m[1], 'base64');
    if (cvBuffer.length > MAX_CV_BYTES) return res.status(400).json({ error: 'CV troppo grande: massimo 3MB.' });
  }

  const existing = await db.get('SELECT id FROM users WHERE email = ?', email.toLowerCase().trim());
  if (existing) {
    return res.status(409).json({ error: 'Esiste già un account con questa email.' });
  }

  const passwordHash = bcrypt.hashSync(password, 10);
  const ageGroup = role === 'patient' ? ageGroupFromRange(ageRange) : null;

  // Tutor: nascono NON approvati, con token di approvazione, CV e numero d'albo
  // già nello stesso INSERT, così non esiste mai un tutor "attivo per errore".
  // Il CV su disco si scrive prima; se l'INSERT fallisce lo rimuoviamo.
  const isTherapist = role === 'therapist';
  const approvalToken = isTherapist ? crypto.randomBytes(24).toString('hex') : null;
  const cvFile = isTherapist ? `${crypto.randomBytes(12).toString('hex')}.pdf` : null;
  if (isTherapist) {
    await storage.save(`cv/${cvFile}`, cvBuffer, 'application/pdf');
  }

  let user;
  try {
    user = await db.get(`
      INSERT INTO users (email, password_hash, role, name, age_range, age_group, job, goal, bio, specialty, birth_date, phone,
                         approved, approval_token, cv_file, order_number)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING *
    `,
      email.toLowerCase().trim(),
      passwordHash,
      role,
      name.trim(),
      role === 'patient' ? ageRange : null,
      ageGroup,
      job || null,
      goal || null,
      isTherapist ? (bio || null) : null,
      isTherapist ? (specialty || null) : null,
      birthDate,
      phone,
      isTherapist ? 0 : 1,
      approvalToken,
      cvFile,
      isTherapist ? orderNumber.trim() : null,
    );
  } catch (e) {
    if (cvFile) await storage.remove(`cv/${cvFile}`);
    // Due registrazioni quasi simultanee con la stessa email: il vincolo UNIQUE
    // del database blocca la seconda (codice Postgres 23505).
    if (e.code === '23505') return res.status(409).json({ error: 'Esiste già un account con questa email.' });
    throw e;
  }

  // Nessun accesso automatico: prima l'utente deve confermare la propria email
  // con il link che gli spediamo (vedi POST /verify-email). Per i tutor, solo
  // DOPO la conferma parte la richiesta di approvazione all'amministratrice.
  const token = await emailTokens.create(db, user.id, 'verify_email');
  authEmails.sendVerificationEmail(user, verifyLink(req, token));
  res.json({ verificationSent: true, email: user.email, pendingApproval: isTherapist });
});

// ---- Link nelle email ----
// Il codice sta dopo "#" (frammento): il browser non lo manda mai al server
// né ad altri siti, quindi non finisce nei log o nell'intestazione Referer.
// La pagina (public/js/app.js, handleEmailLinks) lo legge e chiama l'API.
function verifyLink(req, token) { return `${appBaseUrl(req)}/#verifica-email=${token}`; }
function resetLink(req, token) { return `${appBaseUrl(req)}/#reimposta-password=${token}`; }

async function readStorageBuffer(key) {
  const file = await storage.read(key);
  if (!file) return null;
  const chunks = [];
  for await (const chunk of file.stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

// Da chiamare quando l'email di un utente risulta appena confermata.
// Per un tutor non ancora approvato spedisce all'amministratrice la richiesta
// di approvazione (con il CV allegato) e restituisce true.
async function afterEmailVerified(req, user) {
  if (user.role !== 'therapist' || user.approved !== 0 || !user.approval_token) return false;
  let cv = null;
  try { cv = user.cv_file ? await readStorageBuffer(`cv/${user.cv_file}`) : null; } catch (e) {
    console.error('CV non leggibile per l\'email di approvazione:', e.message);
  }
  const link = `${appBaseUrl(req)}/api/auth/approve-tutor?token=${user.approval_token}`;
  authEmails.sendTutorApprovalRequest(user, link, cv, await tutorApproval.approvalRecipients());
  return true;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function simplePage(title, body) {
  return `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="font-family:system-ui,sans-serif;max-width:480px;margin:60px auto;padding:0 20px;line-height:1.5"><h2>${title}</h2>${body}</body></html>`;
}
async function pendingTutorByToken(token) {
  if (!token || typeof token !== 'string') return null;
  return db.get('SELECT * FROM users WHERE approval_token = ? AND role = \'therapist\' AND approved = 0', token);
}

// Pagina aperta dal link nell'email: mostra i dati e due pulsanti. Approvare
// avviene solo col click sul pulsante (POST), così un programma che "apre in
// anteprima" i link delle email non approva per errore.
router.get('/approve-tutor', async (req, res) => {
  const tutor = await pendingTutorByToken(req.query.token);
  if (!tutor) return res.status(404).send(simplePage('Link non valido', '<p>Questa richiesta non esiste più o è già stata gestita.</p>'));
  res.send(simplePage('Richiesta account Tutor', `
    <p><b>${escapeHtml(tutor.name)}</b><br>${escapeHtml(tutor.email)}<br><i>${escapeHtml(tutor.specialty || '')}</i><br>N. iscrizione all'ordine: <b>${escapeHtml(tutor.order_number || '-')}</b></p>
    <p>${escapeHtml(tutor.bio || '').replace(/\n/g, '<br>')}</p>
    ${tutor.cv_file ? `<p><a href="/api/auth/approve-tutor/cv?token=${escapeHtml(req.query.token)}" target="_blank">Apri il CV (PDF)</a></p>` : ''}
    <form method="post" action="/api/auth/approve-tutor" style="display:flex;gap:10px">
      <input type="hidden" name="token" value="${escapeHtml(req.query.token)}">
      <button name="action" value="approve" style="padding:10px 18px;font-size:16px">Approva</button>
      <button name="action" value="reject" style="padding:10px 18px;font-size:16px">Rifiuta</button>
    </form>`));
});

// Il CV si apre solo con il token segreto dell'email di approvazione.
router.get('/approve-tutor/cv', async (req, res) => {
  const tutor = await pendingTutorByToken(req.query.token);
  if (!tutor || !tutor.cv_file) return res.status(404).send('Non trovato');
  const file = await storage.read(`cv/${tutor.cv_file}`);
  if (!file) return res.status(404).send('Non trovato');
  res.type('application/pdf');
  res.set('Cache-Control', 'private, no-store');
  if (file.length != null) res.set('Content-Length', String(file.length));
  file.stream.on('error', err => { console.error('CV: errore di lettura', err.message); res.destroy(err); });
  file.stream.pipe(res);
});

router.post('/approve-tutor', express.urlencoded({ extended: false }), async (req, res) => {
  const tutor = await pendingTutorByToken(req.body && req.body.token);
  if (!tutor) return res.status(404).send(simplePage('Link non valido', '<p>Questa richiesta non esiste più o è già stata gestita.</p>'));
  // Stessa logica dell'area admin (tutor-approval.js); nel registro di audit
  // l'azione risulta fatta "dal link nell'email".
  if (req.body.action === 'approve') {
    await tutorApproval.approve(tutor, { req, source: 'email_link' });
    return res.send(simplePage('Tutor approvato', `<p>${escapeHtml(tutor.name)} ora può accedere.</p>`));
  }
  await tutorApproval.reject(tutor, { req, source: 'email_link' });
  res.send(simplePage('Richiesta rifiutata', '<p>L\'account è stato eliminato.</p>'));
});

router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Inserisci email e password.' });

  const user = await db.get('SELECT * FROM users WHERE email = ?', email.toLowerCase().trim());
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    // I tentativi falliti sugli account admin finiscono nel registro di audit.
    if (user && user.role === 'admin') {
      await audit.log({ req, admin: user, action: audit.ACTIONS.LOGIN_PASSWORD_FAIL, target: user });
    }
    return res.status(401).json({ error: 'Email o password non corrette.' });
  }
  if (user.disabled_at) {
    if (user.role === 'admin') {
      await audit.log({ req, admin: user, action: audit.ACTIONS.LOGIN_BLOCKED, target: user, details: { motivo: 'account disattivato' } });
    }
    return res.status(403).json({ error: 'Questo account è stato disattivato. Per informazioni contatta l\'amministrazione dell\'app.', code: 'ACCOUNT_DISABLED' });
  }
  if (!user.email_verified_at) {
    // code: il frontend lo usa per mostrare il pulsante "Invia di nuovo l'email".
    return res.status(403).json({
      error: 'Prima di accedere conferma la tua email: apri il link che ti abbiamo inviato (controlla anche lo spam).',
      code: 'EMAIL_NOT_VERIFIED',
    });
  }
  if (user.role === 'therapist' && user.approved === 0) {
    return res.status(403).json({ error: 'Il tuo account Tutor è in attesa di approvazione. Riceverai un\'email appena sarà attivo.' });
  }
  // Admin: niente sessione normale. Solo il "passo intermedio" che porta alla
  // pagina /admin, dove va inserito (o configurato) il codice MFA.
  if (user.role === 'admin') {
    if (!mfa.isConfigured()) {
      return res.status(503).json({ error: 'Area admin non disponibile: manca la configurazione MFA sul server.', code: 'MFA_KEY_MISSING' });
    }
    clearAuthCookie(res);
    adminAuth.setPendingCookie(res, user);
    await audit.log({ req, admin: user, action: audit.ACTIONS.LOGIN_PASSWORD_OK, target: user });
    return res.json({ admin: true, mfaRequired: true, mfaSetup: !user.mfa_enabled_at, redirect: '/admin/' });
  }
  setAuthCookie(res, user);
  res.json({ user: publicUser(user) });
});

// ===================== VERIFICA EMAIL =====================

// Conferma dell'email: la pagina la chiama con il codice letto dal link.
// Se va bene l'utente entra direttamente (prosegue con l'onboarding);
// per un tutor parte invece la richiesta di approvazione.
router.post('/verify-email', security.tokenUseLimiter, async (req, res) => {
  const user = await db.tx(async tx => {
    const userId = await emailTokens.consume(tx, req.body && req.body.token, 'verify_email');
    if (!userId) return null;
    return tx.get('UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = ? RETURNING *', userId);
  });
  if (!user) {
    return res.status(400).json({ error: 'Il link di conferma non è valido o è scaduto. Se hai già confermato la tua email, accedi; altrimenti dalla schermata di accesso puoi chiederne uno nuovo.' });
  }
  if (await afterEmailVerified(req, user)) return res.json({ verified: true, pendingApproval: true });
  // Account disattivato o admin: email confermata, ma nessuna sessione normale.
  if (user.disabled_at || user.role === 'admin') return res.json({ verified: true });
  if (user.role === 'therapist' && user.approved === 0) return res.json({ verified: true, pendingApproval: true });
  setAuthCookie(res, user);
  res.json({ verified: true, user: publicUser(user) });
});

// Nuovo link di conferma. Risponde sempre allo stesso modo, che l'account
// esista o no: altrimenti chiunque potrebbe scoprire quali email sono registrate.
router.post('/resend-verification', ...security.emailLimiters, async (req, res) => {
  const email = String((req.body && req.body.email) || '').toLowerCase().trim();
  const user = email ? await db.get('SELECT * FROM users WHERE email = ?', email) : null;
  if (user && !user.email_verified_at && !user.disabled_at) {
    const token = await emailTokens.create(db, user.id, 'verify_email');
    authEmails.sendVerificationEmail(user, verifyLink(req, token));
  }
  res.json({ ok: true, message: 'Se l\'indirizzo corrisponde a un account da confermare, riceverai a breve una nuova email.' });
});

// ===================== RECUPERO PASSWORD =====================

// Passo 1: l'utente inserisce la sua email e riceve un link (valido 1 ora).
// Anche qui la risposta è identica che l'account esista o no.
router.post('/forgot-password', ...security.emailLimiters, async (req, res) => {
  const email = String((req.body && req.body.email) || '').toLowerCase().trim();
  if (!email) return res.status(400).json({ error: 'Inserisci la tua email.' });
  const user = await db.get('SELECT * FROM users WHERE email = ?', email);
  // Agli account disattivati non spediamo nulla (la risposta resta identica).
  if (user && !user.disabled_at) {
    const token = await emailTokens.create(db, user.id, 'reset_password');
    authEmails.sendPasswordResetEmail(user, resetLink(req, token));
  }
  res.json({ ok: true, message: 'Se l\'indirizzo è registrato, riceverai a breve un\'email con il link per scegliere una nuova password (valido 1 ora). Controlla anche lo spam.' });
});

// Passo 2: dalla pagina aperta col link, l'utente sceglie la nuova password.
// Effetti: password cambiata, tutti gli altri link di reset annullati, TUTTE le
// sessioni aperte chiuse (session_version + 1), email considerata confermata
// (l'utente ha appena dimostrato di leggerla), email di avviso all'utente.
// Non fa entrare automaticamente: si torna alla schermata di accesso.
router.post('/reset-password', security.tokenUseLimiter, async (req, res) => {
  const { token, password } = req.body || {};
  // La password si controlla PRIMA di usare il codice, così un errore di
  // battitura non "brucia" il link.
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'La password deve avere almeno 8 caratteri.' });
  }
  const result = await db.tx(async tx => {
    const userId = await emailTokens.consume(tx, token, 'reset_password');
    if (!userId) return null;
    const before = await tx.get('SELECT email_verified_at FROM users WHERE id = ? FOR UPDATE', userId);
    const user = await tx.get(`
      UPDATE users SET password_hash = ?, session_version = session_version + 1,
                       email_verified_at = COALESCE(email_verified_at, now())
      WHERE id = ? RETURNING *`, bcrypt.hashSync(password, 10), userId);
    await emailTokens.revokeAll(tx, userId, 'reset_password');
    return { user, wasUnverified: !before.email_verified_at };
  });
  if (!result) {
    return res.status(400).json({ error: 'Il link per reimpostare la password non è valido o è scaduto. Chiedine uno nuovo da "Password dimenticata?".' });
  }
  // Tutor che non aveva ancora confermato l'email: ora è confermata, quindi
  // la richiesta di approvazione parte adesso.
  if (result.wasUnverified) await afterEmailVerified(req, result.user);
  authEmails.sendPasswordChangedEmail(result.user);
  clearAuthCookie(res);
  res.json({ ok: true });
});

// Pulizia periodica dei codici vecchi (una volta al giorno).
setInterval(() => {
  emailTokens.purgeOld(db).catch(e => console.error('Pulizia codici email:', e.message));
}, 24 * 60 * 60 * 1000).unref();

router.post('/logout', async (req, res) => {
  clearAuthCookie(res);
  adminAuth.clearAdminCookies(res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, async (req, res) => {
  let therapistLink = null;
  let pendingTherapistRequest = null;
  if (req.user.role === 'patient') {
    const link = await db.get(`
      SELECT pt.*, u.name as therapist_name, u.avatar as therapist_avatar, u.specialty as therapist_specialty
      FROM patient_therapist pt JOIN users u ON u.id = pt.therapist_id
      WHERE pt.patient_id = ?
    `, req.user.id);
    // Il collegamento "vero" (therapistLink) esiste solo dopo che il tutor lo
    // ha accettato; finché è in attesa lo esponiamo separatamente, così il
    // frontend può mostrare la schermata di attesa invece della lista tutor.
    if (link && link.status === 'active') therapistLink = link;
    else if (link && link.status === 'pending') pendingTherapistRequest = link;
  }
  res.json({ user: publicUser(req.user), therapistLink, pendingTherapistRequest });
});

module.exports = router;
