// admin.js — pagina dell'area admin (/admin/).
// Flusso: login (email + password) -> configurazione o inserimento del codice
// MFA -> tre schede: Account, Tutor in attesa, Registro.
// Le API sono in server/routes/admin.js. Qui non arrivano mai dati clinici.
(() => {
  const $ = (id) => document.getElementById(id);

  // ---------- chiamate al server ----------
  async function call(method, url, body) {
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* senza corpo */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Errore ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }
  const get = (u) => call('GET', u);
  const post = (u, b) => call('POST', u, b || {});

  // ---------- utilità ----------
  const VIEWS = ['loading', 'unavailable', 'login', 'mfa-setup', 'recovery', 'mfa-verify', 'main'];
  function show(view) { VIEWS.forEach(v => { $('view-' + v).hidden = v !== view; }); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  // Il server restituisce "YYYY-MM-DD HH:MM:SS" in UTC: lo mostriamo nell'ora locale.
  function when(s) {
    if (!s) return '';
    const d = new Date(String(s).replace(' ', 'T') + 'Z');
    return isNaN(d) ? s : d.toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
  }
  let toastTimer;
  function toast(msg, isError) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (isError ? ' err' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
  }
  // Errore 401 nell'area admin = sessione scaduta: si torna al login.
  function handleError(e) {
    if (e.status === 401) { start(); return; }
    toast(e.message, true);
  }

  const ROLE_LABEL = { patient: 'Utente', therapist: 'Tutor', parent: 'Genitore', admin: 'Admin' };
  const STATUS_LABEL = { attivo: 'Attivo', disattivato: 'Disattivato', email_da_confermare: 'Email da confermare', tutor_in_attesa: 'Tutor in attesa' };
  const SOURCE_LABEL = { web: 'Area admin', cli: 'Riga di comando', email_link: 'Link email' };
  const ACTION_LABEL = {
    accesso_password_ok: 'Accesso: password corretta',
    accesso_password_errata: 'Accesso: password errata',
    accesso_bloccato: 'Accesso bloccato',
    mfa_configurata: 'MFA configurata',
    mfa_ok: 'Accesso: codice MFA corretto',
    mfa_errata: 'Codice MFA errato',
    mfa_codice_recupero_usato: 'Usato un codice di recupero',
    uscita: 'Uscita',
    tutor_approvato: 'Tutor approvato',
    tutor_rifiutato: 'Tutor rifiutato (account eliminato)',
    cv_aperto: 'CV aperto',
    account_disattivato: 'Account disattivato',
    account_riattivato: 'Account riattivato',
    sessioni_chiuse: 'Sessioni chiuse',
    reset_accessi: 'Reset accessi (link password spedito)',
    conferma_email_rinviata: 'Email di conferma rispedita',
    admin_creato: 'Admin creato',
    mfa_azzerata: 'MFA azzerata',
  };

  // ---------- avvio: in che punto dell'accesso siamo? ----------
  async function start() {
    show('loading');
    try {
      const s = await get('/api/admin/session');
      if (s.state === 'unavailable') return show('unavailable');
      if (s.state === 'ok') return enterMain();
      if (s.state === 'mfa_setup') return showMfaSetup();
      if (s.state === 'mfa_verify') return showMfaVerify();
      show('login');
      $('login-email').focus();
    } catch (e) {
      show('login');
      $('login-error').textContent = e.message;
    }
  }

  // ---------- login ----------
  $('login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    $('login-error').textContent = '';
    try {
      const data = await post('/api/auth/login', { email: $('login-email').value.trim(), password: $('login-password').value });
      $('login-password').value = '';
      if (!data.admin) {
        // Account normale: qui non c'è niente per lui. Chiudiamo la sessione appena aperta.
        await post('/api/auth/logout');
        $('login-error').textContent = 'Questo non è un account admin. Accedi dall\'app.';
        return;
      }
      start();
    } catch (e) {
      $('login-error').textContent = e.message;
    }
  });

  // ---------- configurazione MFA ----------
  function showMfaSetup() {
    $('mfa-setup-start').hidden = false;
    $('mfa-setup-qr').hidden = true;
    $('mfa-setup-start-error').textContent = '';
    show('mfa-setup');
  }
  $('mfa-setup-btn').addEventListener('click', async () => {
    try {
      const d = await post('/api/admin/mfa/setup');
      $('mfa-qr-img').src = d.qr;
      $('mfa-secret').textContent = d.secret;
      $('mfa-setup-start').hidden = true;
      $('mfa-setup-qr').hidden = false;
      $('mfa-confirm-code').focus();
    } catch (e) {
      if (e.status === 401) return start();
      $('mfa-setup-start-error').textContent = e.message;
    }
  });
  $('mfa-confirm-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    $('mfa-setup-error').textContent = '';
    try {
      const d = await post('/api/admin/mfa/confirm', { code: $('mfa-confirm-code').value });
      showRecoveryCodes(d.recoveryCodes);
    } catch (e) {
      if (e.status === 401) return start();
      $('mfa-setup-error').textContent = e.message;
    }
  });

  function showRecoveryCodes(codes) {
    $('recovery-list').textContent = codes.join('\n');
    $('recovery-saved').checked = false;
    $('recovery-done').disabled = true;
    show('recovery');
  }
  $('recovery-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('recovery-list').textContent); $('recovery-copy').textContent = 'Copiati'; } catch (e) { /* copia manuale */ }
  });
  $('recovery-saved').addEventListener('change', () => { $('recovery-done').disabled = !$('recovery-saved').checked; });
  $('recovery-done').addEventListener('click', () => { $('recovery-list').textContent = ''; enterMain(); });

  // ---------- inserimento del codice MFA ----------
  let useRecovery = false;
  function setRecoveryMode(on) {
    useRecovery = on;
    $('verify-totp').hidden = on;
    $('verify-recovery').hidden = !on;
    $('mfa-verify-error').textContent = '';
    (on ? $('mfa-recovery-code') : $('mfa-verify-code')).focus();
  }
  function showMfaVerify() {
    $('mfa-verify-code').value = '';
    $('mfa-recovery-code').value = '';
    show('mfa-verify');
    setRecoveryMode(false);
  }
  $('use-recovery').addEventListener('click', () => setRecoveryMode(true));
  $('use-totp').addEventListener('click', () => setRecoveryMode(false));
  $('verify-cancel').addEventListener('click', async () => { await post('/api/admin/logout').catch(() => {}); start(); });
  $('mfa-verify-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    $('mfa-verify-error').textContent = '';
    try {
      const body = useRecovery ? { recoveryCode: $('mfa-recovery-code').value } : { code: $('mfa-verify-code').value };
      await post('/api/admin/mfa/verify', body);
      enterMain();
    } catch (e) {
      if (e.status === 401) return start();
      $('mfa-verify-error').textContent = e.message;
    }
  });

  // ---------- area principale ----------
  async function enterMain() {
    show('main');
    try {
      const me = await get('/api/admin/me');
      $('admin-name').textContent = me.name;
      const w = $('recovery-warning');
      w.hidden = me.recoveryCodesLeft > 2;
      w.textContent = `Ti restano ${me.recoveryCodesLeft} codici di recupero. Per averne di nuovi chiedi a chi gestisce il server di azzerare la tua MFA (comando reset-mfa) e riconfigurala.`;
    } catch (e) { return handleError(e); }
    switchTab('accounts');
    refreshTutorCount();
  }

  $('logout-btn').addEventListener('click', async () => {
    await post('/api/admin/logout').catch(() => {});
    start();
  });

  let currentTab = 'accounts';
  function switchTab(tab) {
    currentTab = tab;
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    ['accounts', 'tutors', 'audit'].forEach(t => { $('tab-' + t).hidden = t !== tab; });
    if (tab === 'accounts') loadAccounts();
    if (tab === 'tutors') loadTutors();
    if (tab === 'audit') loadAudit(true);
  }
  document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  // ---------- scheda Account ----------
  let searchTimer;
  $('f-q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadAccounts, 300); });
  $('f-role').addEventListener('change', loadAccounts);
  $('f-status').addEventListener('change', loadAccounts);

  async function loadAccounts() {
    const params = new URLSearchParams();
    if ($('f-q').value.trim()) params.set('q', $('f-q').value.trim());
    if ($('f-role').value) params.set('role', $('f-role').value);
    if ($('f-status').value) params.set('status', $('f-status').value);
    try {
      const { users } = await get('/api/admin/users?' + params);
      $('accounts-empty').hidden = users.length > 0;
      $('accounts-body').innerHTML = users.map(u => `
        <tr data-id="${u.id}">
          <td>${esc(u.name)}</td>
          <td>${esc(u.email)}</td>
          <td>${esc(ROLE_LABEL[u.role] || u.role)}</td>
          <td><span class="pill ${esc(u.status)}">${esc(STATUS_LABEL[u.status] || u.status)}</span>
              ${u.disabled_reason ? `<div class="details">${esc(u.disabled_reason)}</div>` : ''}</td>
          <td>${esc(when(u.created_at))}</td>
          <td class="actions">${accountActions(u)}</td>
        </tr>`).join('');
    } catch (e) { handleError(e); }
  }

  function accountActions(u) {
    if (u.role === 'admin') return '<span class="muted small">da riga di comando</span>';
    const b = (action, label, cls = '') => `<button type="button" data-action="${action}" data-id="${u.id}" data-name="${esc(u.name)}" class="${cls}">${label}</button>`;
    const out = [];
    if (u.status === 'disattivato') out.push(b('enable', 'Riattiva'));
    else {
      out.push(b('reset-access', 'Reset accessi'));
      out.push(b('close-sessions', 'Chiudi sessioni'));
      if (u.status === 'email_da_confermare') out.push(b('resend-verification', 'Rispedisci conferma'));
      out.push(b('disable', 'Disattiva', 'danger'));
    }
    return out.join('');
  }

  const CONFIRM = {
    'reset-access': (n) => `Reset accessi per ${n}: verrà disconnesso/a da tutti i dispositivi e riceverà un'email con il link per scegliere una nuova password. Procedere?`,
    'close-sessions': (n) => `Disconnettere ${n} da tutti i dispositivi? La password resta quella attuale.`,
    'resend-verification': (n) => `Rispedire a ${n} l'email per confermare l'indirizzo?`,
    enable: (n) => `Riattivare l'account di ${n}?`,
  };
  const DONE = {
    'reset-access': 'Sessioni chiuse ed email con il link spedita.',
    'close-sessions': 'Sessioni chiuse.',
    'resend-verification': 'Email di conferma rispedita.',
    enable: 'Account riattivato.',
    disable: 'Account disattivato e sessioni chiuse.',
  };

  $('accounts-body').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-action]');
    if (!btn) return;
    const { action, id, name } = btn.dataset;
    let body = {};
    if (action === 'disable') {
      const reason = window.prompt(`Disattivare l'account di ${name}? Non potrà più accedere e verrà disconnesso/a subito; i dati restano.\n\nMotivo (facoltativo, finisce nel registro):`);
      if (reason === null) return;
      body = { reason };
    } else if (!window.confirm(CONFIRM[action](name))) return;
    btn.disabled = true;
    try {
      await post(`/api/admin/users/${id}/${action}`, body);
      toast(DONE[action]);
      loadAccounts();
    } catch (e) { handleError(e); btn.disabled = false; }
  });

  // ---------- scheda Tutor in attesa ----------
  async function refreshTutorCount() {
    try {
      const { tutors } = await get('/api/admin/tutors/pending');
      const n = tutors.filter(t => t.email_verified_at).length;
      $('tutor-count').textContent = n;
      $('tutor-count').hidden = n === 0;
      return tutors;
    } catch (e) { handleError(e); return []; }
  }

  async function loadTutors() {
    const tutors = await refreshTutorCount();
    $('tutors-empty').hidden = tutors.length > 0;
    $('tutors-list').innerHTML = tutors.map(t => `
      <div class="tutor-card">
        <h3>${esc(t.name)}</h3>
        <div class="muted">${esc(t.email)} · richiesta del ${esc(when(t.created_at))}</div>
        <div><b>Specializzazione:</b> ${esc(t.specialty || '-')} · <b>N. iscrizione all'ordine:</b> ${esc(t.order_number || '-')}</div>
        <div class="bio">${esc(t.bio || '')}</div>
        <div class="row">
          ${t.has_cv ? `<a class="btn" href="/api/admin/tutors/${t.id}/cv" target="_blank" rel="noopener">Apri il CV (PDF)</a>` : '<span class="muted">Nessun CV</span>'}
          ${t.email_verified_at
            ? `<button type="button" class="primary" data-tutor="approve" data-id="${t.id}" data-name="${esc(t.name)}">Approva</button>`
            : '<span class="muted">Email non ancora confermata dal tutor</span>'}
          <button type="button" class="danger" data-tutor="reject" data-id="${t.id}" data-name="${esc(t.name)}">Rifiuta</button>
        </div>
      </div>`).join('');
  }

  $('tutors-list').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-tutor]');
    if (!btn) return;
    const { tutor: action, id, name } = btn.dataset;
    let body = {};
    if (action === 'approve') {
      if (!window.confirm(`Approvare ${name}? Potrà accedere come Tutor e riceverà un'email.`)) return;
    } else {
      const reason = window.prompt(`Rifiutare ${name}? L'account e il CV verranno ELIMINATI.\n\nMotivo (facoltativo, finisce nel registro):`);
      if (reason === null) return;
      body = { reason };
    }
    btn.disabled = true;
    try {
      await post(`/api/admin/tutors/${id}/${action}`, body);
      toast(action === 'approve' ? 'Tutor approvato.' : 'Richiesta rifiutata, account eliminato.');
      loadTutors();
    } catch (e) { handleError(e); btn.disabled = false; }
  });

  // ---------- scheda Registro ----------
  let oldestId = null;
  async function loadAudit(reset) {
    if (reset) { oldestId = null; $('audit-body').innerHTML = ''; }
    try {
      const { entries } = await get('/api/admin/audit?limit=100' + (oldestId ? `&before=${oldestId}` : ''));
      if (entries.length) oldestId = entries[entries.length - 1].id;
      $('audit-more').hidden = entries.length < 100;
      $('audit-body').insertAdjacentHTML('beforeend', entries.map(r => `
        <tr>
          <td>${esc(when(r.created_at))}</td>
          <td>${esc(r.admin_email || '-')}</td>
          <td>${esc(SOURCE_LABEL[r.source] || r.source)}</td>
          <td>${esc(ACTION_LABEL[r.action] || r.action)}</td>
          <td>${esc(r.target_email || '')}</td>
          <td>${esc(r.ip || '')}</td>
          <td class="details">${r.details ? esc(Object.entries(r.details).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(' · ')) : ''}</td>
        </tr>`).join(''));
    } catch (e) { handleError(e); }
  }
  $('audit-more').addEventListener('click', () => loadAudit(false));

  start();
})();
