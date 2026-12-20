// admin-auth.js — accesso all'area admin (password + codice MFA).
//
// Un admin NON riceve mai il cookie di sessione normale dell'app: non può
// quindi usare agenda, messaggi, statistiche o qualsiasi altra API con dati
// clinici. L'accesso avviene in due passi, con due cookie separati e limitati
// al percorso /api/admin:
//
//  1) password corretta -> cookie "adhd_admin_mfa" (vale 10 minuti) che
//     permette SOLO di configurare o inserire il codice MFA;
//  2) codice MFA corretto -> cookie "adhd_admin_session" (vale 8 ore) che
//     apre le API /api/admin/... Scaduto, si rifà il login.
//
// Entrambi i token contengono la session_version: chiudere le sessioni,
// cambiare password o disattivare l'admin li rende subito non validi.
const db = require('./db');
const { signTyped, verifyTyped } = require('./auth-utils');
const mfa = require('./mfa');

const PENDING_COOKIE = 'adhd_admin_mfa';
const SESSION_COOKIE = 'adhd_admin_session';
const PENDING_TTL_MIN = 10;
const SESSION_TTL_HOURS = 8;
const COOKIE_PATH = '/api/admin';

function cookieOpts(maxAgeMs) {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    path: COOKIE_PATH,
    maxAge: maxAgeMs,
  };
}

function setPendingCookie(res, user) {
  res.cookie(PENDING_COOKIE, signTyped({ id: user.id, sv: user.session_version || 0 }, 'admin_mfa', `${PENDING_TTL_MIN}m`),
    cookieOpts(PENDING_TTL_MIN * 60 * 1000));
}

function setSessionCookie(res, user) {
  res.clearCookie(PENDING_COOKIE, { ...cookieOpts(), maxAge: undefined });
  res.cookie(SESSION_COOKIE, signTyped({ id: user.id, sv: user.session_version || 0 }, 'admin', `${SESSION_TTL_HOURS}h`),
    cookieOpts(SESSION_TTL_HOURS * 60 * 60 * 1000));
}

function clearAdminCookies(res) {
  const o = { ...cookieOpts(), maxAge: undefined };
  res.clearCookie(PENDING_COOKIE, o);
  res.clearCookie(SESSION_COOKIE, o);
}

// L'account è un admin utilizzabile con questo token?
function adminUsable(user, payload) {
  return !!(user && user.role === 'admin' && !user.disabled_at && user.email_verified_at
    && (payload.sv || 0) === (user.session_version || 0));
}

async function loadFromCookie(req, cookieName, typ) {
  const payload = verifyTyped(req.cookies && req.cookies[cookieName], typ);
  if (!payload) return null;
  const user = await db.get('SELECT * FROM users WHERE id = ?', payload.id);
  return adminUsable(user, payload) ? user : null;
}

function keyMissing(res) {
  return res.status(503).json({ error: 'Area admin non disponibile: manca la configurazione MFA sul server (MFA_ENCRYPTION_KEY).', code: 'MFA_KEY_MISSING' });
}

// Passo intermedio: password già verificata, MFA ancora da fare.
async function requireAdminPending(req, res, next) {
  try {
    if (!mfa.isConfigured()) return keyMissing(res);
    const user = await loadFromCookie(req, PENDING_COOKIE, 'admin_mfa');
    if (!user) return res.status(401).json({ error: 'Accesso scaduto: inserisci di nuovo email e password.' });
    req.admin = user;
    next();
  } catch (e) { next(e); }
}

// Area admin vera e propria: password e MFA verificate.
async function requireAdmin(req, res, next) {
  try {
    if (!mfa.isConfigured()) return keyMissing(res);
    const user = await loadFromCookie(req, SESSION_COOKIE, 'admin');
    if (!user || !user.mfa_enabled_at) {
      // Solo la sessione admin: l'eventuale passo MFA in corso resta valido.
      res.clearCookie(SESSION_COOKIE, { ...cookieOpts(), maxAge: undefined });
      return res.status(401).json({ error: 'Sessione admin scaduta: accedi di nuovo.' });
    }
    req.admin = user;
    next();
  } catch (e) { next(e); }
}

// Stato dell'accesso, per la pagina /admin: 'none' | 'mfa_setup' | 'mfa_verify' | 'ok'.
async function sessionState(req) {
  if (!mfa.isConfigured()) return { state: 'unavailable' };
  const full = await loadFromCookie(req, SESSION_COOKIE, 'admin');
  if (full && full.mfa_enabled_at) return { state: 'ok', admin: full };
  const pending = await loadFromCookie(req, PENDING_COOKIE, 'admin_mfa');
  if (pending) return { state: pending.mfa_enabled_at ? 'mfa_verify' : 'mfa_setup', admin: pending };
  return { state: 'none' };
}

module.exports = {
  setPendingCookie, setSessionCookie, clearAdminCookies,
  requireAdminPending, requireAdmin, sessionState,
  SESSION_TTL_HOURS, PENDING_COOKIE, SESSION_COOKIE,
};
