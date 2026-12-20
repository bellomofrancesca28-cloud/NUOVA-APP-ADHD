// tutor-approval.js — approvazione e rifiuto degli account Tutor.
// Usato sia dal link nell'email di approvazione (routes/auth.js) sia
// dall'area admin (routes/admin.js), così le due strade fanno esattamente
// la stessa cosa e finiscono entrambe nel registro di audit.
const db = require('./db');
const storage = require('./storage');
const { sendMail } = require('./mailer');
const audit = require('./audit');

async function pendingTutorById(id) {
  return db.get("SELECT * FROM users WHERE id = ? AND role = 'therapist' AND approved = 0", id);
}

// Approva: il tutor può accedere e riceve un'email.
async function approve(tutor, { req, admin = null, source }) {
  const r = await db.run("UPDATE users SET approved = 1, approval_token = NULL WHERE id = ? AND role = 'therapist' AND approved = 0", tutor.id);
  if (!r.changes) return false; // già gestito da qualcun altro nel frattempo
  await audit.log({ req, admin, source, action: audit.ACTIONS.TUTOR_APPROVED, target: tutor });
  sendMail({
    to: tutor.email,
    subject: 'Il tuo account Tutor è stato approvato',
    text: `Ciao ${tutor.name}, il tuo account Tutor su ADHD Coach è stato approvato: ora puoi accedere con la tua email e password.`,
  });
  return true;
}

// Rifiuta: account e CV vengono eliminati (come prima dell'area admin).
async function reject(tutor, { req, admin = null, source, reason }) {
  const r = await db.run("DELETE FROM users WHERE id = ? AND role = 'therapist' AND approved = 0", tutor.id);
  if (!r.changes) return false;
  if (tutor.cv_file) await storage.remove(`cv/${tutor.cv_file}`);
  await audit.log({ req, admin, source, action: audit.ACTIONS.TUTOR_REJECTED, target: tutor,
    details: reason ? { motivo: String(reason).slice(0, 500) } : null });
  return true;
}

// A chi spedire le richieste di approvazione: a tutti gli admin attivi con la
// MFA già configurata. Finché non ce n'è nessuno, a ADMIN_EMAIL (ripiego).
async function approvalRecipients() {
  const admins = await db.all(
    "SELECT email FROM users WHERE role = 'admin' AND disabled_at IS NULL AND mfa_enabled_at IS NOT NULL ORDER BY id");
  if (admins.length) return admins.map(a => a.email);
  return [process.env.ADMIN_EMAIL || 'bellomofrancesca28@gmail.com'];
}

module.exports = { pendingTutorById, approve, reject, approvalRecipients };
