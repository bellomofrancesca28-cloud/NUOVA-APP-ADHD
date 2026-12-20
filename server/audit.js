// audit.js — registro delle azioni di amministrazione (tabella admin_audit_log).
//
// Ogni azione di un admin (approvazioni, disattivazioni, reset degli accessi),
// ogni suo accesso riuscito o fallito e ogni operazione da riga di comando
// aggiunge una riga. Il database rifiuta modifiche e cancellazioni (trigger,
// vedi migrazione 003): il registro si può solo allungare.
//
// Regola: in "details" mai password, codici, link o contenuti clinici.
const db = require('./db');

// Nomi delle azioni, in un unico posto (compaiono anche nell'area admin).
const ACTIONS = {
  LOGIN_PASSWORD_OK: 'accesso_password_ok',
  LOGIN_PASSWORD_FAIL: 'accesso_password_errata',
  LOGIN_BLOCKED: 'accesso_bloccato',
  MFA_SETUP_DONE: 'mfa_configurata',
  MFA_OK: 'mfa_ok',
  MFA_FAIL: 'mfa_errata',
  MFA_RECOVERY_USED: 'mfa_codice_recupero_usato',
  LOGOUT: 'uscita',
  TUTOR_APPROVED: 'tutor_approvato',
  TUTOR_REJECTED: 'tutor_rifiutato',
  CV_VIEWED: 'cv_aperto',
  USER_DISABLED: 'account_disattivato',
  USER_ENABLED: 'account_riattivato',
  SESSIONS_CLOSED: 'sessioni_chiuse',
  ACCESS_RESET: 'reset_accessi',
  VERIFICATION_RESENT: 'conferma_email_rinviata',
  ADMIN_CREATED: 'admin_creato',
  MFA_RESET: 'mfa_azzerata',
};

function clientInfo(req) {
  if (!req) return { ip: null, user_agent: null };
  return {
    ip: req.ip || null,
    user_agent: String(req.get ? (req.get('user-agent') || '') : '').slice(0, 300) || null,
  };
}

// log({ req, admin, source, action, target, details })
//  admin:  riga users dell'admin (o null per riga di comando / link email)
//  target: riga users dell'account su cui si agisce (o null)
// Un errore di scrittura del registro NON deve passare inosservato: viene
// rilanciato, così l'azione che lo ha generato risponde con un errore.
async function log({ req, admin, source = 'web', action, target, details, conn = db }) {
  const { ip, user_agent } = clientInfo(req);
  await conn.run(
    `INSERT INTO admin_audit_log (admin_id, admin_email, source, action, target_user_id, target_email, ip, user_agent, details)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    admin ? admin.id : null, admin ? admin.email : null, source, action,
    target ? target.id : null, target ? target.email : null,
    ip, user_agent, details ? JSON.stringify(details) : null,
  );
}

module.exports = { log, ACTIONS };
