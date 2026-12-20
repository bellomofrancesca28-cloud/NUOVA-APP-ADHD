// mfa.js — autenticazione a due fattori (MFA) per gli admin.
//
// Come funziona il codice a 6 cifre (TOTP, standard RFC 6238):
//  - al momento della configurazione generiamo un "segreto" casuale e lo
//    mostriamo all'admin come QR code; l'app di autenticazione (Microsoft
//    Authenticator, Google Authenticator, 1Password...) lo memorizza;
//  - ogni 30 secondi sia l'app sia il server calcolano un codice dal segreto e
//    dall'ora corrente: se coincidono, l'admin ha davvero il telefono con sé.
//  - accettiamo anche il codice dei 30 secondi prima e dopo (orologi un po'
//    sfasati) e mai due volte lo stesso codice (mfa_last_step).
//
// Il segreto nel database è CIFRATO (AES-256-GCM) con la chiave
// MFA_ENCRYPTION_KEY: chi leggesse il database o un backup non potrebbe
// generare i codici. In produzione la chiave è obbligatoria per usare l'area
// admin; in sviluppo, se manca, si usa una chiave locale con un avviso.
//
// Codici di recupero: 10 codici monouso da usare se l'admin perde il telefono.
// Nel database solo la loro impronta HMAC (con la stessa chiave): anche con il
// database in mano non si possono provare a indovinare "offline".
const crypto = require('crypto');

const DEV_FALLBACK_KEY = crypto.createHash('sha256').update('solo-sviluppo-locale-mfa').digest();
let warned = false;

// Restituisce la chiave (32 byte) oppure null se non configurata in produzione.
// Formati accettati: 64 caratteri esadecimali oppure 32 byte in base64.
function encryptionKey() {
  const raw = (process.env.MFA_ENCRYPTION_KEY || '').trim();
  if (raw) {
    let key = null;
    if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, 'hex');
    else {
      try { key = Buffer.from(raw, 'base64'); } catch (e) { key = null; }
    }
    if (!key || key.length !== 32) throw new Error('MFA_ENCRYPTION_KEY non valida: servono 32 byte (64 caratteri esadecimali o base64). Generala con: openssl rand -hex 32');
    return key;
  }
  if (process.env.NODE_ENV === 'production') return null;
  if (!warned) {
    console.warn('Attenzione: MFA_ENCRYPTION_KEY non impostata, uso una chiave di sviluppo. Non usare così in produzione.');
    warned = true;
  }
  return DEV_FALLBACK_KEY;
}

function isConfigured() {
  try { return !!encryptionKey(); } catch (e) { return false; }
}

function requireKey() {
  const key = encryptionKey();
  if (!key) throw Object.assign(new Error('MFA_ENCRYPTION_KEY mancante: in produzione è obbligatoria per l\'area admin.'), { code: 'MFA_KEY_MISSING' });
  return key;
}

// ---- Cifratura del segreto ----
function encrypt(plain) {
  const key = requireKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

function decrypt(stored) {
  const key = requireKey();
  const [v, iv, tag, data] = String(stored).split(':');
  if (v !== 'v1') throw new Error('Formato del segreto MFA sconosciuto');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

// ---- Base32 (il formato con cui le app di autenticazione leggono il segreto) ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// ---- TOTP ----
const STEP_SECONDS = 30;
const DIGITS = 6;

function generateSecret() {
  return base32Encode(crypto.randomBytes(20)); // 160 bit, come raccomanda la RFC 4226
}

function currentStep(nowMs = Date.now()) {
  return Math.floor(nowMs / 1000 / STEP_SECONDS);
}

function codeAt(secretB32, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secretB32)).update(counter).digest();
  const offset = h[h.length - 1] & 0x0f;
  const bin = ((h[offset] & 0x7f) << 24) | (h[offset + 1] << 16) | (h[offset + 2] << 8) | h[offset + 3];
  return String(bin % 10 ** DIGITS).padStart(DIGITS, '0');
}

// Verifica un codice. Restituisce lo "step" usato (da salvare in mfa_last_step)
// oppure null. lastStep: ultimo step già usato, per rifiutare i riutilizzi.
function verifyCode(secretB32, code, lastStep, nowMs = Date.now()) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const now = currentStep(nowMs);
  for (const step of [now - 1, now, now + 1]) {
    if (lastStep != null && step <= Number(lastStep)) continue;
    const expected = codeAt(secretB32, step);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(c))) return step;
  }
  return null;
}

function otpauthUri(secretB32, accountEmail) {
  const issuer = 'ADHD Coach';
  const label = encodeURIComponent(`${issuer}:${accountEmail}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

// ---- Codici di recupero ----
const RC_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // niente 0/O/1/I
function generateRecoveryCodes(n = 10) {
  const codes = [];
  for (let i = 0; i < n; i++) {
    let s = '';
    const bytes = crypto.randomBytes(10);
    for (const b of bytes) s += RC_CHARS[b % RC_CHARS.length];
    codes.push(`${s.slice(0, 5)}-${s.slice(5)}`);
  }
  return codes;
}
function normalizeRecoveryCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}
function hashRecoveryCode(code) {
  return crypto.createHmac('sha256', requireKey()).update('recovery:' + normalizeRecoveryCode(code)).digest('hex');
}

module.exports = {
  isConfigured, encrypt, decrypt,
  generateSecret, verifyCode, codeAt, currentStep, otpauthUri,
  generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode,
  base32Encode, base32Decode,
};
