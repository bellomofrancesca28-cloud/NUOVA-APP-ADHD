// email-tokens.js — codici monouso inviati per email.
//
// Servono a due cose:
//   'verify_email'   -> link "Conferma la tua email" dopo la registrazione (valido 48 ore)
//   'reset_password' -> link "Scegli una nuova password"                (valido 1 ora)
//
// Come funziona:
// 1) create(): genera un codice casuale lungo (32 byte), salva nel database
//    solo la sua impronta SHA-256 e restituisce il codice vero, che finisce
//    SOLO nel link dell'email. Chiedere un nuovo codice annulla quelli
//    precedenti dello stesso tipo, così vale sempre e solo l'ultimo link.
// 2) consume(): quando l'utente apre il link, il codice viene "bruciato" con
//    un'unica UPDATE atomica: se è valido, non scaduto e non ancora usato,
//    diventa usato e restituisce l'id dell'utente; altrimenti null. Due
//    richieste simultanee con lo stesso codice non possono passare entrambe.
const crypto = require('crypto');

const VALIDITY_MINUTES = {
  verify_email: 48 * 60,
  reset_password: 60,
};

function hash(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

function checkPurpose(purpose) {
  if (!VALIDITY_MINUTES[purpose]) throw new Error(`Tipo di codice sconosciuto: ${purpose}`);
}

// db: l'oggetto db (o una transazione db.tx). Restituisce il codice da mettere nel link.
async function create(db, userId, purpose) {
  checkPurpose(purpose);
  await db.run(
    'UPDATE email_tokens SET used_at = now() WHERE user_id = ? AND purpose = ? AND used_at IS NULL',
    userId, purpose,
  );
  const raw = crypto.randomBytes(32).toString('base64url');
  await db.run(
    `INSERT INTO email_tokens (user_id, purpose, token_hash, expires_at)
     VALUES (?, ?, ?, now() + make_interval(mins => ?::int))`,
    userId, purpose, hash(raw), VALIDITY_MINUTES[purpose],
  );
  return raw;
}

// Restituisce l'id dell'utente se il codice è valido (e lo segna come usato), altrimenti null.
async function consume(db, raw, purpose) {
  checkPurpose(purpose);
  if (typeof raw !== 'string' || raw.length < 20 || raw.length > 200) return null;
  const row = await db.get(
    `UPDATE email_tokens SET used_at = now()
     WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > now()
     RETURNING user_id`,
    hash(raw), purpose,
  );
  return row ? row.user_id : null;
}

// Annulla tutti i codici ancora validi di un utente per quello scopo.
async function revokeAll(db, userId, purpose) {
  checkPurpose(purpose);
  await db.run(
    'UPDATE email_tokens SET used_at = now() WHERE user_id = ? AND purpose = ? AND used_at IS NULL',
    userId, purpose,
  );
}

// Pulizia: i codici usati o scaduti da più di 30 giorni non servono più.
async function purgeOld(db) {
  await db.run("DELETE FROM email_tokens WHERE created_at < now() - interval '30 days'");
}

module.exports = { create, consume, revokeAll, purgeOld, VALIDITY_MINUTES };
