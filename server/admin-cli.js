#!/usr/bin/env node
// admin-cli.js — gestione degli account admin da riga di comando.
//
// Gli admin non si registrano dall'app e non si gestiscono tra loro dall'area
// web: tutto passa da qui. In produzione il comando va lanciato DENTRO il
// container dell'app, che ha già codice, connessione al database e
// configurazione email, per esempio:
//
//   az containerapp exec -g <gruppo-risorse> -n <nome-app> \
//     --command "node server/admin-cli.js create --email nome@dominio.it --name Nome_Cognome"
//
// (nel nome usare "_" al posto degli spazi: vengono convertiti in spazi.)
// In locale: npm run admin -- <comando> ...
//
// Comandi:
//   list                                  elenca gli admin
//   create --email E --name N             crea un admin e gli spedisce il link per la password
//   reset-mfa --email E                   azzera la MFA (telefono e codici persi): si riconfigura al prossimo accesso
//   disable --email E [--reason R]        disattiva un admin e chiude le sue sessioni
//   enable --email E                      riattiva un admin
//   close-sessions --email E              chiude le sessioni di un admin su tutti i dispositivi
//
// Ogni operazione (tranne list) finisce nel registro di audit con origine "cli".
const os = require('os');
const path = require('path');
const fs = require('fs');

// Stesso caricamento del file .env di server/index.js (solo in locale: nel
// container le variabili arrivano dalla Container App).
try {
  fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split('\n').forEach(line => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
} catch (e) { /* nessun .env */ }

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('./db');
const mfa = require('./mfa');
const audit = require('./audit');
const emailTokens = require('./email-tokens');
const authEmails = require('./auth-emails');
const { appBaseUrl } = require('./app-url');

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const m = rest[i].match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!m) throw new Error(`Argomento non riconosciuto: ${rest[i]}`);
    opts[m[1]] = m[2] !== undefined ? m[2] : rest[++i];
  }
  return { cmd, opts };
}

// Chi ha lanciato il comando, per il registro (utente di sistema e macchina).
const cliDetails = (extra) => ({ utente_sistema: os.userInfo().username, host: os.hostname(), ...extra });

function baseUrl() {
  return appBaseUrl({ protocol: 'http', get: () => `localhost:${process.env.PORT || 3000}` });
}

async function findAdmin(email) {
  if (!email) throw new Error('Indica --email');
  const user = await db.get('SELECT * FROM users WHERE email = ?', String(email).toLowerCase().trim());
  if (!user) throw new Error(`Nessun account con email ${email}`);
  if (user.role !== 'admin') throw new Error(`L'account ${email} non è un admin: gli altri account si gestiscono dall'area admin.`);
  return user;
}

const commands = {
  async list() {
    const rows = await db.all(`SELECT id, email, name, created_at, email_verified_at, mfa_enabled_at, disabled_at
                               FROM users WHERE role = 'admin' ORDER BY id`);
    if (!rows.length) return console.log('Nessun admin.');
    for (const r of rows) {
      const stato = r.disabled_at ? 'DISATTIVATO' : !r.email_verified_at ? 'password da impostare' : !r.mfa_enabled_at ? 'MFA da configurare' : 'attivo';
      console.log(`${r.id}\t${r.email}\t${r.name}\t${stato}\tcreato ${r.created_at}`);
    }
  },

  async create({ email, name }) {
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Indica un\'email valida con --email');
    if (!name || !name.trim()) throw new Error('Indica il nome con --name');
    if (!mfa.isConfigured()) throw new Error('MFA_ENCRYPTION_KEY non impostata: in produzione è obbligatoria prima di creare un admin (genera con: openssl rand -hex 32).');
    const cleanEmail = email.toLowerCase().trim();
    const cleanName = name.replace(/_/g, ' ').trim();
    if (await db.get('SELECT id FROM users WHERE email = ?', cleanEmail)) {
      throw new Error(`Esiste già un account con email ${cleanEmail}. Un admin deve avere un account dedicato.`);
    }
    const { user, token } = await db.tx(async tx => {
      // Password casuale mai comunicata: l'admin ne sceglie una con il link.
      const u = await tx.get(`INSERT INTO users (email, password_hash, role, name, approved)
                              VALUES (?, ?, 'admin', ?, 1) RETURNING *`,
        cleanEmail, bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10), cleanName);
      const t = await emailTokens.create(tx, u.id, 'reset_password');
      await audit.log({ conn: tx, source: 'cli', action: audit.ACTIONS.ADMIN_CREATED, target: u, details: cliDetails() });
      return { user: u, token: t };
    });
    const r = await authEmails.sendAdminInviteEmail(user, `${baseUrl()}/#reimposta-password=${token}`);
    console.log(`Admin creato: ${user.email} (id ${user.id}).`);
    console.log(r.sent
      ? 'Email spedita con il link per scegliere la password (valido 1 ora).'
      : 'ATTENZIONE: email non spedita (invio non configurato): il link è stampato qui sopra. Non condividerlo.');
  },

  async 'reset-mfa'({ email }) {
    const user = await findAdmin(email);
    await db.tx(async tx => {
      await tx.run(`UPDATE users SET mfa_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL,
                    session_version = session_version + 1 WHERE id = ?`, user.id);
      await tx.run('DELETE FROM mfa_recovery_codes WHERE user_id = ?', user.id);
      await audit.log({ conn: tx, source: 'cli', action: audit.ACTIONS.MFA_RESET, target: user, details: cliDetails() });
    });
    console.log(`MFA azzerata per ${user.email}: al prossimo accesso dovrà configurarla di nuovo. Sessioni chiuse.`);
  },

  async disable({ email, reason }) {
    const user = await findAdmin(email);
    await db.tx(async tx => {
      await tx.run('UPDATE users SET disabled_at = now(), disabled_reason = ?, session_version = session_version + 1 WHERE id = ?',
        reason || null, user.id);
      await audit.log({ conn: tx, source: 'cli', action: audit.ACTIONS.USER_DISABLED, target: user, details: cliDetails(reason ? { motivo: reason } : {}) });
    });
    console.log(`Admin ${user.email} disattivato, sessioni chiuse.`);
  },

  async enable({ email }) {
    const user = await findAdmin(email);
    await db.tx(async tx => {
      await tx.run('UPDATE users SET disabled_at = NULL, disabled_reason = NULL WHERE id = ?', user.id);
      await audit.log({ conn: tx, source: 'cli', action: audit.ACTIONS.USER_ENABLED, target: user, details: cliDetails() });
    });
    console.log(`Admin ${user.email} riattivato.`);
  },

  async 'close-sessions'({ email }) {
    const user = await findAdmin(email);
    await db.tx(async tx => {
      await tx.run('UPDATE users SET session_version = session_version + 1 WHERE id = ?', user.id);
      await audit.log({ conn: tx, source: 'cli', action: audit.ACTIONS.SESSIONS_CLOSED, target: user, details: cliDetails() });
    });
    console.log(`Sessioni di ${user.email} chiuse su tutti i dispositivi.`);
  },
};

async function main() {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  if (!commands[cmd]) {
    console.log('Uso: node server/admin-cli.js <list|create|reset-mfa|disable|enable|close-sessions> [--email E] [--name N] [--reason R]');
    process.exitCode = cmd ? 1 : 0;
    return;
  }
  await db.migrate(); // lo schema deve essere aggiornato (di solito lo è già: l'app lo fa all'avvio)
  await commands[cmd](opts);
}

main()
  .catch(e => { console.error('Errore:', e.message); process.exitCode = 1; })
  .finally(() => db.close());
