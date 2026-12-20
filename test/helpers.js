// helpers.js — strumenti comuni ai test automatici (npm test).
//
// Come funzionano i test:
//  - ogni file di test chiama setup(): azzera il database di prova, avvia il
//    server VERO (server/index.js) su una porta libera e ne raccoglie l'output;
//  - poi i test parlano col server via HTTP, come farebbe il browser;
//  - le email non partono: il server le stampa, e i test leggono da lì i link.
//
// SICUREZZA: i test CANCELLANO tutto il database a cui si collegano. Per questo:
//  - il nome del database deve finire per "_test" (predefinito: adhd_test);
//  - il server del database deve essere locale (localhost, 127.0.0.1 o socket);
//  - il file .env del progetto NON viene letto (le impostazioni qui sotto
//    hanno la precedenza), quindi non si può puntare per sbaglio a db_spm.
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const os = require('os');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

const ROOT = path.join(__dirname, '..');
const DB = {
  host: process.env.TEST_PGHOST || 'localhost',
  port: process.env.TEST_PGPORT || '5432',
  database: process.env.TEST_PGDATABASE || 'adhd_test',
  user: process.env.TEST_PGUSER || os.userInfo().username,
  password: process.env.TEST_PGPASSWORD || '',
};

function assertSafe() {
  if (!/_test$/.test(DB.database)) {
    throw new Error(`Test rifiutati: il database "${DB.database}" non finisce per _test. I test cancellano tutti i dati.`);
  }
  const localHost = ['localhost', '127.0.0.1', '::1'].includes(DB.host) || DB.host.startsWith('/');
  if (!localHost) {
    throw new Error(`Test rifiutati: il database deve essere locale (host "${DB.host}").`);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

// Avvia tutto. Restituisce { url, pool, log(), stop(), createUser(), login() ... }.
async function setup() {
  assertSafe();
  const pool = new Pool({
    host: DB.host, port: Number(DB.port), database: DB.database, user: DB.user,
    password: DB.password || undefined, ssl: false,
  });
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');

  const port = await freePort();
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    PORT: String(port),
    PGHOST: DB.host, PGPORT: DB.port, PGDATABASE: DB.database, PGUSER: DB.user, PGPASSWORD: DB.password,
    DB_SSL: 'disable',
    TEST_MODE: 'false',
    JWT_SECRET: 'chiave-solo-per-i-test-non-usare-altrove-0123456789',
    APP_BASE_URL: '', ADMIN_EMAIL: 'admin@test.local',
    BREVO_API_KEY: '', BREVO_SENDER: '', GMAIL_USER: '', GMAIL_APP_PASSWORD: '',
    AZURE_STORAGE_ACCOUNT: '', AZURE_STORAGE_CONNECTION_STRING: '',
  };
  const child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env });
  let output = '';
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });

  const url = `http://localhost:${port}`;
  const started = Date.now();
  while (!output.includes('in ascolto')) {
    if (child.exitCode !== null) throw new Error('Il server di prova si è fermato:\n' + output);
    if (Date.now() - started > 20000) { child.kill(); throw new Error('Il server non è partito in 20 secondi:\n' + output); }
    await new Promise(r => setTimeout(r, 100));
  }

  const ctx = {
    url, pool,
    output: () => output,
    // Ultimo codice presente in un link email ("verifica-email" o "reimposta-password").
    lastToken(kind) {
      const m = [...output.matchAll(new RegExp(`#${kind}=([A-Za-z0-9_-]+)`, 'g'))];
      return m.length ? m[m.length - 1][1] : null;
    },
    async stop() { child.kill(); await pool.end(); },
    // Lancia lo script admin da riga di comando con le stesse impostazioni del server.
    runCli(args) {
      return new Promise((resolve) => {
        const p = spawn(process.execPath, ['server/admin-cli.js', ...args], { cwd: ROOT, env });
        let out = '';
        p.stdout.on('data', d => { out += d; });
        p.stderr.on('data', d => { out += d; });
        p.on('close', code => resolve({ code, out }));
      });
    },
    client: () => makeClient(url),

    // Crea un utente direttamente nel database (già confermato), senza passare dall'API.
    async createUser({ email, role = 'patient', name = 'Utente Prova', password = 'password1', approved = 1, verified = true }) {
      const r = await pool.query(
        `INSERT INTO users (email, password_hash, role, name, age_range, age_group, birth_date, phone, approved, email_verified_at)
         VALUES ($1,$2,$3,$4,$5,$6,'1990-01-01','+39 333 0000000',$7,$8) RETURNING id`,
        [email, bcrypt.hashSync(password, 4), role, name,
         role === 'patient' ? 'adult' : null, role === 'patient' ? 'adult' : null,
         approved, verified ? new Date() : null]);
      return { id: r.rows[0].id, email, password };
    },
    // Crea l'utente e fa il login: restituisce { id, client }.
    async createLoggedIn(opts) {
      const u = await ctx.createUser(opts);
      const c = makeClient(url);
      const res = await c.post('/api/auth/login', { email: u.email, password: u.password });
      if (res.status !== 200) throw new Error('Login di prova fallito: ' + JSON.stringify(res.body));
      return { id: u.id, client: c };
    },
  };
  return ctx;
}

// Piccolo "browser": ricorda il cookie di sessione tra una richiesta e l'altra.
function makeClient(base) {
  // Più cookie per nome (sessione normale, passo MFA, sessione admin).
  const jar = new Map();
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function request(method, urlPath, body) {
    const res = await fetch(base + urlPath, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(jar.size ? { Cookie: cookieHeader() } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of set) {
      const pair = c.split(';')[0];
      const i = pair.indexOf('=');
      const name = pair.slice(0, i), value = pair.slice(i + 1);
      if (!value) jar.delete(name); else jar.set(name, value); // cookie svuotato = logout
    }
    let json = null;
    try { json = await res.json(); } catch (e) { /* senza corpo JSON */ }
    return { status: res.status, body: json };
  }
  return {
    get: p => request('GET', p), post: (p, b) => request('POST', p, b || {}),
    hasCookie: (name) => (name ? jar.has(name) : jar.size > 0),
    // Copia della sessione, per simulare "un altro dispositivo".
    clone() { const c = makeClient(base); c._setJar(jar); return c; },
    _setJar(j) { for (const [k, v] of j) jar.set(k, v); },
  };
}

module.exports = { setup, DB };
