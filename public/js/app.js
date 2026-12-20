// app.js — logica dell'interfaccia: stato in memoria della pagina corrente,
// navigazione tra le "pagine" (sezioni della stessa pagina HTML che si
// mostrano/nascondono), e tutte le chiamate all'API per leggere/scrivere dati
// reali (vedi api.js). Questo sostituisce gli array finti del prototipo.

const EMOJI_OPTIONS = ['🦊','🐢','🦉','🐝','🌟','🚀','🎨','🎧','🌊','🔥','🍃','🐨'];
const CAT_CLASS = { Routine:'agenda-cat-routine', Scuola:'agenda-cat-scuola', Focus:'agenda-cat-focus', Energia:'agenda-cat-energia', Lavoro:'agenda-cat-lavoro', Casa:'agenda-cat-casa', 'Tempo libero':'agenda-cat-tempolibero', Benessere:'agenda-cat-benessere', Studio:'agenda-cat-scuola', Salute:'agenda-cat-benessere' };
// Emoji accanto a ogni categoria.
const CAT_EMOJI = { Lavoro:'💼', Studio:'📚', Scuola:'📚', Salute:'❤️', Benessere:'❤️', 'Tempo libero':'🌿', Casa:'🌿', Routine:'🔄', Focus:'🎯', Energia:'⚡' };
function catLabel(c) { return (CAT_EMOJI[c] ? CAT_EMOJI[c] + ' ' : '') + c; }
const STATUS_LABEL = { done:'Fatta', active:'In corso', todo:'Da fare' };
const ROUTINE_CATEGORY = { teen:'Studio', adult:'Lavoro' };
const CAPACITY_HINTS = {
  bassa:'Energia e focus bassi oggi: partiamo dalle attività più leggere.',
  media:'Energia nella media: un mix equilibrato va bene.',
  alta:'Hai buona energia e focus: puoi affrontare anche qualcosa di più impegnativo.',
};

const state = {
  user: null,
  therapistLink: null,
  categories: [],
  agendaDate: null,
  agendaItems: [],
  todayState: { energy: 50, focus: 50, stress: 50, sleep: 50 },
  summary: null,
  therapistPatients: [],
  currentTherapistChatPatientId: null,
  currentTherapistChatPatientName: null,
};

/* ========================= BOOT / AUTH ========================= */
async function boot() {
  // Pagina aperta da un link ricevuto per email (conferma email / nuova password)?
  if (await handleEmailLinks()) return;
  try {
    const me = await api.get('/api/auth/me');
    state.user = me.user;
    state.therapistLink = me.therapistLink;
    if (state.user.role === 'patient' && !state.therapistLink) {
      if (me.pendingTherapistRequest) showPairingWaiting(me.pendingTherapistRequest);
      else showPairing();
    } else if (state.user.role === 'parent') {
      await showParentLinkIfNeeded();
    } else {
      await enterApp();
    }
  } catch (e) {
    showAuth();
  }
}

/* ========================= INTRODUZIONE (prima visita) ========================= */
// Quattro schermate di benvenuto mostrate una sola volta, prima di accesso e
// registrazione. Ricordiamo che sono già state viste nel browser.
const INTRO_STEPS = 4;
const INTRO_BUTTONS = ['Scopri come funziona →', 'Continua →', 'Continua →', 'Inizia il tuo percorso →'];
let introStep = 1;
function introAlreadySeen() {
  try { return localStorage.getItem('adhd_intro_seen') === '1'; } catch (e) { return false; }
}
function showIntroStep(n) {
  introStep = Math.max(1, Math.min(INTRO_STEPS, n));
  for (let i = 1; i <= INTRO_STEPS; i++) {
    document.getElementById('intro-step-' + i).style.display = i === introStep ? 'block' : 'none';
  }
  document.querySelectorAll('#intro-dots span').forEach((d, i) => d.classList.toggle('active', i === introStep - 1));
  document.getElementById('intro-next-btn').textContent = INTRO_BUTTONS[introStep - 1];
  document.getElementById('intro-back-btn').style.display = introStep > 1 ? 'block' : 'none';
  window.scrollTo(0, 0);
}
function nextIntro() {
  if (introStep < INTRO_STEPS) { showIntroStep(introStep + 1); return; }
  try { localStorage.setItem('adhd_intro_seen', '1'); } catch (e) {}
  document.getElementById('view-intro').style.display = 'none';
  showAuth();
  showAuthTab('register');
}
function prevIntro() { showIntroStep(introStep - 1); }

// opts.skipIntro: salta l'introduzione anche se non è mai stata vista (es. chi
// arriva da un link email ha già un account).
function showAuth(opts) {
  if (opts && opts.skipIntro) {
    try { localStorage.setItem('adhd_intro_seen', '1'); } catch (e) {}
  }
  if (!introAlreadySeen()) {
    document.getElementById('view-auth').style.display = 'none';
    document.getElementById('view-intro').style.display = 'flex';
    showIntroStep(1);
    return;
  }
  document.getElementById('view-intro').style.display = 'none';
  document.getElementById('view-auth').style.display = 'flex';
  document.getElementById('view-pairing').style.display = 'none';
  document.getElementById('view-pairing-waiting').style.display = 'none';
  document.getElementById('view-parent-link').style.display = 'none';
  document.getElementById('view-notifications').style.display = 'none';
  document.getElementById('view-consent').style.display = 'none';
  document.getElementById('view-goals').style.display = 'none';
  document.getElementById('app-root').style.display = 'none';
}

// Riquadri della schermata di accesso: se ne vede uno alla volta. Le linguette
// "Accedi / Crea account" compaiono solo con i primi due.
const AUTH_PANELS = ['form-login', 'form-register', 'form-forgot', 'form-reset', 'auth-message'];
function showAuthPanel(name) {
  AUTH_PANELS.forEach(id => { document.getElementById(id).style.display = id === name ? 'block' : 'none'; });
  document.getElementById('auth-tabs').style.display = (name === 'form-login' || name === 'form-register') ? 'flex' : 'none';
  window.scrollTo(0, 0);
}

function showAuthTab(tab) {
  document.getElementById('tab-login').classList.toggle('active', tab === 'login');
  document.getElementById('tab-register').classList.toggle('active', tab === 'register');
  document.getElementById('login-resend-btn').style.display = 'none';
  showAuthPanel(tab === 'login' ? 'form-login' : 'form-register');
}

/* ========================= VERIFICA EMAIL E RECUPERO PASSWORD ========================= */
// Flusso completo spiegato in server/routes/auth.js. Qui solo l'interfaccia.

// Riquadro di messaggio generico. resendEmail: se indicato, mostra il pulsante
// "Inviala di nuovo" per la conferma dell'email di quell'indirizzo.
let authMessageResendEmail = null;
function showAuthMessage({ icon, title, text, note, resendEmail }) {
  showAuth({ skipIntro: true });
  document.getElementById('auth-message-icon').className = 'ti ' + (icon || 'ti-mail-check');
  document.getElementById('auth-message-title').textContent = title || '';
  document.getElementById('auth-message-text').textContent = text || '';
  document.getElementById('auth-message-note').textContent = note || '';
  authMessageResendEmail = resendEmail || null;
  document.getElementById('auth-message-resend').style.display = resendEmail ? 'flex' : 'none';
  showAuthPanel('auth-message');
}

// Dopo la registrazione: "Controlla la tua email".
function showCheckYourEmail(email, isTutor) {
  showAuthMessage({
    icon: 'ti-mail-check',
    title: 'Controlla la tua email',
    text: `Ti abbiamo inviato un link a ${email}. Aprilo per confermare il tuo indirizzo e attivare l'account (vale 48 ore).`
      + (isTutor ? ' Dopo la conferma la tua richiesta di account Tutor passerà all\'approvazione.' : ''),
    note: 'Non la trovi? Guarda anche nella cartella spam o promozioni.',
    resendEmail: email,
  });
}

async function resendVerification(email, noteEl) {
  try {
    const data = await api.post('/api/auth/resend-verification', { email });
    noteEl.textContent = data.message;
  } catch (e) {
    noteEl.textContent = e.message;
  }
}
function resendVerificationFromMessage() {
  if (authMessageResendEmail) resendVerification(authMessageResendEmail, document.getElementById('auth-message-note'));
}
function resendVerificationFromLogin() {
  const email = document.getElementById('login-email').value.trim();
  resendVerification(email, document.getElementById('login-error'));
  document.getElementById('login-resend-btn').style.display = 'none';
}

function showForgotPassword() {
  showAuth({ skipIntro: true });
  document.getElementById('forgot-email').value = document.getElementById('login-email').value.trim();
  document.getElementById('forgot-error').textContent = '';
  showAuthPanel('form-forgot');
}

async function submitForgotPassword() {
  const email = document.getElementById('forgot-email').value.trim();
  const errEl = document.getElementById('forgot-error');
  errEl.textContent = '';
  if (!email) { errEl.textContent = 'Inserisci la tua email.'; return; }
  const btn = document.getElementById('forgot-btn');
  btn.disabled = true;
  try {
    const data = await api.post('/api/auth/forgot-password', { email });
    showAuthMessage({ icon: 'ti-mail-check', title: 'Controlla la tua email', text: data.message });
  } catch (e) {
    errEl.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
}

// Codice del link "nuova password", tenuto solo in memoria (non nell'indirizzo).
let resetToken = null;
async function submitResetPassword() {
  const p1 = document.getElementById('reset-password').value;
  const p2 = document.getElementById('reset-password2').value;
  const errEl = document.getElementById('reset-error');
  errEl.textContent = '';
  if (p1.length < 8) { errEl.textContent = 'La password deve avere almeno 8 caratteri.'; return; }
  if (p1 !== p2) { errEl.textContent = 'Le due password non coincidono.'; return; }
  const btn = document.getElementById('reset-btn');
  btn.disabled = true;
  try {
    await api.post('/api/auth/reset-password', { token: resetToken, password: p1 });
    resetToken = null;
    document.getElementById('reset-password').value = '';
    document.getElementById('reset-password2').value = '';
    showAuthMessage({ icon: 'ti-circle-check', title: 'Password aggiornata', text: 'Ora puoi accedere con la nuova password.' });
  } catch (e) {
    errEl.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
}

// I link nelle email hanno la forma  https://.../#verifica-email=CODICE  oppure
// https://.../#reimposta-password=CODICE. Il codice sta dopo "#" così non viene
// mai spedito al server dentro l'indirizzo (né finisce nei log): lo leggiamo
// qui, lo togliamo subito dalla barra degli indirizzi e lo mandiamo all'API.
// Restituisce true se ha gestito un link (e quindi boot() non deve proseguire).
async function handleEmailLinks() {
  const m = location.hash.match(/^#(verifica-email|reimposta-password)=([A-Za-z0-9_-]+)$/);
  if (!m) return false;
  history.replaceState(null, '', location.pathname + location.search);
  const [, action, token] = m;

  if (action === 'reimposta-password') {
    resetToken = token;
    showAuth({ skipIntro: true });
    document.getElementById('reset-error').textContent = '';
    showAuthPanel('form-reset');
    return true;
  }

  try {
    const data = await api.post('/api/auth/verify-email', { token });
    if (data.pendingApproval) {
      showAuthMessage({
        icon: 'ti-circle-check',
        title: 'Email confermata',
        text: 'La tua richiesta di account Tutor è stata inviata per l\'approvazione. Riceverai un\'email appena l\'account sarà attivo, poi potrai accedere.',
      });
      return true;
    }
    // Email confermata: l'utente è già dentro e prosegue con la configurazione
    // iniziale, esattamente come faceva prima subito dopo la registrazione.
    state.user = data.user;
    state.therapistLink = null;
    document.getElementById('view-intro').style.display = 'none';
    showNotificationsPrefs();
  } catch (e) {
    showAuthMessage({ icon: 'ti-alert-circle', title: 'Link non valido', text: e.message });
  }
  return true;
}

// Il selettore in registrazione ha 4 opzioni ("14-17", ">18", "Genitore",
// "Terapeuta"): le prime due sono entrambe pazienti, cambia solo la fascia
// d'età; le altre due sono ruoli a sé. registerChoice tiene la scelta grezza
// del pulsante, registerRole/registerAgeRange quella effettiva da mandare al server.
let registerChoice = 'teen';
let registerRole = 'patient';
let registerAgeRange = 'teen';
function setRegisterRole(choice) {
  registerChoice = choice;
  registerRole = (choice === 'teen' || choice === 'adult') ? 'patient' : choice;
  registerAgeRange = (choice === 'teen' || choice === 'adult') ? choice : null;
  ['teen', 'adult', 'parent', 'therapist'].forEach(c => {
    document.getElementById('role-btn-' + c).classList.toggle('active', c === choice);
  });
  ['specialty', 'order', 'bio', 'cv'].forEach(f => {
    document.getElementById('reg-' + f + '-group').style.display = choice === 'therapist' ? 'block' : 'none';
  });
  ['birth', 'phone'].forEach(f => {
    document.getElementById('reg-' + f + '-group').style.display = choice === 'therapist' ? 'none' : 'block';
  });
}

async function doLogin() {
  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  const errEl = document.getElementById('login-error');
  errEl.textContent = '';
  try {
    const data = await api.post('/api/auth/login', { email, password });
    // Account admin: niente app, si prosegue nell'area admin (codice MFA).
    if (data.admin) { window.location.href = data.redirect || '/admin/'; return; }
    state.user = data.user;
    const me = await api.get('/api/auth/me');
    state.therapistLink = me.therapistLink;
    if (state.user.role === 'patient' && !state.therapistLink) {
      if (me.pendingTherapistRequest) showPairingWaiting(me.pendingTherapistRequest);
      else showPairing();
    }
    else if (state.user.role === 'parent') await showParentLinkIfNeeded();
    else await enterApp();
  } catch (e) {
    errEl.textContent = e.message;
    // Account esistente ma email non confermata: offriamo di rispedire il link.
    document.getElementById('login-resend-btn').style.display =
      (e.data && e.data.code === 'EMAIL_NOT_VERIFIED') ? 'flex' : 'none';
  }
}

async function doRegister() {
  const errEl = document.getElementById('register-error');
  errEl.textContent = '';
  const payload = {
    role: registerRole,
    name: document.getElementById('reg-name').value.trim(),
    email: document.getElementById('reg-email').value.trim(),
    password: document.getElementById('reg-password').value,
  };
  if (registerRole !== 'therapist') {
    payload.birthDate = document.getElementById('reg-birth').value;
    payload.phone = document.getElementById('reg-phone').value.trim();
    if (!payload.birthDate || !payload.phone) { errEl.textContent = 'Inserisci data di nascita e numero di cellulare.'; return; }
  }
  if (registerRole === 'patient') payload.ageRange = registerAgeRange;
  else if (registerRole === 'therapist') {
    payload.specialty = document.getElementById('reg-specialty').value.trim();
    payload.bio = document.getElementById('reg-bio').value.trim();
    payload.orderNumber = document.getElementById('reg-order').value.trim();
    if (!payload.specialty || !payload.bio || !payload.orderNumber) { errEl.textContent = 'Compila specializzazione, numero di iscrizione all\'ordine e breve descrizione.'; return; }
    const cvFile = document.getElementById('reg-cv').files[0];
    if (!cvFile) { errEl.textContent = 'Carica il tuo CV in formato PDF.'; return; }
    if (cvFile.type !== 'application/pdf') { errEl.textContent = 'Il CV deve essere un file PDF.'; return; }
    if (cvFile.size > 3 * 1024 * 1024) { errEl.textContent = 'CV troppo grande: massimo 3MB.'; return; }
    payload.cvBase64 = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(new Error('Non riesco a leggere il file.'));
      r.readAsDataURL(cvFile);
    });
  }

  try {
    const data = await api.post('/api/auth/register', payload);
    // Nessun accesso automatico: prima va confermata l'email (link inviato).
    // Dopo la conferma l'onboarding riparte da handleEmailLinks().
    showCheckYourEmail(data.email, data.pendingApproval);
  } catch (e) {
    errEl.textContent = e.message;
  }
}

/* ========================= NOTIFICHE (subito dopo la registrazione) ========================= */
function showNotificationsPrefs() {
  document.getElementById('view-auth').style.display = 'none';
  document.getElementById('view-pairing').style.display = 'none';
  document.getElementById('view-pairing-waiting').style.display = 'none';
  document.getElementById('view-parent-link').style.display = 'none';
  document.getElementById('app-root').style.display = 'none';
  document.getElementById('view-notifications').style.display = 'flex';
}

async function saveNotificationsPrefs() {
  const payload = {
    push: document.getElementById('notif-push').checked,
    email: document.getElementById('notif-email').checked,
    reminders: document.getElementById('notif-reminders').checked,
  };
  try { await api.put('/api/profile/notifications', payload); } catch (e) { /* non blocchiamo l'accesso per un errore qui */ }
  if (payload.push) askBrowserNotifications();
  document.getElementById('view-notifications').style.display = 'none';
  showConsentScreen();
}

/* ========================= PRIVACY E CONSENSO INFORMATO (subito dopo, una sola volta) ========================= */
function showConsentScreen() {
  document.getElementById('view-notifications').style.display = 'none';
  document.getElementById('consent-privacy').checked = false;
  document.getElementById('consent-informed').checked = false;
  document.getElementById('consent-error').textContent = '';
  updateConsentButton();
  document.getElementById('view-consent').style.display = 'flex';
}

function updateConsentButton() {
  const ok = document.getElementById('consent-privacy').checked && document.getElementById('consent-informed').checked;
  document.getElementById('consent-continue-btn').disabled = !ok;
}

async function submitConsent() {
  const errEl = document.getElementById('consent-error');
  errEl.textContent = '';
  if (!document.getElementById('consent-privacy').checked || !document.getElementById('consent-informed').checked) {
    errEl.textContent = 'Per continuare devi accettare sia la privacy sia il consenso informato.';
    return;
  }
  const payload = {
    privacy: document.getElementById('consent-privacy').checked,
    consent: document.getElementById('consent-informed').checked,
  };
  try {
    await api.put('/api/profile/consent', payload);
  } catch (e) {
    errEl.textContent = e.message;
    return;
  }
  document.getElementById('view-consent').style.display = 'none';
  document.getElementById('view-goals').style.display = 'none';
  if (state.user.role === 'patient') showGoalsScreen();
  else if (state.user.role === 'parent') await showParentLinkIfNeeded();
  else await enterApp();
}

/* ========================= OBIETTIVI (subito dopo, solo pazienti) ========================= */
function showGoalsScreen() {
  document.getElementById('view-consent').style.display = 'none';
  document.getElementById('view-goals').style.display = 'none';
  document.querySelectorAll('#view-goals .goal-option').forEach(cb => cb.checked = false);
  document.getElementById('view-goals').style.display = 'flex';
}

async function submitGoals() {
  const goals = [...document.querySelectorAll('#view-goals .goal-option:checked')].map(cb => cb.value);
  try { await api.put('/api/profile/goals', { goals }); } catch (e) { /* non blocchiamo l'accesso per un errore qui */ }
  document.getElementById('view-goals').style.display = 'none';
  showPairing();
}

async function doLogout() {
  try { await api.post('/api/auth/logout'); } catch (e) {}
  window.location.reload();
}

/* ========================= PAIRING (solo pazienti) ========================= */
async function showPairing() {
  document.getElementById('view-auth').style.display = 'none';
  document.getElementById('view-pairing-waiting').style.display = 'none';
  document.getElementById('view-notifications').style.display = 'none';
  document.getElementById('view-consent').style.display = 'none';
  document.getElementById('view-goals').style.display = 'none';
  document.getElementById('app-root').style.display = 'none';
  document.getElementById('view-pairing').style.display = 'flex';
  const errEl = document.getElementById('pairing-error');
  errEl.textContent = '';
  try {
    const { therapists } = await api.get('/api/therapists');
    const list = document.getElementById('pairing-list');
    list.innerHTML = '';
    if (!therapists.length) {
      list.innerHTML = '<p class="empty-hint">Nessun tutor disponibile al momento. Puoi comunque provare l\'assegnazione casuale più tardi, oppure chiedere a chi gestisce l\'app di aggiungerne uno.</p>';
      return;
    }
    therapists.forEach(t => {
      const card = document.createElement('div');
      card.className = 'therapist-pick-card';
      // La foto vera (se caricata dal tutor) ha sempre la precedenza
      // sull'emoji: è quello che rende il profilo riconoscibile a colpo
      // d'occhio quando il paziente sta scegliendo.
      const avatarHtml = t.avatar_photo
        ? `<img src="${escapeHtml(t.avatar_photo)}" alt="">`
        : escapeHtml(t.avatar || '🧑‍⚕️');
      card.innerHTML = `
        <div class="therapist-pick-head">
          <div class="therapist-pick-avatar">${avatarHtml}</div>
          <div>
            <div class="therapist-pick-name">${escapeHtml(t.name)}</div>
            ${t.specialty ? `<div class="therapist-pick-specialty">${escapeHtml(t.specialty)}</div>` : ''}
            ${t.order_number ? `<div class="therapist-pick-specialty">Iscrizione all'ordine n. ${escapeHtml(t.order_number)}</div>` : ''}
          </div>
        </div>
        ${t.bio ? `<div class="therapist-pick-bio">${escapeHtml(t.bio)}</div>` : ''}`;
      card.onclick = () => choosePairing(t.id);
      list.appendChild(card);
    });
  } catch (e) {
    errEl.textContent = e.message;
  }
}

// La richiesta NON collega subito: resta "in attesa" finché il tutor non la
// accetta dalla sua pagina. Mostriamo quindi la schermata di attesa invece di
// entrare direttamente nell'app.
async function choosePairing(therapistId) {
  const errEl = document.getElementById('pairing-error');
  try {
    const data = await api.post('/api/therapists/pair', { therapistId });
    showPairingWaiting(data.request);
  } catch (e) {
    errEl.textContent = e.message;
  }
}

async function pairRandom() {
  const errEl = document.getElementById('pairing-error');
  try {
    const data = await api.post('/api/therapists/pair', { random: true });
    showPairingWaiting(data.request);
  } catch (e) {
    errEl.textContent = e.message;
  }
}

async function pairByCode() {
  const errEl = document.getElementById('pairing-error');
  errEl.textContent = '';
  const code = document.getElementById('pairing-code').value.trim();
  if (!code) { errEl.textContent = 'Inserisci il codice.'; return; }
  try {
    const data = await api.post('/api/therapists/pair', { code });
    showPairingWaiting(data.request);
  } catch (e) {
    errEl.textContent = e.message;
  }
}

function showPairingWaiting(request) {
  document.getElementById('view-auth').style.display = 'none';
  document.getElementById('view-pairing').style.display = 'none';
  document.getElementById('view-parent-link').style.display = 'none';
  document.getElementById('view-notifications').style.display = 'none';
  document.getElementById('view-consent').style.display = 'none';
  document.getElementById('view-goals').style.display = 'none';
  document.getElementById('app-root').style.display = 'none';
  document.getElementById('view-pairing-waiting').style.display = 'flex';
  document.getElementById('pairing-waiting-name').textContent = (request && request.therapist_name) || 'il tutor scelto';
  document.getElementById('pairing-waiting-error').textContent = '';
  // Segnamo che l'utente ha visto la schermata di attesa: al prossimo avvio
  // dell'app, se nel frattempo il tutor ha accettato, mostreremo un avviso di
  // conferma nella dashboard invece di entrare in silenzio.
  localStorage.setItem('pendingTutorNotify', '1');
  startPairingPolling();
}

// Finché l'utente è sulla schermata "in attesa", controlliamo ogni pochi
// secondi se il tutor ha accettato: appena succede, entra da solo nell'app.
let pairingPollTimer = null;
function startPairingPolling() {
  clearInterval(pairingPollTimer);
  pairingPollTimer = setInterval(async () => {
    const waiting = document.getElementById('view-pairing-waiting');
    if (!waiting || waiting.style.display !== 'flex') { clearInterval(pairingPollTimer); return; }
    try {
      const me = await api.get('/api/auth/me');
      if (me.therapistLink) {
        clearInterval(pairingPollTimer);
        state.user = me.user;
        state.therapistLink = me.therapistLink;
        await enterApp();
      } else if (!me.pendingTherapistRequest) {
        clearInterval(pairingPollTimer);
        showPairing();
      }
    } catch (e) { /* riproviamo al prossimo giro */ }
  }, 5000);
}

async function cancelPairingRequest() {
  const errEl = document.getElementById('pairing-waiting-error');
  errEl.textContent = '';
  try {
    await api.del('/api/therapists/pair');
    localStorage.removeItem('pendingTutorNotify');
    showPairing();
  } catch (e) {
    errEl.textContent = e.message;
  }
}

/* ========================= COLLEGAMENTO GENITORE-FIGLIO/A ========================= */
// Se il genitore non ha ancora nessun figlio/a collegato, mostriamo la
// schermata per inserire il codice invece di entrare subito nell'app.
async function showParentLinkIfNeeded() {
  const { children } = await api.get('/api/family/children');
  state.children = children;
  if (!children.length) {
    showParentLink();
  } else {
    await enterApp();
  }
}

function showParentLink() {
  document.getElementById('view-auth').style.display = 'none';
  document.getElementById('view-pairing').style.display = 'none';
  document.getElementById('view-pairing-waiting').style.display = 'none';
  document.getElementById('view-notifications').style.display = 'none';
  document.getElementById('view-consent').style.display = 'none';
  document.getElementById('view-goals').style.display = 'none';
  document.getElementById('app-root').style.display = 'none';
  document.getElementById('view-parent-link').style.display = 'flex';
  document.getElementById('parent-link-error').textContent = '';
  document.getElementById('parent-link-code').value = '';
}

async function submitParentLinkCode() {
  const errEl = document.getElementById('parent-link-error');
  errEl.textContent = '';
  const code = document.getElementById('parent-link-code').value.trim();
  if (!code) { errEl.textContent = 'Inserisci il codice.'; return; }
  try {
    await api.post('/api/family/link', { code });
    const { children } = await api.get('/api/family/children');
    state.children = children;
    await enterApp();
  } catch (e) {
    errEl.textContent = e.message;
  }
}

/* ========================= INGRESSO NELL'APP ========================= */
async function enterApp() {
  document.getElementById('view-auth').style.display = 'none';
  document.getElementById('view-pairing').style.display = 'none';
  document.getElementById('view-pairing-waiting').style.display = 'none';
  document.getElementById('view-parent-link').style.display = 'none';
  document.getElementById('view-notifications').style.display = 'none';
  document.getElementById('view-consent').style.display = 'none';
  document.getElementById('view-goals').style.display = 'none';
  document.getElementById('app-root').style.display = 'flex';

  applyRoleVisibility();
  renderAllAvatars();
  buildMobileBar();

  const displayName = state.user.nickname || state.user.name;
  document.getElementById('acct-name-el').textContent = displayName;
  document.getElementById('dd-name').textContent = displayName;
  document.getElementById('dd-role').textContent = state.user.role === 'therapist' ? (state.user.specialty || 'Tutor') : (state.user.role === 'parent' ? 'Genitore' : (state.user.job || 'Utente'));

  if (state.user.role === 'therapist') startRequestsPolling();
  else clearInterval(requestsPollTimer);

  if (state.user.role === 'patient') {
    document.getElementById('home-greeting').textContent = `Ciao ${displayName}.`;
    document.getElementById('home-sub').textContent = "Bentornato/a: qui trovi il Coach IA, l'agenda e la tua dashboard.";
    // Se avevamo lasciato l'utente sulla schermata "in attesa" e nel frattempo
    // il tutor ha accettato, mostriamo un avviso una tantum invece di entrare
    // in silenzio: è il nostro "notifica dentro l'app".
    const tutorBanner = document.getElementById('tutor-accepted-banner');
    if (localStorage.getItem('pendingTutorNotify') && state.therapistLink) {
      tutorBanner.style.display = 'block';
      localStorage.removeItem('pendingTutorNotify');
    } else {
      tutorBanner.style.display = 'none';
    }
    showWelcomeBackIfNeeded();
  } else if (state.user.role === 'parent') {
    document.getElementById('home-greeting').textContent = `Bentornato/a, ${displayName}.`;
    document.getElementById('home-sub').textContent = 'Qui trovi i tuoi figli/e collegati e quello che condividono.';
  } else {
    document.getElementById('home-greeting').textContent = `Bentornato/a, ${displayName}.`;
    document.getElementById('home-sub').textContent = 'Qui trovi i tuoi utenti in carico e il loro andamento reale.';
  }

  navigateTo('home');
}

function dismissTutorAcceptedBanner() {
  document.getElementById('tutor-accepted-banner').style.display = 'none';
}

function applyRoleVisibility() {
  const role = state.user.role;
  document.body.dataset.role = role;
  document.querySelectorAll('.role-patient').forEach(el => { el.style.display = role === 'patient' ? '' : 'none'; });
  document.querySelectorAll('.role-therapist').forEach(el => { el.style.display = role === 'therapist' ? '' : 'none'; });
  document.querySelectorAll('.role-parent').forEach(el => { el.style.display = role === 'parent' ? '' : 'none'; });

  if (role === 'patient') {
    const teen = state.user.age_group === 'teen';
    document.getElementById('sidebar-tag').textContent = teen ? 'Area adolescente' : 'Area adulto';
    document.getElementById('dash-badge').textContent = teen ? 'Adolescente' : 'Adulto';
    document.getElementById('dash-badge').className = 'page-badge' + (teen ? '' : ' page-badge-adult');
    document.getElementById('calendario-badge').className = 'page-badge' + (teen ? '' : ' page-badge-adult');
    document.getElementById('attivita-badge').className = 'page-badge' + (teen ? '' : ' page-badge-adult');
    document.getElementById('checkin-badge').className = 'page-badge' + (teen ? '' : ' page-badge-adult');
    document.getElementById('dash-checkin-btn').className = 'btn ' + (teen ? 'btn-primary' : 'btn-adult');
    document.getElementById('attivita-add-btn').className = 'btn ' + (teen ? 'btn-primary' : 'btn-adult');
    document.getElementById('dash-subtab-bar').className = 'subtab-bar' + (teen ? '' : ' adult');
    document.querySelectorAll('.progress-fill').forEach(el => el.classList.toggle('progress-fill-adult', !teen));
    document.querySelectorAll('.progress-range').forEach(el => el.classList.toggle('progress-range-adult', !teen));
    state.categories = teen ? ['Studio','Tempo libero','Salute'] : ['Lavoro','Tempo libero','Salute'];
    document.getElementById('messaggi-title').textContent = state.therapistLink ? state.therapistLink.therapist_name : 'Il tuo tutor';
    // Per gli account minorenni il codice per i genitori non si gestisce più
    // dal profilo del ragazzo/a: lo genera e lo condivide il tutor dalla sua
    // pagina (vedi loadTherapistPatientDetail). Per gli adulti resta invariato.
    document.getElementById('prof-link-code-group').style.display = teen ? 'none' : '';
    document.getElementById('prof-link-code-teen-hint').style.display = teen ? '' : 'none';
  }
}

/* ========================= NAVIGAZIONE ========================= */
const PAGE_LOADERS = {
  profilo: loadProfilePage,
  dashboard: loadDashboardPage,
  calendario: loadCalendarioPage,
  attivita: loadAttivitaPage,
  checkin: loadCheckinPage,
  messaggi: loadMessagesPage,
  therapist: loadTherapistPage,
  'therapist-review': loadTherapistReviewPage,
  parent: loadParentPage,
  'parent-child': loadParentChildPage,
};

// Un solo pulsante "Dashboard" nel menu, per entrambi i ruoli: per il
// paziente mostra la sua dashboard personale, per il terapeuta mostra
// l'elenco dei pazienti collegati (la sua vera "vista principale").
function resolveHomeTarget() {
  if (!state.user) return 'home';
  if (state.user.role === 'patient') return 'dashboard';
  if (state.user.role === 'parent') return 'parent';
  return 'therapist';
}

function navigate(id) {
  const highlightId = id; // il pulsante di menu da evidenziare resta sempre "Dashboard"
  const actualId = id === 'home' ? resolveHomeTarget() : id;
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  const target = document.getElementById('page-' + actualId);
  if (target) target.classList.add('active');
  document.querySelectorAll('.nav-item,.mobile-bar-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll(`[data-page="${highlightId}"]`).forEach(b => b.classList.add('active'));
  // Ogni pagina ha il suo colore pastello di sfondo (definito in CSS via
  // body[data-page="..."]): basta cambiare questo attributo, il resto lo fa
  // il CSS con una piccola dissolvenza.
  document.body.setAttribute('data-page', actualId);
  window.scrollTo(0, 0);
  closeDropdown();
}

function navigateTo(id) {
  if (id === 'therapist-review' && state.user && state.user.role === 'therapist' && !state.currentTherapistChatPatientId) {
    showToast('Scegli prima un utente dalla Home, poi apri la Revisione.');
    id = 'home';
  }
  navigate(id);
  const actualId = id === 'home' ? resolveHomeTarget() : id;
  if (PAGE_LOADERS[actualId]) PAGE_LOADERS[actualId]();
}

function goToAgenda() {
  const card = document.getElementById('today-card');
  if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function toggleAttivitaAddForm() {
  const card = document.getElementById('attivita-add-card');
  const willShow = card.style.display === 'none';
  card.style.display = willShow ? 'block' : 'none';
  if (willShow) {
    const routineCat = ROUTINE_CATEGORY[state.user.age_group];
    const catSelect = document.getElementById('attivita-new-cat');
    // Per gli adulti "Lavoro" è selezionabile anche qui (Tempo libero, Salute, Lavoro).
    catSelect.innerHTML = state.categories.filter(c => state.user.age_group !== 'teen' || c !== routineCat).map(c => `<option value="${c}">${catLabel(c)}</option>`).join('');
    document.getElementById('attivita-new-title').focus();
  }
}
async function submitAttivitaAdd() {
  const time = document.getElementById('attivita-new-time').value || '12:00';
  const titleEl = document.getElementById('attivita-new-title');
  const title = titleEl.value.trim();
  const category = document.getElementById('attivita-new-cat').value;
  if (!title) { titleEl.focus(); return; }
  await api.post('/api/agenda', { date: state.agendaDate, time, title, category });
  titleEl.value = '';
  document.getElementById('attivita-add-card').style.display = 'none';
  await reloadCurrentAgendaView();
}

// Alcune pagine con sotto-schede (es. "dash" -> #page-dashboard, "stats" ->
// #page-statistiche) hanno un nome scheda diverso dal nome della pagina:
// questa mappa tiene il collegamento in un unico posto.
const SCOPE_PAGE_ID = { dash: 'dashboard' };
function switchSubtab(scope, tab, btn) {
  const pageId = SCOPE_PAGE_ID[scope] || scope;
  // Le statistiche vivono dentro la Home (#stats-block): le loro schede non
  // devono interferire con quelle della Home e viceversa.
  const own = scope === 'stats' || scope === 'tstats';
  const root = own ? '#' + scope + '-block' : '#page-' + pageId;
  const inScope = el => own || !el.closest('#stats-block');
  document.querySelectorAll(root + ' .subtab-panel').forEach(p => { if (inScope(p)) p.classList.remove('active'); });
  document.getElementById(scope + '-tab-' + tab).classList.add('active');
  document.querySelectorAll(root + ' .subtab-btn').forEach(b => { if (inScope(b)) b.classList.remove('active'); });
  if (btn) btn.classList.add('active');
}

function buildMobileBar() {
  const wrap = document.getElementById('mobile-bar-nav');
  wrap.innerHTML = '';
  document.querySelectorAll('.sidebar .nav-item').forEach(navBtn => {
    if (navBtn.style.display === 'none') return;
    const btn = document.createElement('button');
    btn.className = 'mobile-bar-btn' + (navBtn.classList.contains('active') ? ' active' : '');
    btn.setAttribute('data-page', navBtn.getAttribute('data-page'));
    if (navBtn.classList.contains('role-patient')) btn.classList.add('role-patient');
    if (navBtn.classList.contains('role-therapist')) btn.classList.add('role-therapist');
    btn.innerHTML = navBtn.innerHTML;
    btn.onclick = () => navigateTo(navBtn.getAttribute('data-page'));
    wrap.appendChild(btn);
  });
}

/* ========================= DROPDOWN ACCOUNT ========================= */
function toggleDropdown() { document.getElementById('account-dropdown').classList.toggle('open'); }
function closeDropdown() { document.getElementById('account-dropdown').classList.remove('open'); }
document.addEventListener('click', e => { if (!e.target.closest('#account-bar')) closeDropdown(); });

/* ========================= AVATAR / PROFILO ========================= */
function renderAllAvatars() {
  const av = state.user.avatar || '🦊';
  const a = document.getElementById('acct-avatar-wrap'); if (a) a.textContent = av;
  const b = document.getElementById('dropdown-avatar-wrap'); if (b) b.textContent = av;
  const c = document.getElementById('preview-avatar-icon'); if (c) c.textContent = av;
}

function buildEmojiGrid() {
  const grid = document.getElementById('emoji-picker-grid'); if (!grid) return;
  grid.innerHTML = '';
  EMOJI_OPTIONS.forEach(e => {
    const d = document.createElement('div');
    d.className = 'emoji-option' + (state.user.avatar === e ? ' selected' : '');
    d.textContent = e;
    d.onclick = () => { state.user.avatar = e; buildEmojiGrid(); renderAllAvatars(); };
    grid.appendChild(d);
  });
}

function loadProfilePage() {
  buildEmojiGrid();
  renderAllAvatars();
  document.getElementById('prof-name').value = state.user.name || '';
  document.getElementById('prof-nickname').value = state.user.nickname || '';
  document.getElementById('prof-birth').value = state.user.birth_date || '';
  document.getElementById('pn-push').checked = !!state.user.notif_push;
  document.getElementById('pn-reminders').checked = !!state.user.notif_reminders;
  document.getElementById('pn-email').checked = !!state.user.notif_email;
  document.getElementById('pn-morning').value = state.user.notif_morning_time || '08:00';
  document.getElementById('pn-lead').value = String(state.user.notif_lead_min || 15);
  document.getElementById('prof-hello').textContent = state.user.nickname || state.user.name || '';
  document.getElementById('prof-birth').max = new Date().toISOString().slice(0, 10);
  if (state.user.role === 'patient') {
    document.getElementById('prof-goal').value = state.user.goal || '';
    document.getElementById('prof-job').value = state.user.job || '';
    loadLinkCodeBox();
  } else if (state.user.role === 'therapist') {
    document.getElementById('prof-specialty').value = state.user.specialty || '';
    document.getElementById('prof-bio').value = state.user.bio || '';
    loadTherapistLinkCodeBox();
    renderProfilePhotoPreview();
  }
}

// Mostra la foto già salvata (se c'è) nel riquadro rotondo del profilo.
function renderProfilePhotoPreview() {
  const img = document.getElementById('prof-photo-preview');
  const hint = document.getElementById('prof-photo-empty-hint');
  if (!img) return;
  if (state.user.avatar_photo) {
    img.src = state.user.avatar_photo;
    img.style.display = 'block';
    hint.style.display = 'none';
  } else {
    img.style.display = 'none';
    hint.style.display = 'block';
  }
}

async function uploadProfilePhoto() {
  const input = document.getElementById('prof-photo-input');
  const errEl = document.getElementById('profile-photo-error');
  errEl.textContent = '';
  const file = input.files && input.files[0];
  if (!file) { errEl.textContent = 'Scegli prima un file immagine.'; return; }
  if (file.size > 3 * 1024 * 1024) { errEl.textContent = 'Immagine troppo grande: massimo 3MB.'; return; }
  try {
    const imageBase64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Non sono riuscito a leggere il file.'));
      reader.readAsDataURL(file);
    });
    const data = await api.put('/api/profile/photo', { imageBase64 });
    state.user = data.user;
    renderProfilePhotoPreview();
    input.value = '';
    const el = document.getElementById('profile-photo-saved');
    el.style.display = 'block'; setTimeout(() => el.style.display = 'none', 2500);
  } catch (e) {
    errEl.textContent = e.message;
  }
}

async function removeProfilePhoto() {
  const errEl = document.getElementById('profile-photo-error');
  errEl.textContent = '';
  try {
    const data = await api.del('/api/profile/photo');
    state.user = data.user;
    renderProfilePhotoPreview();
  } catch (e) {
    errEl.textContent = e.message;
  }
}

// Il paziente vede qui il proprio codice per farsi collegare da un genitore
// (se non l'ha ancora generato, mostriamo solo il pulsante per crearlo).
function loadLinkCodeBox() {
  const box = document.getElementById('prof-link-code-box');
  if (!box) return;
  if (state.user.link_code) {
    box.textContent = state.user.link_code;
  } else {
    box.textContent = 'Nessun codice generato';
  }
}
async function generateLinkCode() {
  const data = await api.post('/api/family/code', {});
  state.user.link_code = data.code;
  loadLinkCodeBox();
}

// Stesso principio, lato terapeuta: un codice da condividere con un
// paziente che vuole collegarsi direttamente, senza passare dall'elenco.
function loadTherapistLinkCodeBox() {
  const box = document.getElementById('prof-therapist-link-code-box');
  if (!box) return;
  box.textContent = state.user.link_code || 'Nessun codice generato';
}
async function generateTherapistLinkCode() {
  const data = await api.post('/api/therapists/code', {});
  state.user.link_code = data.code;
  loadTherapistLinkCodeBox();
}

async function saveProfile() {
  const payload = {
    name: document.getElementById('prof-name').value.trim(),
    nickname: document.getElementById('prof-nickname').value.trim(),
    avatar: state.user.avatar,
  };
  if (state.user.role === 'patient') {
    payload.birth_date = document.getElementById('prof-birth').value;
    if (!payload.birth_date) { alert('Inserisci la tua data di nascita.'); document.getElementById('prof-birth').focus(); return; }
    payload.goal = document.getElementById('prof-goal').value;
    payload.job = document.getElementById('prof-job').value.trim();
  } else if (state.user.role === 'therapist') {
    payload.specialty = document.getElementById('prof-specialty').value.trim();
    payload.bio = document.getElementById('prof-bio').value.trim();
  }
  const data = await api.put('/api/profile', payload);
  state.user = data.user;
  const displayName = state.user.nickname || state.user.name;
  document.getElementById('acct-name-el').textContent = displayName;
  document.getElementById('dd-name').textContent = displayName;
  renderAllAvatars();
  const el = document.getElementById('profile-saved');
  el.style.display = 'block';
  setTimeout(() => el.style.display = 'none', 2500);
}

/* ========================= TIMER PER ATTIVITÀ ========================= */
// Un piccolo timer accanto a ogni attività dell'agenda: si sceglie la durata
// (5, 10, 15, 25 minuti), si avvia, si mette in pausa o si azzera.
const itemTimers = {}; // itemId -> { minutes, remaining, running, interval, title, rerender }
function fmtTimer(sec) {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}
function playTimerTone() {
  try {
    const ctx = new (window.AudioContext||window.webkitAudioContext)();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination);
    o.type = 'sine'; o.frequency.value = 550;
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime+0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime+0.9);
    o.start(); o.stop(ctx.currentTime+0.9);
  } catch (e) {}
}
function miniTimerHtml(item) {
  const t = itemTimers[item.id];
  if (!t) {
    return `<span class="mini-timer"><select class="mini-timer-sel" title="Durata del timer">${[5, 10, 15, 25].map(m => `<option value="${m}"${m === 15 ? ' selected' : ''}>${m} min</option>`).join('')}</select><button type="button" class="mini-timer-btn" data-act="start" title="Avvia il timer"><i class="ti ti-player-play"></i></button></span>`;
  }
  return `<span class="mini-timer active"><b class="mini-timer-display" data-item="${item.id}">${fmtTimer(t.remaining)}</b><button type="button" class="mini-timer-btn" data-act="toggle" title="${t.running ? 'Pausa' : 'Riprendi'}"><i class="ti ${t.running ? 'ti-player-pause' : 'ti-player-play'}"></i></button><button type="button" class="mini-timer-btn" data-act="reset" title="Annulla il timer"><i class="ti ti-x"></i></button></span>`;
}
function tickItemTimer(id) {
  const t = itemTimers[id];
  if (!t) return;
  t.remaining--;
  document.querySelectorAll(`.mini-timer-display[data-item="${id}"]`).forEach(el => { el.textContent = fmtTimer(Math.max(t.remaining, 0)); });
  if (t.remaining <= 0) {
    clearInterval(t.interval);
    const { title, rerender } = t;
    delete itemTimers[id];
    playTimerTone();
    showToast(`⏰ Tempo scaduto: «${title}». Ora fai una pausa vera.`);
    if (rerender) rerender();
  }
}
function startItemTimer(item, minutes, rerender) {
  const old = itemTimers[item.id];
  if (old) clearInterval(old.interval);
  const t = { minutes, remaining: minutes * 60, running: true, title: item.title, rerender };
  t.interval = setInterval(() => tickItemTimer(item.id), 1000);
  itemTimers[item.id] = t;
  if (rerender) rerender();
}
function toggleItemTimer(item, rerender) {
  const t = itemTimers[item.id];
  if (!t) return;
  if (t.running) { clearInterval(t.interval); t.running = false; }
  else { t.running = true; t.interval = setInterval(() => tickItemTimer(item.id), 1000); }
  if (rerender) rerender();
}
function resetItemTimer(item, rerender) {
  const t = itemTimers[item.id];
  if (t) clearInterval(t.interval);
  delete itemTimers[item.id];
  if (rerender) rerender();
}
function parseStepMinutes(text) {
  const m = text.match(/(\d+)\s*min/i);
  return m ? parseInt(m[1], 10) : 15;
}

/* ========================= DASHBOARD (agenda + stato + stats) ========================= */
function todayIso() { return new Date().toISOString().slice(0,10); }

async function loadAgendaAndState() {
  state.agendaDate = todayIso();
  const [agendaRes, stateRes, summaryRes] = await Promise.all([
    api.get('/api/agenda?date=' + state.agendaDate),
    api.get('/api/agenda/state/today?date=' + state.agendaDate),
    api.get('/api/stats/summary'),
  ]);
  state.agendaItems = agendaRes.items;
  state.categories = agendaRes.categories;
  state.todayState = stateRes.state;
  state.summary = summaryRes;
}

async function loadDashboardPage() {
  await loadAgendaAndState();
  const teen = state.user.age_group === 'teen';
  document.getElementById('dash-greeting').textContent = `Ciao, ${state.user.nickname || state.user.name}`;
  document.getElementById('dash-suggested-title').textContent = teen ? 'Attività consigliate' : 'Task prioritari';

  ['energy:energia','focus:focus','stress:stress','sleep:sonno'].forEach(pair => {
    const [key, domId] = pair.split(':');
    const v = state.todayState[key] === null || state.todayState[key] === undefined ? 50 : state.todayState[key];
    document.getElementById('dash-' + domId + '-range').value = v;
    document.getElementById('dash-' + domId + '-val').textContent = v + '%';
    document.getElementById('dash-' + domId + '-fill').style.width = v + '%';
    setBattery(domId, v);
  });

  const catSelect = document.getElementById('dash-new-cat');
  catSelect.innerHTML = state.categories.map(c => `<option value="${c}">${catLabel(c)}</option>`).join('');

  renderGoalCards();
  renderAgendaList();
  renderAgendaPreview();
  renderSuggested();
  renderTodaySummary();
  loadStars();
  loadStatistichePage();
  loadQuickMood();
}

// "Come ti senti oggi?": scelta rapida con le faccine (una al giorno).
const QUICK_MOOD_REPLIES = {
  benissimo: 'Che bello! Goditi la giornata 🎉',
  bene: 'Ottimo, continua così 🙂',
  cosi_cosi: 'Va bene anche così. Un passo alla volta 💛',
  triste: 'Grazie per averlo detto. Se ti va, scrivilo al tuo tutor 💙',
  arrabbiato: 'Capita. Respira: se vuoi, puoi parlarne col tuo tutor 💙',
};
const QUICK_MOOD_LABELS = { benissimo: 'Benissimo', bene: 'Bene', cosi_cosi: 'Così così', triste: 'Triste', arrabbiato: 'Arrabbiato' };
const QUICK_MOOD_FACES = { benissimo: '😄', bene: '🙂', cosi_cosi: '😐', triste: '😢', arrabbiato: '😠' };

function markQuickMood(label) {
  document.querySelectorAll('#dash-mood-options .mood-btn').forEach(b => {
    b.classList.toggle('selected', b.dataset.mood === label);
  });
  const saved = document.getElementById('dash-mood-saved');
  if (saved) {
    if (label && QUICK_MOOD_LABELS[label]) {
      saved.style.display = 'block';
      saved.textContent = `${QUICK_MOOD_FACES[label]} Registrato nel diario: oggi ti senti "${QUICK_MOOD_LABELS[label].toLowerCase()}".`;
    } else {
      saved.style.display = 'none';
    }
  }
}
async function loadQuickMood() {
  try {
    const { label } = await api.get('/api/checkins/quick/today');
    markQuickMood(label);
  } catch (e) { console.error('Errore umore di oggi:', e); }
}
async function saveQuickMood(label) {
  try {
    await api.post('/api/checkins/quick', { label });
    markQuickMood(label);
  } catch (e) {
    showToast(e.message || 'Non sono riuscito a salvare.');
  }
}

// Contatore stelle in alto a destra (stile Duolingo): un tocco apre i dettagli della settimana.
function toggleStarsPopover(e) {
  if (e) e.stopPropagation();
  document.getElementById('stars-popover').classList.toggle('open');
}
document.addEventListener('click', () => {
  const p = document.getElementById('stars-popover');
  if (p) p.classList.remove('open');
});

// Stelle giornaliere: totale + ultimi 7 giorni (calcolate dal server).
async function loadStars() {
  try {
    const s = await api.get('/api/agenda/stars');
    document.getElementById('dash-stars-total').textContent = s.total;
    document.getElementById('dash-superstars-total').textContent = s.superStars;
    document.getElementById('dash-superstar-hint').textContent = s.superThisWeek
      ? 'Settimana completa: hai ottenuto la super stella! 🌟'
      : `Completa tutte le attività da lunedì a domenica per ottenere la super stella 🌟 — questa settimana: ${s.weekStars}/7.`;
    const week = document.getElementById('dash-stars-week');
    week.innerHTML = s.week.map(d => {
      const label = new Date(d.date + 'T12:00:00').toLocaleDateString('it-IT', { weekday: 'short' });
      return `<div style="text-align:center;font-size:11px;color:var(--muted-fg)"><div style="font-size:22px;${d.star ? '' : 'filter:grayscale(1);opacity:.3'}">⭐</div>${label}</div>`;
    }).join('');
    return s;
  } catch (e) { /* le stelle sono un extra: se falliscono non blocchiamo la pagina */ }
}

// Aggiorniamo subito la UI (senza aspettare la rete) ad ogni movimento dello
// slider, e mandiamo la richiesta al server solo dopo che l'utente ha smesso
// di trascinare per 350ms (debounce): così muovere lo slider resta fluido
// anche se la connessione è lenta.
const sendStateToServer = debounce(async function(vals) {
  try { await api.put('/api/agenda/state/today', { date: state.agendaDate, ...vals }); } catch (e) {}
}, 350);
// Batteria accanto a Focus / Energia / Stress: si riempie col valore.
// Per lo stress il colore è invertito (più è alto, più è rosso).
function setBattery(domId, pct) {
  const fill = document.getElementById('dash-' + domId + '-battfill');
  if (!fill) return;
  fill.style.width = pct + '%';
  const good = domId === 'stress' ? 100 - pct : pct;
  fill.style.background = good >= 66 ? 'hsl(142,60%,45%)' : (good >= 33 ? 'hsl(40,90%,50%)' : 'hsl(2,75%,55%)');
}
function onStateSlide() {
  const vals = {
    energy: Number(document.getElementById('dash-energia-range').value),
    focus: Number(document.getElementById('dash-focus-range').value),
    stress: Number(document.getElementById('dash-stress-range').value),
    sleep: Number(document.getElementById('dash-sonno-range').value),
  };
  ['energia','focus','stress','sonno'].forEach((domId, i) => {
    const key = ['energy','focus','stress','sleep'][i];
    document.getElementById('dash-'+domId+'-val').textContent = vals[key] + '%';
    document.getElementById('dash-'+domId+'-fill').style.width = vals[key] + '%';
    setBattery(domId, vals[key]);
  });
  state.todayState = vals;
  renderSuggested();
  sendStateToServer(vals);
}

function getCapacityTier(energia, focus) {
  const capacity = (energia + focus) / 2;
  return capacity < 40 ? 'bassa' : (capacity < 70 ? 'media' : 'alta');
}

function estimateEffort(item) {
  const n = (item.steps || []).length;
  if (n >= 3) return 'Alto';
  if (n >= 1) return 'Medio';
  return 'Basso';
}
const EFFORT_RANK = { Basso:1, Medio:2, Alto:3 };

function renderSuggested() {
  const energia = Number(document.getElementById('dash-energia-range').value);
  const focus = Number(document.getElementById('dash-focus-range').value);
  const tier = getCapacityTier(energia, focus);
  document.getElementById('dash-suggested-hint').textContent = CAPACITY_HINTS[tier];

  const todo = state.agendaItems.filter(i => i.status !== 'done').map(i => ({ ...i, effort: estimateEffort(i) }));
  let sorted = [...todo];
  if (tier === 'bassa') sorted.sort((a,b) => EFFORT_RANK[a.effort]-EFFORT_RANK[b.effort]);
  else if (tier === 'alta') sorted.sort((a,b) => EFFORT_RANK[b.effort]-EFFORT_RANK[a.effort]);
  sorted = sorted.slice(0, 6);

  const list = document.getElementById('dash-suggested-list'); list.innerHTML = '';
  if (!sorted.length) { list.innerHTML = '<p class="empty-hint">Nessuna attività ancora in agenda per oggi. Aggiungine una dalla scheda Agenda.</p>'; return; }
  sorted.forEach(item => {
    const fits = tier === 'bassa' ? item.effort === 'Basso' : tier === 'media' ? item.effort !== 'Alto' : true;
    const div = document.createElement('div');
    div.style.cssText = 'border:1px solid var(--border);border-radius:8px;padding:14px' + (fits ? '' : ';opacity:0.55');
    div.innerHTML = `<p style="font-size:13px;font-weight:500">${escapeHtml(item.title)}</p><p style="font-size:11px;color:var(--muted-fg);margin-top:8px">${escapeHtml(catLabel(item.category))} · Sforzo ${item.effort}</p>`;
    list.appendChild(div);
  });
}

function renderGoalCards() {
  const teen = state.user.age_group === 'teen';
  const container = document.getElementById('dash-goal-cards');
  const color = teen ? 'var(--primary)' : 'hsl(39,81%,45%)';
  const s = state.summary;
  const streak = s.streak;
  const milestone = Math.ceil((streak+1)/5)*5;
  const streakPct = milestone ? Math.round(streak/milestone*100) : 0;
  const rings = s.goalRings;
  container.innerHTML = `
    <div class="goal-ring-card">
      <div class="goal-ring-svg-wrap">${ringSvg(streakPct,color)}<div class="ring-value">${streak}gg</div></div>
      <div class="goal-ring-text"><div class="goal-ring-label">Streak</div><div class="goal-ring-title">${streak} giorni</div><div class="goal-ring-hint">${streak ? `Mancano ${milestone-streak} giorni al traguardo di ${milestone}` : 'Completa un\'attività oggi per iniziare una streak'}</div></div>
    </div>
    <div class="goal-ring-card">
      <div class="goal-ring-svg-wrap">${ringSvg(rings.routine.pct,color)}<div class="ring-value">${rings.routine.done}/${rings.routine.total}</div></div>
      <div class="goal-ring-text"><div class="goal-ring-label">${teen?'Studio oggi':'Task lavoro'}</div><div class="goal-ring-title">${rings.routine.pct}%</div><div class="goal-ring-hint">${rings.routine.total ? (rings.routine.done ? 'In buona strada' : 'Ancora da iniziare') : 'Nessuna voce pianificata oggi'}</div></div>
    </div>
    <div class="goal-ring-card">
      <div class="goal-ring-svg-wrap">${ringSvg(rings.other.pct,color)}<div class="ring-value">${rings.other.done}/${rings.other.total}</div></div>
      <div class="goal-ring-text"><div class="goal-ring-label">${teen?'Attività':'Tempo libero e salute'}</div><div class="goal-ring-title">${rings.other.pct}%</div><div class="goal-ring-hint">Completate oggi</div></div>
    </div>
    <div class="goal-ring-card">
      <div class="goal-ring-svg-wrap">${ringSvg(100,color)}<div class="ring-value"><i class="ti ti-sparkles" style="font-size:20px;color:${color}"></i></div></div>
      <div class="goal-ring-text"><div class="goal-ring-label">Coach IA</div><div class="goal-ring-title">Sempre disponibile</div><div class="goal-ring-hint">Un aiuto pratico quando serve</div></div>
    </div>`;
}

function renderAgendaPreview() {
  const list = document.getElementById('dash-agenda-preview'); list.innerHTML = '';
  const items = state.agendaItems.slice(0, 3);
  if (!items.length) { list.innerHTML = '<p class="empty-hint">Ancora nessuna voce in agenda per oggi.</p>'; return; }
  items.forEach(item => list.appendChild(agendaRowEl(item, true)));
}

// Riassunto in cima alla Home: quante attività di oggi sono già fatte e qual è la prossima.
function renderTodayProgress() {
  const textEl = document.getElementById('today-summary-text');
  const fill = document.getElementById('today-progress-fill');
  if (!textEl || !fill) return;
  const items = state.agendaItems || [];
  const total = items.length;
  const done = items.filter(i => i.status === 'done').length;
  fill.style.width = (total ? Math.round(done / total * 100) : 0) + '%';
  if (!total) { textEl.textContent = 'Nessuna attività per oggi: aggiungine una qui sotto.'; return; }
  const next = items.filter(i => i.status !== 'done').sort((a, b) => String(a.time).localeCompare(String(b.time)))[0];
  textEl.textContent = done === total
    ? `Hai completato tutte le ${total} attività di oggi. Ottimo lavoro! 🎉`
    : `${done} su ${total} completate · prossima: ${next.time} ${next.title}`;
}

function renderAgendaList() {
  renderTodayProgress();
  const list = document.getElementById('dash-agenda-list'); list.innerHTML = '';
  if (!state.agendaItems.length) { list.innerHTML = '<p class="empty-hint">Nessuna attività per oggi. Puoi aggiungerne dalla pagina Attività.</p>'; return; }
  state.agendaItems.slice().sort((a, b) => String(a.time).localeCompare(String(b.time)))
    .forEach(item => list.appendChild(agendaRowEl(item, false)));
}

// "opts" permette di riusare questa stessa riga (con l'espansione in piccoli
// passi) anche fuori dalla dashboard di oggi — es. nella pagina Calendario,
// che lavora su una data qualsiasi: basta passare le proprie funzioni di
// ricaricamento/ridisegno invece di quelle di default (pensate per "oggi").
function agendaRowEl(item, compact, opts) {
  const onChange = (opts && opts.onChange) || (() => reloadCurrentAgendaView());
  const onToggleExpand = (opts && opts.onToggleExpand) || renderAgendaList;
  const onStepChange = (opts && opts.onStepChange) || ((itemId) => reloadCurrentAgendaView(true, itemId));

  const wrap = document.createElement('div'); wrap.className = 'agenda-item';
  const done = item.status === 'done';
  const active = item.status === 'active';
  const row = document.createElement('div');
  row.className = 'agenda-row' + (done ? ' agenda-done' : '') + (item._expanded && !compact ? ' expanded' : '') + (CAT_CLASS[item.category] ? ' row-' + CAT_CLASS[item.category] : '');
  const icon = done ? 'ti-circle-check' : (active ? 'ti-player-play-filled' : 'ti-circle');
  const iconColor = done ? 'var(--primary)' : (active ? 'hsl(39,81%,45%)' : 'hsl(214,19%,72%)');
  const doneSteps = (item.steps||[]).filter(s=>s.done).length;
  const stepsBadge = (!compact && item.steps && item.steps.length) ? `<span class="agenda-steps-badge">${doneSteps}/${item.steps.length} passi</span>` : '';
  const runningTimer = (!compact && !done) ? itemTimers[item.id] : null;
  const miniTimer = runningTimer
    ? `<span class="mini-timer-badge" title="Timer in corso"><i class="ti ti-clock"></i> <b class="mini-timer-display" data-item="${item.id}">${fmtTimer(runningTimer.remaining)}</b></span>`
    : '';
  const expandBtnHtml = compact ? '' : `<button class="agenda-expand-btn" title="Dividi in piccoli passi"><i class="ti ${item._expanded?'ti-chevron-up':'ti-chevron-down'}"></i></button>`;
  row.innerHTML = `
    <span class="agenda-time">${escapeHtml(item.time)}</span>
    <i class="ti ${icon} agenda-icon" style="color:${iconColor}"></i>
    <div class="agenda-info">
      <p style="${done?'text-decoration:line-through;color:var(--muted-fg)':''}">${escapeHtml(item.title)}</p>
      <span>${STATUS_LABEL[item.status]}</span>
    </div>
    ${stepsBadge}
    ${miniTimer}
    <span class="agenda-cat ${CAT_CLASS[item.category]||''}">${escapeHtml(catLabel(item.category))}</span>
    ${expandBtnHtml}`;
  row.addEventListener('click', async (e) => {
    if (e.target.closest('.agenda-expand-btn')) return;
    await api.patch('/api/agenda/' + item.id, { status: done ? 'todo' : 'done' });
    await onChange();
    const stars = await loadStars();
    if (!done) {
      const allDone = state.agendaItems && state.agendaItems.length && state.agendaItems.every(i => i.status === 'done');
      if (allDone && stars && stars.todayStar && stars.superThisWeek) showEncouragement(SUPER_STAR_MESSAGES);
      else showEncouragement(allDone ? ALL_DONE_MESSAGES : TASK_DONE_MESSAGES);
    }
  });
  if (!compact) {
    const expandBtn = row.querySelector('.agenda-expand-btn');
    expandBtn.onclick = (e) => { e.stopPropagation(); item._expanded = !item._expanded; onToggleExpand(); };
  }
  wrap.appendChild(row);

  if (!compact && item._expanded) {
    const panel = document.createElement('div'); panel.className = 'agenda-steps-panel';
    (item.steps||[]).forEach(step => {
      const stepRow = document.createElement('div'); stepRow.className = 'step-row';
      stepRow.innerHTML = `<i class="ti ${step.done?'ti-square-rounded-check step-done':'ti-square-rounded'}"></i><p class="${step.done?'done':''}">${escapeHtml(step.text)}</p><button class="step-timer-btn" title="Avvia timer per questo passo"><i class="ti ti-clock-play"></i></button><i class="ti ti-x step-remove" title="Rimuovi passo"></i>`;
      stepRow.querySelector('i').onclick = async () => { await api.patch(`/api/agenda/${item.id}/steps/${step.id}`, { done: !step.done }); await onStepChange(item.id); };
      stepRow.querySelector('.step-timer-btn').onclick = (e) => { e.stopPropagation(); startItemTimer(item, parseStepMinutes(step.text), onToggleExpand); };
      stepRow.querySelector('.step-remove').onclick = async () => { await api.del(`/api/agenda/${item.id}/steps/${step.id}`); await onStepChange(item.id); };
      panel.appendChild(stepRow);
    });
    const addRow = document.createElement('div'); addRow.className = 'step-add-row';
    addRow.innerHTML = `<input type="text" placeholder="Aggiungi un piccolo passo..."><button class="btn" style="padding:6px 10px;font-size:12px"><i class="ti ti-plus"></i></button>`;
    const stepInput = addRow.querySelector('input');
    const commitStep = async () => {
      const v = stepInput.value.trim(); if (!v) return;
      await api.post(`/api/agenda/${item.id}/steps`, { text: v });
      await onStepChange(item.id);
    };
    addRow.querySelector('button').onclick = commitStep;
    stepInput.onkeydown = (e) => { if (e.key === 'Enter') commitStep(); };
    panel.appendChild(addRow);
    if (!done) {
      const timerRow = document.createElement('div'); timerRow.className = 'step-timer-row';
      timerRow.innerHTML = `<span class="step-timer-label"><i class="ti ti-clock-play"></i> Timer</span>${miniTimerHtml(item)}`;
      const miniEl = timerRow.querySelector('.mini-timer');
      miniEl.querySelectorAll('.mini-timer-btn').forEach(btn => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const act = btn.dataset.act;
          if (act === 'start') startItemTimer(item, parseInt(miniEl.querySelector('.mini-timer-sel').value, 10), onToggleExpand);
          else if (act === 'toggle') toggleItemTimer(item, onToggleExpand);
          else resetItemTimer(item, onToggleExpand);
        };
      });
      panel.appendChild(timerRow);
    }
    wrap.appendChild(panel);
  }
  return wrap;
}

// Dopo ogni modifica ricarichiamo i dati dal server (fonte di verità) invece
// di fidarci solo dello stato locale, e ridisegniamo la vista corrente.
async function reloadCurrentAgendaView(keepExpandedId, expandedItemId) {
  const expandedIds = new Set(state.agendaItems.filter(i => i._expanded).map(i => i.id));
  if (keepExpandedId && expandedItemId) expandedIds.add(expandedItemId);
  await loadAgendaAndState();
  state.agendaItems.forEach(i => { if (expandedIds.has(i.id)) i._expanded = true; });
  renderGoalCards();
  renderAgendaList();
  renderAgendaPreview();
  renderSuggested();
  renderTodaySummary();
  // Se siamo sulla pagina Attività, aggiorniamola anche lei.
  if (document.getElementById('page-attivita').classList.contains('active')) renderAttivitaGroups();
}

// Pulsante "Aggiungi un'attività" nella Home: apre/chiude il modulo.
function toggleTodayAddForm() {
  const form = document.getElementById('today-add-form');
  const open = form.style.display === 'none';
  form.style.display = open ? 'flex' : 'none';
  if (open) document.getElementById('dash-new-title').focus();
}

async function addAgendaItem() {
  const time = document.getElementById('dash-new-time').value || '12:00';
  const titleEl = document.getElementById('dash-new-title');
  const title = titleEl.value.trim();
  const category = document.getElementById('dash-new-cat').value;
  if (!title) { titleEl.focus(); return; }
  await api.post('/api/agenda', { date: state.agendaDate, time, title, category });
  titleEl.value = '';
  titleEl.focus();
  await reloadCurrentAgendaView();
}

// Riepilogo di oggi: cosa è già stato completato, per nome (non solo in
// percentuale) — pensato per dare soddisfazione immediata guardando la
// dashboard, non solo per alimentare i grafici della pagina Statistiche.
function renderTodaySummary() {
  const teen = state.user.age_group === 'teen';
  const routineCat = ROUTINE_CATEGORY[state.user.age_group];
  const routineItems = state.agendaItems.filter(i => i.category === routineCat);
  const activityItems = state.agendaItems.filter(i => i.category !== routineCat);
  const doneRoutine = routineItems.filter(i => i.status === 'done');
  const doneActivity = activityItems.filter(i => i.status === 'done');

  const block = (title, doneList, total) => `
    <div>
      <div class="progress-label"><span>${escapeHtml(title)}</span><span>${doneList.length}/${total} completate</span></div>
      ${doneList.length
        ? `<ul style="list-style:none;margin-top:6px">${doneList.map(i => `<li style="font-size:12px;color:var(--muted-fg);padding:3px 0"><i class="ti ti-circle-check" style="color:${teen ? 'var(--primary)' : 'hsl(39,81%,45%)'};margin-right:6px"></i>${escapeHtml(i.title)}</li>`).join('')}</ul>`
        : '<p class="empty-hint">Ancora nessuna oggi.</p>'}
    </div>`;

  document.getElementById('dash-today-summary').innerHTML =
    block(teen ? 'Studio' : 'Lavoro', doneRoutine, routineItems.length) +
    block(teen ? 'Attività' : 'Tempo libero e salute', doneActivity, activityItems.length);
}

/* ========================= STATISTICHE (giorno / settimana / mese) ========================= */
// Helper generico per disegnare le barre verticali (riusato per settimana e
// mese: cambiano solo i dati e le etichette, non lo stile).
function renderBarChart(containerId, items, color) {
  const chart = document.getElementById(containerId); chart.innerHTML = '';
  items.forEach((it, i) => {
    const hasValue = it.pct !== null && it.pct !== undefined;
    const pct = hasValue ? it.pct : 0;
    const label = hasValue ? it.pct + '%' : '—';
    const col = document.createElement('div');
    col.className = 'week-bar-col' + (i === items.length - 1 ? ' today' : '');
    col.innerHTML = `<span class="week-bar-pct">${label}</span><div class="week-bar-track"><div class="week-bar-fill" style="height:${pct}%;background:${color}"></div></div><span class="week-bar-label">${escapeHtml(it.label)}</span>`;
    chart.appendChild(col);
  });
}

function renderBreakdownList(containerId, breakdown, color) {
  const el = document.getElementById(containerId); el.innerHTML = '';
  if (!breakdown.length) { el.innerHTML = '<p class="empty-hint">Nessun dato disponibile.</p>'; return; }
  breakdown.forEach(c => {
    const row = document.createElement('div'); row.className = 'cat-breakdown-row';
    row.innerHTML = `<div class="progress-label"><span>${escapeHtml(catLabel(c.category))}</span><span>${c.done}/${c.total} · ${c.pct}%</span></div><div class="progress-bar"><div class="progress-fill" style="width:${c.pct}%;background:${color}"></div></div>`;
    el.appendChild(row);
  });
}

async function loadStatistichePage() {
  const teen = state.user.age_group === 'teen';
  const color = teen ? 'var(--primary)' : 'hsl(39,81%,45%)';
  const data = await api.get('/api/stats/detailed');
  const weekLabels = ['6gg fa','5gg fa','4gg fa','3gg fa','2gg fa','Ieri','Oggi'];

  document.getElementById('stats-day-pct').textContent = data.day.pct === null ? '—' : data.day.pct + '%';
  renderBreakdownList('stats-day-breakdown', data.day.categoryBreakdown, color);

  document.getElementById('stats-week-avg').textContent = data.week.avgPct === null ? '—' : data.week.avgPct + '%';
  renderBarChart('stats-week-chart', data.week.days.map((d, i) => ({ pct: d.pct, label: weekLabels[i] })), color);
  renderBreakdownList('stats-week-breakdown', data.week.categoryBreakdown, color);

  document.getElementById('stats-month-avg').textContent = data.month.avgPct === null ? '—' : data.month.avgPct + '%';
  renderBarChart('stats-month-chart', data.month.buckets, color);
  renderBreakdownList('stats-month-breakdown', data.month.categoryBreakdown, color);
}

/* ========================= CALENDARIO (impegni su qualsiasi data) ========================= */
function fmtDateHuman(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  const isToday = dateStr === todayIso();
  const weekday = d.toLocaleDateString('it-IT', { weekday: 'long' });
  const rest = d.toLocaleDateString('it-IT', { day: 'numeric', month: 'long' });
  return isToday ? `Oggi, ${rest}` : `${weekday.charAt(0).toUpperCase()+weekday.slice(1)}, ${rest}`;
}
function mondayOf(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  const offset = (d.getDay() + 6) % 7; // lunedì = 0
  d.setDate(d.getDate() - offset);
  return d;
}
function addDays(date, n) {
  const d = new Date(date); d.setDate(d.getDate() + n); return d;
}
function toDateStr(d) { return d.toISOString().slice(0, 10); }

async function loadCalendarioPage() {
  if (!state.calendarioDate) state.calendarioDate = todayIso();
  const d = new Date(state.calendarioDate + 'T00:00:00');
  state.calendarioMonthYear = d.getFullYear();
  state.calendarioMonthMonth = d.getMonth() + 1;
  // Il calendario mostra solo la vista Mese.
  await loadCalendarioMese();
}

function switchCalendarioTab(tab, btn) {
  switchSubtab('calendario', tab, btn);
  if (tab === 'settimana') loadCalendarioSettimana();
  else if (tab === 'mese') loadCalendarioMese();
}

function calendarioCollegaInfo() {
  const el = document.getElementById('calendario-collega-msg');
  el.style.display = 'block';
  setTimeout(() => el.style.display = 'none', 4000);
}

// ----- Vista Giorno -----
async function loadCalendarioGiorno() {
  document.getElementById('calendario-day-label').textContent = fmtDateHuman(state.calendarioDate);
  document.getElementById('calendario-day-form-desc').textContent = 'Per ' + fmtDateHuman(state.calendarioDate).toLowerCase();
  const catSelect = document.getElementById('calendario-new-cat');
  catSelect.innerHTML = state.categories.map(c => `<option value="${c}">${catLabel(c)}</option>`).join('');
  const res = await api.get('/api/agenda?date=' + state.calendarioDate);
  state.calendarioItems = res.items;
  renderCalendarioGiornoList();
}

function renderCalendarioGiornoList() {
  const list = document.getElementById('calendario-day-list'); list.innerHTML = '';
  if (!state.calendarioItems.length) { list.innerHTML = '<p class="empty-hint">Nessun impegno per questo giorno. Aggiungine uno qui sotto.</p>'; return; }
  const opts = {
    onChange: () => reloadCalendarioGiorno(),
    onToggleExpand: () => renderCalendarioGiornoList(),
    onStepChange: (itemId) => reloadCalendarioGiorno(true, itemId),
  };
  state.calendarioItems.forEach(item => list.appendChild(agendaRowEl(item, false, opts)));
}

async function reloadCalendarioGiorno(keepExpandedId, expandedItemId) {
  const expandedIds = new Set((state.calendarioItems || []).filter(i => i._expanded).map(i => i.id));
  if (keepExpandedId && expandedItemId) expandedIds.add(expandedItemId);
  const res = await api.get('/api/agenda?date=' + state.calendarioDate);
  state.calendarioItems = res.items;
  state.calendarioItems.forEach(i => { if (expandedIds.has(i.id)) i._expanded = true; });
  renderCalendarioGiornoList();
}

// Modulo "Nuovo impegno" condiviso tra la scheda Giorno e la scheda Mese
// (ognuna ha i propri campi nel DOM, identificati da un prefisso diverso, ma
// creano entrambe una voce per lo stesso giorno selezionato).
async function submitCalendarioNewEvent(prefix, afterFn) {
  const time = document.getElementById(prefix + '-time').value || '12:00';
  const titleEl = document.getElementById(prefix + '-title');
  const title = titleEl.value.trim();
  const category = document.getElementById(prefix + '-cat').value;
  const errEl = document.getElementById(prefix + '-error');
  if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
  if (!title) { titleEl.focus(); return; }
  if (!category) {
    if (errEl) { errEl.textContent = 'Scegli una categoria prima di aggiungere.'; errEl.style.display = 'block'; }
    return;
  }
  try {
    await api.post('/api/agenda', { date: state.calendarioDate, time, title, category });
    titleEl.value = '';
    titleEl.focus();
    await afterFn();
  } catch (e) {
    console.error('Errore aggiunta impegno calendario:', e);
    if (errEl) { errEl.textContent = e.message || 'Non sono riuscito a salvare l\'impegno. Riprova.'; errEl.style.display = 'block'; }
    else alert(e.message || 'Non sono riuscito a salvare l\'impegno. Riprova.');
  }
}
function addCalendarioEvent() {
  return submitCalendarioNewEvent('calendario-new', reloadCalendarioGiorno);
}
function addCalendarioEventFromMonth() {
  return submitCalendarioNewEvent('calendario-month-new', async () => {
    await loadCalendarioMese();
    document.getElementById('calendario-month-form-card').style.display = 'none';
  });
}
// Il "+" accanto al titolo del Calendario apre/chiude il modulo "Nuovo impegno".
function toggleCalendarioAddForm() {
  const card = document.getElementById('calendario-month-form-card');
  const open = card.style.display === 'none';
  card.style.display = open ? 'block' : 'none';
  if (open) {
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    document.getElementById('calendario-month-new-title').focus();
  }
}

function goToCalendarioDay(dateStr) {
  state.calendarioDate = dateStr;
  switchCalendarioTab('giorno', document.querySelector('#calendario-subtab-bar .subtab-btn:nth-child(1)'));
  loadCalendarioGiorno();
}

// ----- Vista Settimana -----
function shiftCalendarioWeek(delta) {
  const monday = mondayOf(state.calendarioDate);
  state.calendarioDate = toDateStr(addDays(monday, delta * 7));
  loadCalendarioSettimana();
}

async function loadCalendarioSettimana() {
  const monday = mondayOf(state.calendarioDate);
  const days = [];
  for (let i = 0; i < 7; i++) days.push(toDateStr(addDays(monday, i)));

  // I conteggi per giorno arrivano dall'endpoint mensile: se la settimana
  // attraversa due mesi, ne servono due. Se la chiamata fallisse, mostriamo
  // comunque i 7 giorni (solo senza il numero di eventi) invece di niente.
  const monthsNeeded = new Set(days.map(d => d.slice(0, 7)));
  const counts = {};
  try {
    for (const ym of monthsNeeded) {
      const [y, m] = ym.split('-').map(Number);
      const res = await api.get(`/api/agenda/month?year=${y}&month=${m}`);
      res.days.forEach(row => { counts[row.item_date] = row; });
    }
  } catch (e) {
    console.error('Impossibile caricare il riepilogo della settimana:', e);
  }

  const list = document.getElementById('calendario-week-list'); list.innerHTML = '';
  days.forEach(dateStr => {
    const info = counts[dateStr];
    const count = info ? info.count : 0;
    const row = document.createElement('div'); row.className = 'activity-row';
    row.style.cursor = 'pointer';
    const isToday = dateStr === todayIso();
    row.innerHTML = `<i class="ti ti-calendar-event" style="color:${isToday ? 'var(--primary)' : 'var(--muted-fg)'}"></i>
      <div class="activity-info"><p>${fmtDateHuman(dateStr)}</p></div>
      <span class="status-badge">${count} ${count === 1 ? 'evento' : 'eventi'}</span>`;
    row.onclick = () => goToCalendarioDay(dateStr);
    list.appendChild(row);
  });
}

// ----- Vista Mese -----
function shiftCalendarioMonth(delta) {
  let m = state.calendarioMonthMonth + delta;
  let y = state.calendarioMonthYear;
  if (m < 1) { m = 12; y -= 1; }
  if (m > 12) { m = 1; y += 1; }
  state.calendarioMonthMonth = m;
  state.calendarioMonthYear = y;
  loadCalendarioMese();
}

// Scegliere un giorno dalla griglia mensile lo evidenzia e aggiorna il
// modulo "Nuovo impegno" qui sotto, restando sulla scheda Mese (per passare
// alla vista dettagliata di quel giorno c'è comunque la scheda Giorno).
function selectCalendarioMonthDay(dateStr) {
  state.calendarioDate = dateStr;
  loadCalendarioMese();
}

async function loadCalendarioMese() {
  const y = state.calendarioMonthYear, m = state.calendarioMonthMonth;
  const monthNames = ['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'];
  document.getElementById('calendario-month-label').textContent = `${monthNames[m-1]} ${y}`;

  const firstOfMonth = new Date(y, m-1, 1);
  const daysInMonth = new Date(y, m, 0).getDate();
  const leadingBlanks = (firstOfMonth.getDay() + 6) % 7; // lunedì = 0

  // Disegniamo subito la griglia con i numeri dei giorni: i puntini che
  // indicano "quel giorno ha impegni" arrivano da una chiamata separata e,
  // se anche quella fallisse, il calendario resta comunque visibile e usabile.
  const grid = document.getElementById('calendario-month-grid'); grid.innerHTML = '';
  ['Lun','Mar','Mer','Gio','Ven','Sab','Dom'].forEach(lbl => {
    const head = document.createElement('div'); head.className = 'calendario-month-head'; head.textContent = lbl;
    grid.appendChild(head);
  });
  for (let i = 0; i < leadingBlanks; i++) grid.appendChild(document.createElement('div'));
  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = `${y}-${String(m).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
    const cell = document.createElement('div');
    cell.className = 'calendario-month-day' + (dateStr === todayIso() ? ' today' : '') + (dateStr === state.calendarioDate ? ' selected' : '');
    cell.dataset.date = dateStr;
    cell.innerHTML = `<span>${day}</span>`;
    cell.onclick = () => selectCalendarioMonthDay(dateStr);
    grid.appendChild(cell);
  }

  // Modulo "Nuovo impegno" agganciato al giorno selezionato nella griglia.
  document.getElementById('calendario-month-form-desc').textContent = 'Per ' + fmtDateHuman(state.calendarioDate).toLowerCase();
  const monthCatSelect = document.getElementById('calendario-month-new-cat');
  monthCatSelect.innerHTML = state.categories.map(c => `<option value="${c}">${catLabel(c)}</option>`).join('');

  try {
    const res = await api.get(`/api/agenda/month?year=${y}&month=${m}`);
    res.days.forEach(row => {
      if (!row.count) return;
      const cell = grid.querySelector(`[data-date="${row.item_date}"]`);
      if (cell && !cell.querySelector('.calendario-month-dot')) {
        cell.insertAdjacentHTML('beforeend', '<i class="calendario-month-dot"></i>');
      }
    });
  } catch (e) {
    console.error('Impossibile caricare il riepilogo del mese:', e);
  }

  // Stato d'animo registrato nei vari giorni: l'emoji compare nella casella del giorno.
  try {
    const mres = await api.get(`/api/checkins/month?year=${y}&month=${m}`);
    mres.days.forEach(d => {
      const cell = grid.querySelector(`[data-date="${d.date}"]`);
      if (!cell || cell.querySelector('.calendario-month-mood')) return;
      const face = (d.mood_label && QUICK_MOOD_FACES[d.mood_label]) || moodEmoji(d.mood);
      cell.insertAdjacentHTML('beforeend', `<em class="calendario-month-mood" title="Stato d'animo">${face}</em>`);
    });
  } catch (e) {
    console.error('Impossibile caricare gli stati d\'animo del mese:', e);
  }

  // Elenco vero e proprio degli impegni del giorno selezionato (non solo il
  // puntino sulla griglia), con la stessa possibilità di dividerli in passi.
  await loadCalendarioMonthDayList();
}

async function loadCalendarioMonthDayList() {
  document.getElementById('calendario-month-day-label').textContent = fmtDateHuman(state.calendarioDate).toLowerCase();
  const res = await api.get('/api/agenda?date=' + state.calendarioDate);
  state.calendarioMonthDayItems = res.items;
  renderCalendarioMonthDayList();
}

function renderCalendarioMonthDayList() {
  const list = document.getElementById('calendario-month-day-list'); list.innerHTML = '';
  if (!state.calendarioMonthDayItems.length) { list.innerHTML = '<p class="empty-hint">Nessun impegno per questo giorno.</p>'; return; }
  const opts = {
    onChange: () => reloadCalendarioMonthDayList(),
    onToggleExpand: () => renderCalendarioMonthDayList(),
    onStepChange: (itemId) => reloadCalendarioMonthDayList(true, itemId),
  };
  state.calendarioMonthDayItems.forEach(item => list.appendChild(agendaRowEl(item, false, opts)));
}

// Versione "leggera": aggiorna solo l'elenco (fatto/da fare, passi), senza
// dover ridisegnare tutta la griglia del mese ogni volta.
async function reloadCalendarioMonthDayList(keepExpandedId, expandedItemId) {
  const expandedIds = new Set((state.calendarioMonthDayItems || []).filter(i => i._expanded).map(i => i.id));
  if (keepExpandedId && expandedItemId) expandedIds.add(expandedItemId);
  const res = await api.get('/api/agenda?date=' + state.calendarioDate);
  state.calendarioMonthDayItems = res.items;
  state.calendarioMonthDayItems.forEach(i => { if (expandedIds.has(i.id)) i._expanded = true; });
  renderCalendarioMonthDayList();
}

async function loadAttivitaPage() {
  await loadAgendaAndState();
  renderAttivitaGroups();
}
function renderAttivitaGroups() {
  const routineCat = ROUTINE_CATEGORY[state.user.age_group];
  const otherCats = state.categories.filter(c => state.user.age_group !== 'teen' || c !== routineCat);
  const container = document.getElementById('attivita-groups'); container.innerHTML = '';
  const doneClass = state.user.age_group === 'teen' ? 'done-icon' : 'done-icon-adult';
  otherCats.forEach(cat => {
    const items = state.agendaItems.filter(i => i.category === cat);
    const card = document.createElement('div'); card.className = 'card';
    const listId = 'attivita-list-' + cat.replace(/\s/g,'-');
    card.innerHTML = `<div class="card-title">${escapeHtml(catLabel(cat))}</div><div class="card-desc"></div><div id="${listId}"></div>`;
    container.appendChild(card);
    const listEl = card.querySelector('#'+listId);
    if (!items.length) { listEl.innerHTML = '<p class="empty-hint">Niente qui per oggi.</p>'; return; }
    items.forEach(item => {
      const done = item.status === 'done';
      const row = document.createElement('div'); row.className = 'activity-row';
      row.innerHTML = `<i class="ti ${done?'ti-circle-check '+doneClass:'ti-circle todo-icon'}"></i><div class="activity-info"><p style="${done?'text-decoration:line-through;color:var(--muted-fg)':''}">${escapeHtml(item.title)}</p><span>${escapeHtml(item.time)}</span></div>`;
      row.onclick = async () => { await api.patch('/api/agenda/'+item.id, { status: done?'todo':'done' }); await reloadCurrentAgendaView(); };
      listEl.appendChild(row);
    });
  });
}

/* ========================= CHECK-IN ========================= */
const CHECKIN_FIELDS = {
  teen: [['mood','Umore'],['energy','Energia'],['focus','Focus'],['stress','Stress']],
  adult: [['mood','Umore'],['energy','Energia mentale'],['focus','Focus lavorativo'],['stress','Stress'],['sleep','Qualità del sonno'],['cognitiveLoad','Carico cognitivo']],
};
// Etichette dei campi così come tornano dal database (snake_case), usate dal
// diario condiviso tra vista paziente, terapeuta e genitore.
const DIARY_FIELD_LABELS = { mood: 'Umore', energy: 'Energia', focus: 'Focus', stress: 'Stress', sleep: 'Sonno', cognitive_load: 'Carico cognitivo' };
function moodEmoji(mood) {
  if (mood === null || mood === undefined) return '😐';
  if (mood <= 2) return '😞';
  if (mood <= 4) return '😕';
  if (mood <= 6) return '😐';
  if (mood <= 8) return '🙂';
  return '😄';
}
// Diario dello stato d'animo: un'unica funzione di rendering riusata dalla
// pagina Check-in del paziente, dalla pagina Note del terapeuta e dalla
// pagina del genitore collegato, così l'aspetto resta identico ovunque.
function renderCheckinDiary(container, checkins) {
  container.innerHTML = '';
  if (!checkins.length) { container.innerHTML = '<p class="empty-hint">Ancora nessuna voce nel diario.</p>'; return; }
  checkins.forEach(c => {
    const row = document.createElement('div'); row.className = 'diary-row';
    const quick = c.mood_label && QUICK_MOOD_LABELS[c.mood_label];
    const metrics = quick
      ? `<span>Come mi sento: <b>${QUICK_MOOD_LABELS[c.mood_label]}</b></span>`
      : Object.keys(DIARY_FIELD_LABELS)
          .filter(k => c[k] !== null && c[k] !== undefined)
          .map(k => `<span>${DIARY_FIELD_LABELS[k]} <b>${c[k]}/10</b></span>`).join('');
    const face = quick ? QUICK_MOOD_FACES[c.mood_label] : moodEmoji(c.mood);
    row.innerHTML = `
      <div class="diary-row-head"><span class="diary-date">${new Date(c.created_at).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}</span><span class="diary-mood-emoji">${face}</span></div>
      <div class="diary-metrics">${metrics}</div>
      ${c.note ? `<p class="diary-note">${escapeHtml(c.note)}</p>` : ''}`;
    container.appendChild(row);
  });
}
async function loadCheckinDiary() {
  const container = document.getElementById('checkin-diary-list');
  try {
    const { checkins } = await api.get('/api/checkins?limit=30');
    renderCheckinDiary(container, checkins);
  } catch (e) {
    console.error('Errore caricamento diario:', e);
    container.innerHTML = `<p class="empty-hint">Non sono riuscito a caricare il diario: ${escapeHtml(e.message || 'errore sconosciuto')}.</p>`;
  }
}
function loadCheckinPage() {
  const teen = state.user.age_group === 'teen';
  document.getElementById('checkin-badge').textContent = teen ? 'Diario · Adolescente' : 'Diario · Adulto';
  const fields = CHECKIN_FIELDS[teen ? 'teen' : 'adult'];
  const div = document.getElementById('checkin-fields'); div.innerHTML = '';
  fields.forEach(([key, label]) => {
    const id = 'ci-' + key;
    const d = document.createElement('div');
    d.innerHTML = `<label>${label}</label><div class="range-row"><input type="range" min="1" max="10" value="5" step="1" id="${id}-range" oninput="document.getElementById('${id}-val').textContent=this.value"><span class="range-val" id="${id}-val">5</span></div>`;
    div.appendChild(d);
  });
  document.getElementById('checkin-note').value = '';
  loadQuickMood();
  dqLoad();
  loadCheckinDiary();
}
async function saveCheckin() {
  const teen = state.user.age_group === 'teen';
  const fields = CHECKIN_FIELDS[teen ? 'teen' : 'adult'];
  const payload = { note: document.getElementById('checkin-note').value.trim() };
  fields.forEach(([key]) => { payload[key] = Number(document.getElementById('ci-'+key+'-range').value); });
  await api.post('/api/checkins', payload);
  const el = document.getElementById('checkin-saved');
  el.style.display = 'block'; setTimeout(() => el.style.display = 'none', 2500);
  await loadCheckinDiary();
  showEncouragement(CHECKIN_DONE_MESSAGES);
}

/* ========================= RINFORZI POSITIVI ========================= */
// Piccoli messaggi di incoraggiamento dentro l'app (non notifiche del
// telefono): compaiono per qualche secondo dopo un'azione positiva, e un
// banner gentile accoglie chi manca da qualche giorno.
const TASK_DONE_MESSAGES = [
  'Ottimo, una cosa in meno! 🎉',
  'Bravo/a, ce l\'hai fatta! 💪',
  'Un passo alla volta: stai andando bene. ✨',
  'Fatto! Goditi un attimo di soddisfazione. 🌟',
];
const ALL_DONE_MESSAGES = [
  'Hai completato tutto per oggi: ti sei guadagnato/a una stella! ⭐',
  'Giornata completata, ottimo lavoro: ecco la tua stella! ⭐',
];
const SUPER_STAR_MESSAGES = [
  'Settimana perfetta, da lunedì a domenica! Hai conquistato la SUPER STELLA! 🌟🎉',
];
const CHECKIN_DONE_MESSAGES = [
  'Grazie per esserti fermato/a a osservare come stai. 💚',
  'Check-in salvato: prenderti cura di te conta davvero. 🌱',
  'Bravo/a, ascoltarsi è già un bel passo. ✨',
];
function showEncouragement(messages) {
  if (state.user && state.user.role !== 'patient') return;
  showToast(messages[Math.floor(Math.random() * messages.length)]);
}
function showToast(text) {
  let toast = document.getElementById('encourage-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'encourage-toast';
    toast.className = 'encourage-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = text;
  toast.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toast.classList.remove('show'), 5000);
}

// Il tutor non deve ricaricare la pagina per vedere una nuova richiesta di
// collegamento: ogni 20 secondi controlliamo e, se ce n'è una in più,
// mostriamo un avviso e aggiorniamo l'elenco "Richieste in attesa".
let knownRequestCount = null;
let requestsPollTimer = null;
async function pollTherapistRequests() {
  try {
    const { requests } = await api.get('/api/therapists/requests');
    if (knownRequestCount === null) {
      if (requests.length) showToast(`Hai ${requests.length} richiest${requests.length === 1 ? 'a' : 'e'} di collegamento in attesa. 🔔`);
    } else if (requests.length > knownRequestCount) {
      showToast('Nuova richiesta di collegamento da un utente! 🔔');
      notifyUser('Nuova richiesta', 'Un utente vuole collegarsi a te.');
    }
    if (knownRequestCount !== requests.length) await loadTherapistRequests();
    knownRequestCount = requests.length;
  } catch (e) { /* silenzioso: riproviamo al prossimo giro */ }
  // nuove richieste di revisione da parte degli utenti collegati
  try {
    const { patients } = await api.get('/api/therapists/patients');
    const ids = (patients || []).filter(p => p.review_requested).map(p => p.id);
    if (knownReviewIds !== null) {
      const fresh = (patients || []).filter(p => p.review_requested && !knownReviewIds.includes(p.id));
      fresh.forEach(p => {
        showToast(`${p.nickname || p.name} ha richiesto una revisione 📅`);
        notifyUser('Richiesta di revisione', `${p.nickname || p.name} ha richiesto una revisione.`);
      });
    }
    knownReviewIds = ids;
  } catch (e) {}
}
let knownReviewIds = null;
function startRequestsPolling() {
  knownRequestCount = null;
  knownReviewIds = null;
  clearInterval(requestsPollTimer);
  pollTherapistRequests();
  requestsPollTimer = setInterval(pollTherapistRequests, 20000);
}
// Se l'utente non apre l'app da 2 o più giorni, al ritorno vede un messaggio
// gentile (senza colpevolizzare). Ricordiamo l'ultimo accesso per utente.
function showWelcomeBackIfNeeded() {
  const banner = document.getElementById('welcome-back-banner');
  if (!banner) return;
  const key = 'lastVisit_' + state.user.id;
  const last = localStorage.getItem(key);
  const today = new Date().toISOString().slice(0, 10);
  banner.style.display = 'none';
  if (last) {
    const days = Math.round((new Date(today) - new Date(last)) / 86400000);
    if (days >= 2) banner.style.display = 'block';
  }
  localStorage.setItem(key, today);
}
function dismissWelcomeBack() {
  document.getElementById('welcome-back-banner').style.display = 'none';
}

/* ========================= COACH ========================= */
// Nota: oggi il Coach IA sceglie tra risposte scritte in anticipo (nessuna vera
// IA generativa collegata). La UI è però una chat vera e propria: quando in
// futuro verrà collegato un modello reale, basterà far rispondere diversamente
// il backend /api/coach/ask — appendCoachMessage('ai', ...) resta identico.
function coachAppendUser(text) {
  const list = document.getElementById('coach-chat-messages');
  const row = document.createElement('div');
  row.className = 'coach-msg-row user';
  row.innerHTML = `<div class="coach-bubble user">${escapeHtml(text)}</div>`;
  list.appendChild(row);
  list.scrollTop = list.scrollHeight;
  return row;
}

function coachAppendAi(text, opts) {
  opts = opts || {};
  const list = document.getElementById('coach-chat-messages');
  const row = document.createElement('div');
  row.className = 'coach-msg-row ai';
  const labelHtml = opts.label ? `<div class="coach-bubble-label">${escapeHtml(opts.label)}</div>` : '';
  row.innerHTML = `<div class="coach-avatar${opts.blocked ? ' blocked' : ''}">${opts.blocked ? '⚠️' : '🧠'}</div><div class="coach-bubble ai${opts.blocked ? ' blocked' : ''}">${labelHtml}${escapeHtml(text)}</div>`;
  list.appendChild(row);
  list.scrollTop = list.scrollHeight;
  return row;
}

function coachAppendTyping() {
  const list = document.getElementById('coach-chat-messages');
  const row = document.createElement('div');
  row.className = 'coach-msg-row ai';
  row.innerHTML = `<div class="coach-avatar">🧠</div><div class="coach-bubble ai coach-typing"><span class="loading-dot"></span><span class="loading-dot"></span><span class="loading-dot"></span></div>`;
  list.appendChild(row);
  list.scrollTop = list.scrollHeight;
  return row;
}

async function askCoach() {
  const input = document.getElementById('coach-msg');
  const msg = input.value.trim(); if (!msg) return;
  const area = document.getElementById('coach-area').value;
  const energy = document.getElementById('coach-energy').value;
  const btn = document.getElementById('coach-btn');

  coachAppendUser(msg);
  input.value = '';
  btn.disabled = true;
  const typingRow = coachAppendTyping();

  try {
    const result = await api.post('/api/coach/ask', { message: msg, area: area || undefined, energy });
    typingRow.remove();
    coachAppendAi(result.text, { label: result.label, blocked: result.blocked });
  } catch (e) {
    typingRow.remove();
    coachAppendAi(e.message, { blocked: true });
  } finally {
    btn.disabled = false;
  }
}

/* ========================= MESSAGGI (paziente) ========================= */
function renderMessageRow(container, m, myRole) {
  const mine = m.sender_role === myRole;
  const row = document.createElement('div'); row.className = 'msg-row' + (mine ? ' msg-mine' : '');
  let senderLabel;
  if (mine) senderLabel = 'Tu';
  else if (m.sender_role === 'therapist') senderLabel = state.therapistLink ? state.therapistLink.therapist_name : 'Tutor';
  else senderLabel = state.currentTherapistChatPatientName || 'Utente';
  row.innerHTML = `<div class="msg-header"><span>${escapeHtml(senderLabel)}</span><span>${new Date(m.created_at).toLocaleString('it-IT')}</span></div><div class="msg-body">${escapeHtml(m.body)}</div>`;
  container.appendChild(row);
}

async function loadMessagesPage() {
  document.getElementById('messaggi-title').textContent = state.therapistLink ? state.therapistLink.therapist_name : 'Il tuo tutor';
  const { messages } = await api.get('/api/messages');
  document.getElementById('messages-summary').textContent = `Le tue note (${messages.length})`;
  const list = document.getElementById('messages-list'); list.innerHTML = '';
  if (!messages.length) { list.innerHTML = '<p class="empty-hint">Ancora nessuna nota.</p>'; }
  messages.forEach(m => renderMessageRow(list, m, 'patient'));
  document.getElementById('new-msg').value = '';
  await loadRevisionePage();
}
async function sendMsg() {
  const ta = document.getElementById('new-msg'); const txt = ta.value.trim(); if (!txt) return;
  await api.post('/api/messages', { body: txt });
  ta.value = '';
  const el = document.getElementById('msg-sent'); el.style.display = 'block'; setTimeout(() => el.style.display = 'none', 2000);
  await loadMessagesPage();
}

/* ========================= AREA TERAPEUTA ========================= */
async function loadTherapistPage() {
  document.getElementById('therapist-greeting').textContent = `Ciao, ${state.user.nickname || state.user.name}`;
  await loadTherapistRequests();
  const { patients } = await api.get('/api/therapists/patients');
  state.therapistPatients = patients;
  document.getElementById('therapist-count-patients').textContent = patients.length;

  const list = document.getElementById('therapist-patients-list'); list.innerHTML = '';
  if (!patients.length) {
    list.innerHTML = '<p class="empty-hint">Nessun utente ancora collegato al tuo account.</p>';
    document.getElementById('therapist-watch-count').textContent = '0';
    return;
  }

  let watchCount = 0;
  const cards = await Promise.all(patients.map(async p => {
    const data = await api.get('/api/stats/patient/' + p.id);
    if (data.moodTrendInfo.watch) watchCount++;
    return { p, data };
  }));
  document.getElementById('therapist-watch-count').textContent = watchCount;

  cards.forEach(({ p, data }) => {
    const t = data.moodTrendInfo;
    const tone = t.trend === 'down' ? 'warn' : (t.trend === 'up' ? 'ok' : 'idle');
    const label = t.trend === 'down' ? '🟡 Da seguire' : (t.trend === 'up' ? '🟢 Sta andando bene' : '⚪ Ancora pochi dati');
    const name = p.nickname || p.name;
    const card = document.createElement('div'); card.className = 'patient-card t-user';
    card.onclick = () => openTherapistChat(p.id, name, p.age_group);
    card.innerHTML = `
      <div class="t-avatar">${escapeHtml(name.charAt(0).toUpperCase())}</div>
      <div class="t-user-main">
        <div><span class="patient-name">${escapeHtml(name)}</span> <span class="status-badge" style="font-size:10px">${p.age_group === 'teen' ? 'Teen' : 'Adulto'}</span></div>
        <div class="t-status t-${tone}"><span class="t-dot"></span>${label}</div>
        ${p.review_requested ? '<div class="t-review">📅 Ha richiesto una revisione</div>' : ''}
      </div>
      <i class="ti ti-chevron-right t-chev"></i>`;
    list.appendChild(card);
  });
}

// Richieste di collegamento in attesa: il tutor le vede qui e sceglie se
// accettarle (crea davvero il collegamento) o rifiutarle.
async function loadTherapistRequests() {
  const { requests } = await api.get('/api/therapists/requests');
  document.getElementById('therapist-count-requests').textContent = requests.length;
  const card = document.getElementById('therapist-requests-card');
  const list = document.getElementById('therapist-requests-list');
  list.innerHTML = '';
  if (!requests.length) { card.style.display = 'none'; return; }
  card.style.display = 'block';
  requests.forEach(r => {
    const row = document.createElement('div');
    row.className = 'review-slot-row';
    const goalsHtml = (r.goals && r.goals.length)
      ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">${r.goals.map(g => `<span class="badge-effort">${escapeHtml(g)}</span>`).join('')}</div>`
      : '';
    row.innerHTML = `
      <div class="review-slot-info">
        <p>${escapeHtml(r.avatar || '🙂')} ${escapeHtml(r.nickname || r.name)}</p>
        <span>${r.age_group === 'teen' ? 'Teen' : 'Adulto'} · Richiesta del ${new Date(r.created_at).toLocaleDateString('it-IT')}</span>
        ${contactInfoHtml(r)}
        ${goalsHtml}
      </div>
      <div class="review-slot-actions"></div>`;
    const actions = row.querySelector('.review-slot-actions');
    const okBtn = document.createElement('button');
    okBtn.className = 'btn btn-primary btn-sm';
    okBtn.innerHTML = '<i class="ti ti-check"></i>Accetta';
    okBtn.onclick = () => respondTherapistRequest(r.id, 'accept');
    const noBtn = document.createElement('button');
    noBtn.className = 'btn btn-sm';
    noBtn.innerHTML = '<i class="ti ti-x"></i>Rifiuta';
    noBtn.onclick = () => respondTherapistRequest(r.id, 'decline');
    actions.appendChild(okBtn);
    actions.appendChild(noBtn);
    list.appendChild(row);
  });
}

async function respondTherapistRequest(id, action) {
  try {
    await api.post(`/api/therapists/requests/${id}/${action}`);
    await loadTherapistPage();
  } catch (e) {
    alert(/ruolo/.test(e.message)
      ? 'Nel frattempo hai effettuato l\'accesso con un altro account (in un\'altra scheda dello stesso browser). Esci, rientra come tutor e riprova.'
      : e.message);
  }
}

// Dati di contatto dell'utente (data di nascita, email, cellulare) mostrati al
// tutor con cui si collega.
function contactInfoHtml(u) {
  const birth = u.birth_date ? new Date(u.birth_date + 'T12:00:00').toLocaleDateString('it-IT') : '—';
  return `<div style="font-size:12px;color:var(--muted-fg);margin-top:6px;line-height:1.6">
    Nato/a il ${escapeHtml(birth)}<br>Email: ${escapeHtml(u.email || '—')}<br>Cellulare: ${escapeHtml(u.phone || '—')}</div>`;
}

async function openTherapistChat(patientId, displayName, ageGroup) {
  state.currentTherapistChatPatientId = patientId;
  state.currentTherapistChatPatientName = displayName;
  navigateTo('therapist-chat');
  const pInfo = (state.therapistPatients || []).find(p => p.id === patientId);
  document.getElementById('therapist-patient-info').innerHTML = pInfo ? contactInfoHtml(pInfo) : '';
  document.getElementById('therapist-chat-title').textContent = displayName;
  tchatTab('oggi', document.querySelector('.tc-tabs .subtab-btn'));
  loadTherapistReviewRequestBanner(patientId);
  loadTherapistOverview(patientId);
  const familyCard = document.getElementById('therapist-family-code-card');
  document.getElementById('therapist-family-code-error').textContent = '';
  if (ageGroup === 'teen') {
    document.getElementById('tc-tab-genitori').style.display = '';
    await Promise.all([loadTherapistMessages(), loadTherapistPatientDiary(), loadTherapistFamilyCode()]);
  } else {
    document.getElementById('tc-tab-genitori').style.display = 'none';
    await Promise.all([loadTherapistMessages(), loadTherapistPatientDiary()]);
  }
}
// Il tutor vede/genera qui il codice famiglia dei propri utenti minorenni,
// da dare direttamente ai genitori (non compare più nel profilo del minore).
async function loadTherapistFamilyCode() {
  const box = document.getElementById('therapist-family-code-box');
  try {
    const { code } = await api.get('/api/therapists/patients/' + state.currentTherapistChatPatientId + '/family-code');
    box.textContent = code || 'Nessun codice generato';
  } catch (e) {
    document.getElementById('therapist-family-code-error').textContent = e.message;
  }
}
async function generateTherapistFamilyCode() {
  const errEl = document.getElementById('therapist-family-code-error');
  errEl.textContent = '';
  try {
    const { code } = await api.post('/api/therapists/patients/' + state.currentTherapistChatPatientId + '/family-code', {});
    document.getElementById('therapist-family-code-box').textContent = code;
  } catch (e) {
    errEl.textContent = e.message;
  }
}
async function loadTherapistQuestionnaire() {
  const box = document.getElementById('therapist-questionnaire-list');
  try {
    const { entries } = await api.get('/api/checkins/questionnaire/patient/' + state.currentTherapistChatPatientId);
    if (!entries.length) { box.innerHTML = '<p class="empty-hint">Nessuna risposta ancora.</p>'; return; }
    box.innerHTML = entries.map((e, i) => {
      const rows = DQ_STEPS.filter(x => !x.opt && e.answers[x.key]).map(x => {
        const det = e.answers[x.key + '_f'];
        return `<div class="dq-recap-row"><span class="dq-recap-q">${escapeHtml(x.topic)}</span><span class="dq-recap-a">${escapeHtml(e.answers[x.key])}${det ? `<small>${escapeHtml(det)}</small>` : ''}</span></div>`;
      }).join('');
      const label = new Date(e.day + 'T12:00:00').toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
      return `<details class="tq-day"${i === 0 ? ' open' : ''}><summary>${escapeHtml(label)}</summary>${rows || '<p class="empty-hint">Nessuna risposta.</p>'}</details>`;
    }).join('');
  } catch (err) {
    box.innerHTML = '<p class="empty-hint">Non sono riuscito a caricare le risposte.</p>';
  }
}
async function loadTherapistPatientDiary() {
  loadTherapistQuestionnaire();
  const container = document.getElementById('therapist-checkin-diary-list');
  try {
    const { checkins } = await api.get('/api/checkins/patient/' + state.currentTherapistChatPatientId);
    renderCheckinDiary(container, checkins);
  } catch (e) {
    console.error('Errore caricamento diario paziente:', e);
    container.innerHTML = `<p class="empty-hint">Non sono riuscito a caricare il diario: ${escapeHtml(e.message || 'errore sconosciuto')}.</p>`;
  }
}
async function loadTherapistMessages() {
  const { messages } = await api.get('/api/messages?patientId=' + state.currentTherapistChatPatientId);
  const list = document.getElementById('therapist-messages-list'); list.innerHTML = '';
  if (!messages.length) { list.innerHTML = '<p class="empty-hint">Ancora nessuna nota.</p>'; }
  messages.forEach(m => renderMessageRow(list, m, 'therapist'));
  document.getElementById('therapist-new-msg').value = '';
}
async function sendTherapistMsg() {
  const ta = document.getElementById('therapist-new-msg'); const txt = ta.value.trim(); if (!txt) return;
  await api.post('/api/messages', { body: txt, patientId: state.currentTherapistChatPatientId });
  ta.value = '';
  const el = document.getElementById('therapist-msg-sent'); el.style.display = 'block'; setTimeout(() => el.style.display = 'none', 2000);
  await loadTherapistMessages();
}

/* ========================= REVISIONE (calendario + videochiamata) ========================= */
const CADENCE_LABEL = { once: 'Una tantum', weekly: 'Settimanale', biweekly: 'Bisettimanale', monthly: 'Mensile' };
const REVIEW_STATUS_LABEL = { proposed: 'In attesa di risposta', confirmed: 'Confermata', declined: 'Rifiutata', cancelled: 'Annullata' };
const REVIEW_STATUS_CLASS = { proposed: 'status-proposed', confirmed: 'status-confirmed', declined: 'status-declined', cancelled: 'status-cancelled' };
const JOIN_WINDOW_BEFORE_MIN = 5;   // si può entrare fino a 5 minuti prima dell'orario previsto
const JOIN_WINDOW_AFTER_MIN = 20;   // ...e fino a 20 minuti dopo, per chi arriva un po' in ritardo

function slotDateTime(slot) {
  return new Date(`${slot.slot_date}T${slot.slot_time}:00`);
}
function formatSlotWhen(slot) {
  const d = slotDateTime(slot);
  const dateStr = d.toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'long' });
  return `${dateStr}, ${slot.slot_time}`;
}
function isSlotJoinable(slot) {
  if (slot.status !== 'confirmed') return false;
  const start = slotDateTime(slot).getTime();
  const now = Date.now();
  return now >= start - JOIN_WINDOW_BEFORE_MIN * 60000 && now <= start + JOIN_WINDOW_AFTER_MIN * 60000;
}
function isSlotPast(slot) {
  const start = slotDateTime(slot).getTime();
  return Date.now() > start + JOIN_WINDOW_AFTER_MIN * 60000;
}

function reviewSlotRow(slot, { showJoin, showRespond, showCancel, onCancel } = {}) {
  const row = document.createElement('div'); row.className = 'review-slot-row';
  const cadenceText = slot.cadence ? CADENCE_LABEL[slot.cadence] : '';
  row.innerHTML = `
    <div class="review-slot-info">
      <p>${escapeHtml(formatSlotWhen(slot))}</p>
      <span>${cadenceText} · <span class="status-badge ${REVIEW_STATUS_CLASS[slot.status] || ''}">${REVIEW_STATUS_LABEL[slot.status] || slot.status}</span></span>
    </div>
    <div class="review-slot-actions"></div>`;
  const actions = row.querySelector('.review-slot-actions');

  if (showRespond) {
    const okBtn = document.createElement('button'); okBtn.className = 'btn btn-primary btn-sm'; okBtn.innerHTML = '<i class="ti ti-check"></i>Conferma';
    okBtn.onclick = () => respondReviewSlot(slot.id, 'confirmed');
    const noBtn = document.createElement('button'); noBtn.className = 'btn btn-sm'; noBtn.innerHTML = '<i class="ti ti-x"></i>Rifiuta';
    noBtn.onclick = () => respondReviewSlot(slot.id, 'declined');
    actions.appendChild(okBtn); actions.appendChild(noBtn);
  }
  if (showJoin) {
    const joinBtn = document.createElement('button'); joinBtn.className = 'btn btn-primary btn-sm';
    const joinable = isSlotJoinable(slot);
    joinBtn.disabled = !joinable;
    joinBtn.innerHTML = joinable ? '<i class="ti ti-video"></i>Entra in videochiamata' : '<i class="ti ti-clock"></i>Non ancora disponibile';
    joinBtn.onclick = () => openReviewCall(slot.id, state.user.role);
    actions.appendChild(joinBtn);
  }
  if (showCancel) {
    const cancelBtn = document.createElement('button'); cancelBtn.className = 'btn btn-sm'; cancelBtn.innerHTML = '<i class="ti ti-calendar-x"></i>Annulla';
    cancelBtn.onclick = onCancel;
    actions.appendChild(cancelBtn);
  }
  return row;
}

// ----- Vista paziente -----
// Richiesta di revisione dell'utente: pulsante oppure stato "inviata".
async function loadReviewRequestState() {
  const btn = document.getElementById('revisione-request-btn');
  if (!btn) return;
  const cancelBtn = document.getElementById('revisione-request-cancel');
  const desc = document.getElementById('revisione-request-desc');
  document.getElementById('revisione-request-error').textContent = '';
  try {
    const { request } = await api.get('/api/reviews/request');
    if (request) {
      btn.style.display = 'none';
      cancelBtn.style.display = '';
      desc.textContent = `Richiesta inviata il ${new Date(request.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('it-IT')}. Il tutor ti proporrà data e ora.`;
    } else {
      btn.style.display = '';
      cancelBtn.style.display = 'none';
      desc.textContent = 'Un incontro video di 15 minuti per fare il punto. Richiedila: il tutor ti propone data e ora.';
    }
  } catch (e) {
    desc.textContent = 'Per chiedere una revisione devi essere collegato a un tutor.';
    btn.style.display = 'none'; cancelBtn.style.display = 'none';
  }
}
async function requestReview() {
  const err = document.getElementById('revisione-request-error');
  err.textContent = '';
  try {
    await api.post('/api/reviews/request', {});
    showToast('Richiesta inviata al tuo tutor 📅');
  } catch (e) { err.textContent = e.message; }
  await loadReviewRequestState();
}
async function cancelReviewRequest() {
  try { await api.del('/api/reviews/request'); } catch (e) { document.getElementById('revisione-request-error').textContent = e.message; }
  await loadReviewRequestState();
}

async function loadRevisionePage() {
  loadReviewRequestState();
  const { slots } = await api.get('/api/reviews');
  const confirmedUpcoming = slots.filter(s => s.status === 'confirmed' && !isSlotPast(s)).sort((a, b) => slotDateTime(a) - slotDateTime(b))[0];
  const pending = slots.filter(s => s.status === 'proposed');
  const rest = slots.filter(s => s !== confirmedUpcoming && s.status !== 'proposed');

  const nextCard = document.getElementById('revisione-next-card');
  const nextEl = document.getElementById('revisione-next');
  if (confirmedUpcoming) {
    nextCard.style.display = 'block';
    nextEl.innerHTML = '';
    nextEl.appendChild(reviewSlotRow(confirmedUpcoming, {
      showJoin: true, showCancel: true,
      onCancel: () => cancelReviewSlot(confirmedUpcoming.id),
    }));
  } else {
    nextCard.style.display = 'none';
  }

  const pendingCard = document.getElementById('revisione-pending-card');
  const pendingEl = document.getElementById('revisione-pending');
  if (pending.length) {
    pendingCard.style.display = 'block';
    pendingEl.innerHTML = '';
    pending.forEach(s => pendingEl.appendChild(reviewSlotRow(s, { showRespond: true })));
  } else {
    pendingCard.style.display = 'none';
  }

  const historyEl = document.getElementById('revisione-history');
  historyEl.innerHTML = '';
  const historyDetails = document.getElementById('revisione-history-details');
  if (historyDetails) historyDetails.style.display = rest.length ? '' : 'none';
  rest.slice().reverse().forEach(s => historyEl.appendChild(reviewSlotRow(s, {})));
}

async function respondReviewSlot(id, status) {
  await api.patch('/api/reviews/' + id, { status });
  await loadRevisionePage();
}
async function cancelReviewSlot(id) {
  const patientId = state.user.role === 'therapist' ? state.currentTherapistChatPatientId : undefined;
  await api.patch('/api/reviews/' + id, { status: 'cancelled', patientId });
  await refreshCurrentReviewPage();
}

// ----- Vista terapeuta (per un paziente specifico) -----
async function loadTherapistReviewPage() {
  const name = state.currentTherapistChatPatientName || 'utente';
  document.getElementById('therapist-review-title').textContent = 'Revisione con ' + name;
  const dateInput = document.getElementById('review-new-date');
  if (!dateInput.value) dateInput.value = todayIso();

  loadTherapistReviewRequestBanner(state.currentTherapistChatPatientId);
  const { slots } = await api.get('/api/reviews?patientId=' + state.currentTherapistChatPatientId);
  const confirmedUpcoming = slots.filter(s => s.status === 'confirmed' && !isSlotPast(s)).sort((a, b) => slotDateTime(a) - slotDateTime(b))[0];

  const nextCard = document.getElementById('therapist-next-review-card');
  const nextEl = document.getElementById('therapist-next-review');
  if (confirmedUpcoming) {
    nextCard.style.display = 'block';
    nextEl.innerHTML = '';
    nextEl.appendChild(reviewSlotRow(confirmedUpcoming, {
      showJoin: true, showCancel: true,
      onCancel: () => cancelReviewSlot(confirmedUpcoming.id),
    }));
  } else {
    nextCard.style.display = 'none';
  }

  const listEl = document.getElementById('therapist-review-list');
  listEl.innerHTML = '';
  if (!slots.length) { listEl.innerHTML = '<p class="empty-hint">Non hai ancora proposto nessun orario a questo utente.</p>'; return; }
  slots.slice().reverse().forEach(s => {
    const canCancel = s.status === 'proposed' || s.status === 'confirmed';
    listEl.appendChild(reviewSlotRow(s, canCancel ? { showCancel: true, onCancel: () => cancelReviewSlot(s.id) } : {}));
  });
}

// Avviso al tutor: l'utente ha richiesto una revisione e aspetta data e ora.
async function loadTherapistReviewRequestBanner(patientId) {
  const ids = ['therapist-review-request-banner-chat', 'therapist-review-request-banner'];
  ids.forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });
  try {
    const { request } = await api.get('/api/reviews/request?patientId=' + patientId);
    if (!request) return;
    const when = ` (richiesta del ${new Date(request.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('it-IT')})`;
    document.getElementById('therapist-review-request-when-chat').textContent = when;
    document.getElementById('therapist-review-request-when').textContent = when;
    ids.forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'block'; });
  } catch (e) { /* nessuna richiesta o collegamento non attivo */ }
}

// Vista del tutor su un utente collegato: stato d'animo di oggi, livelli di
// focus/energia/stress, stelle e statistiche (stessi calcoli dell'utente).
async function loadTherapistOverview(patientId) {
  const moodEl = document.getElementById('t-mood-today');
  const barsEl = document.getElementById('t-state-bars');
  moodEl.textContent = '—'; barsEl.innerHTML = '';
  try {
    const o = await api.get('/api/stats/patient/' + patientId + '/overview');

    if (o.todayMood && QUICK_MOOD_LABELS[o.todayMood]) {
      moodEl.innerHTML = `<span style="font-size:28px;vertical-align:middle">${QUICK_MOOD_FACES[o.todayMood]}</span> <b>${QUICK_MOOD_LABELS[o.todayMood]}</b> <span style="color:var(--muted-fg);font-size:13px">(scelto oggi)</span>`;
    } else if (o.lastCheckin && o.lastCheckin.mood !== null && o.lastCheckin.mood !== undefined) {
      moodEl.innerHTML = `<span style="font-size:28px;vertical-align:middle">${moodEmoji(o.lastCheckin.mood)}</span> <b>${o.lastCheckin.mood}/10</b> <span style="color:var(--muted-fg);font-size:13px">(ultimo check-in, ${new Date(o.lastCheckin.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('it-IT')})</span>`;
    } else {
      moodEl.innerHTML = '<span style="color:var(--muted-fg)">Oggi non ha ancora indicato come si sente.</span>';
    }

    if (o.state) {
      const row = (label, pct, invert) => {
        const good = invert ? 100 - pct : pct;
        const color = good >= 66 ? 'hsl(142,60%,45%)' : (good >= 33 ? 'hsl(40,90%,50%)' : 'hsl(2,75%,55%)');
        return `<div class="progress-label"><span>${label}</span><span class="state-right"><span class="battery"><span class="battery-fill" style="width:${pct}%;background:${color}"></span></span><span>${pct}%</span></span></div>`;
      };
      barsEl.innerHTML = row('Focus', o.state.focus ?? 50, false) + row('Energia', o.state.energy ?? 50, false) + row('Stress', o.state.stress ?? 50, true);
    } else {
      barsEl.innerHTML = '<p class="empty-hint">Oggi non ha ancora indicato focus, energia e stress.</p>';
    }

    document.getElementById('t-stars-total').textContent = o.stars.total;
    document.getElementById('t-superstars-total').textContent = o.stars.superStars;
    document.getElementById('t-stars-week').innerHTML = o.stars.week.map(d => {
      const label = new Date(d.date + 'T12:00:00').toLocaleDateString('it-IT', { weekday: 'short' });
      return `<div style="text-align:center;font-size:11px;color:var(--muted-fg)"><div style="font-size:22px;${d.star ? '' : 'filter:grayscale(1);opacity:.3'}">⭐</div>${label}</div>`;
    }).join('');

    const patient = (state.therapistPatients || []).find(p => p.id === patientId);
    const teen = patient ? patient.age_group === 'teen' : true;
    const color = teen ? 'var(--primary)' : 'hsl(39,81%,45%)';
    const data = o.detailed;
    const weekLabels = ['6gg fa','5gg fa','4gg fa','3gg fa','2gg fa','Ieri','Oggi'];
    document.getElementById('tstats-day-pct').textContent = data.day.pct === null ? '—' : data.day.pct + '%';
    renderBreakdownList('tstats-day-breakdown', data.day.categoryBreakdown, color);
    document.getElementById('tstats-week-avg').textContent = data.week.avgPct === null ? '—' : data.week.avgPct + '%';
    renderBarChart('tstats-week-chart', data.week.days.map((d, i) => ({ pct: d.pct, label: weekLabels[i] })), color);
    renderBreakdownList('tstats-week-breakdown', data.week.categoryBreakdown, color);
    document.getElementById('tstats-month-avg').textContent = data.month.avgPct === null ? '—' : data.month.avgPct + '%';
    renderBarChart('tstats-month-chart', data.month.buckets, color);
    renderBreakdownList('tstats-month-breakdown', data.month.categoryBreakdown, color);
  } catch (e) {
    console.error('Errore panoramica utente:', e);
    moodEl.textContent = 'Non sono riuscito a caricare la panoramica: ' + (e.message || 'errore sconosciuto');
  }
}

async function proposeReviewSlot() {
  const date = document.getElementById('review-new-date').value;
  const time = document.getElementById('review-new-time').value;
  const cadence = document.getElementById('review-new-cadence').value;
  if (!date || !time) return;
  await api.post('/api/reviews', { patientId: state.currentTherapistChatPatientId, date, time, cadence });
  await loadTherapistReviewPage();
}

// Chiamata da call.js quando una videochiamata finisce, per aggiornare la
// pagina Revisione se è quella che si sta guardando in quel momento.
async function refreshCurrentReviewPage() {
  if (document.getElementById('page-messaggi').classList.contains('active')) await loadRevisionePage();
  if (document.getElementById('page-therapist-review').classList.contains('active')) await loadTherapistReviewPage();
}

/* ========================= AREA GENITORE ========================= */
// Elenco dei figli/e collegati. Nella maggior parte dei casi ce n'è uno solo,
// ma la struttura regge anche più di un account collegato allo stesso genitore.
async function loadParentPage() {
  document.getElementById('parent-greeting').textContent = `Ciao, ${state.user.nickname || state.user.name}`;
  const { children } = await api.get('/api/family/children');
  state.children = children;
  const list = document.getElementById('parent-children-list'); list.innerHTML = '';
  if (!children.length) {
    list.innerHTML = '<p class="empty-hint">Nessun account collegato. Chiedi il codice al tutor che segue tuo figlio/a.</p>';
    return;
  }
  children.forEach(c => {
    const card = document.createElement('div'); card.className = 'patient-card t-user';
    card.onclick = () => openParentChild(c.id, c.nickname || c.name);
    card.innerHTML = `
      <div class="t-avatar">${escapeHtml(c.avatar || '🦊')}</div>
      <div class="t-user-main"><span class="patient-name">${escapeHtml(c.nickname || c.name)}</span></div>
      <i class="ti ti-chevron-right t-chev"></i>`;
    list.appendChild(card);
  });
}

async function openParentChild(childId, displayName) {
  state.currentParentChildId = childId;
  state.currentParentChildName = displayName;
  navigateTo('parent-child');
}

async function loadParentChildPage() {
  const data = await api.get('/api/family/children/' + state.currentParentChildId + '/overview');
  document.getElementById('parent-child-title').textContent = data.child.nickname || data.child.name;
  pchildTab('oggi', document.querySelector('.pc-tabs .subtab-btn'));

  // Agenda di oggi
  const agendaList = document.getElementById('parent-child-agenda'); agendaList.innerHTML = '';
  if (!data.agenda.length) {
    agendaList.innerHTML = '<p class="empty-hint">Nessuna voce in agenda oggi.</p>';
  } else {
    data.agenda.forEach(item => {
      const done = item.status === 'done';
      const row = document.createElement('div'); row.className = 'activity-row';
      row.innerHTML = `<i class="ti ${done ? 'ti-circle-check done-icon' : 'ti-circle todo-icon'}"></i><div class="activity-info"><p style="${done?'text-decoration:line-through;color:var(--muted-fg)':''}">${escapeHtml(item.title)}</p><span>${escapeHtml(item.time)} · ${escapeHtml(catLabel(item.category))}</span></div>`;
      agendaList.appendChild(row);
    });
  }

  // Statistiche sintetiche (stessa fonte usata nella dashboard del figlio/a)
  const s = data.summary;
  const st = data.stars;
  document.getElementById('parent-child-stars-total').textContent = st.total;
  document.getElementById('parent-child-superstars-total').textContent = st.superStars;
  document.getElementById('parent-child-stars-hint').textContent = st.superThisWeek
    ? 'Settimana completa: super stella ottenuta! 🌟'
    : `Questa settimana: ${st.weekStars}/7 stelle.`;
  document.getElementById('parent-child-stars-week').innerHTML = st.week.map(d => {
    const label = new Date(d.date + 'T12:00:00').toLocaleDateString('it-IT', { weekday: 'short' });
    return `<div style="text-align:center;font-size:11px;color:var(--muted-fg)"><div style="font-size:22px;${d.star ? '' : 'filter:grayscale(1);opacity:.3'}">⭐</div>${label}</div>`;
  }).join('');
  document.getElementById('parent-child-streak').textContent = s.streak + ' giorni';
  document.getElementById('parent-child-routine-pct').textContent = s.goalRings.routine.pct + '%';
  document.getElementById('parent-child-other-pct').textContent = s.goalRings.other.pct + '%';

  // Diario dello stato d'animo (stesso rendering condiviso con paziente e terapeuta)
  renderCheckinDiary(document.getElementById('parent-child-checkins'), data.checkins);

  // Scheda del tutor collegato al figlio/a: chi è, formazione e n. di iscrizione all'ordine.
  const tutorCard = document.getElementById('parent-child-tutor-card');
  const tl = data.therapistLink;
  if (!tl) {
    tutorCard.style.display = 'none';
    document.getElementById('parent-child-no-tutor').style.display = 'block';
  } else {
    document.getElementById('parent-child-no-tutor').style.display = 'none';
    tutorCard.style.display = 'block';
    document.getElementById('parent-child-tutor-avatar').innerHTML = tl.therapist_photo
      ? `<img src="${escapeHtml(tl.therapist_photo)}" alt="">`
      : escapeHtml(tl.therapist_avatar || '🧑‍⚕️');
    document.getElementById('parent-child-tutor-name').textContent = tl.therapist_name;
    document.getElementById('parent-child-tutor-specialty').textContent = tl.therapist_specialty
      ? `Formazione: ${tl.therapist_specialty}` : '';
    document.getElementById('parent-child-tutor-order').textContent = tl.therapist_order_number
      ? `Iscrizione all'ordine n. ${tl.therapist_order_number}` : '';
    const emailEl = document.getElementById('parent-child-tutor-email');
    emailEl.innerHTML = tl.therapist_email
      ? `Email: <a href="mailto:${escapeHtml(tl.therapist_email)}">${escapeHtml(tl.therapist_email)}</a>` : '';
    document.getElementById('parent-child-tutor-bio').textContent = tl.therapist_bio || '';
  }
}

/* ========================= AVVIO ========================= */
document.addEventListener('DOMContentLoaded', boot);
// Link email incollato in una scheda dove l'app è già aperta: cambia solo la
// parte dopo "#" e la pagina non si ricarica, quindi lo intercettiamo qui.
window.addEventListener('hashchange', () => { handleEmailLinks(); });


// ===== Domande del Diario (una alla volta) =====
const DQ_STEPS = [
  { key:'umore', topic:'😊 Umore', q:'Come ti sei sentito emotivamente oggi?', o:['Sereno e positivo','Abbastanza bene','Altalenante','Giù di morale','Irritabile o frustrato','Ho fatto fatica a capire come mi sentivo'] },
  { key:'umore_f', topic:'😊 Umore · facoltativa', q:'Cosa ha influenzato maggiormente il tuo umore?', o:['Scuola o lavoro','Relazioni con gli altri','Qualcosa che è successo oggi','Stanchezza o mancanza di energie','Non saprei','Altro'], opt:true },
  { key:'energia', topic:'⚡ Energia mentale', q:'Come ti sei sentito rispetto alle energie mentali oggi?', o:['Pieno di energie','Abbastanza energico','Nella media','Piuttosto affaticato','Mentalmente esausto'] },
  { key:'energia_f', topic:'⚡ Energia mentale · facoltativa', q:'Quando hai sentito maggiormente un calo di energia?', o:['Al mattino','Nel primo pomeriggio','Nel tardo pomeriggio','Alla sera','Non ho avuto cali evidenti'], opt:true },
  { key:'focus', topic:'🎯 Focus', q:'Quanto sei riuscito a mantenere la concentrazione sulle attività di oggi?', o:['Molto facilmente','Abbastanza facilmente','Con qualche difficoltà','Con molte difficoltà','Non sono riuscito a concentrarmi come avrei voluto','Oggi non avevo attività che richiedessero concentrazione'] },
  { key:'focus_f', topic:'🎯 Focus · facoltativa', q:'Cosa ha reso più difficile concentrarti?', o:['Distrazioni esterne','Pensieri che mi distraevano','Stanchezza','Difficoltà a iniziare','Difficoltà a mantenere l\'attenzione','Troppe attività da gestire','Nessuna difficoltà particolare'], opt:true },
  { key:'stress', topic:'😰 Stress', q:'Quanto ti sei sentito sotto pressione oggi?', o:['Per niente','Poco','Moderatamente','Molto','Tantissimo'] },
  { key:'stress_f', topic:'😰 Stress · facoltativa', q:'Qual è stato il principale fattore di stress?', o:['Scuola o lavoro','Scadenze e impegni','Relazioni con gli altri','Organizzazione del tempo','Troppe cose da fare contemporaneamente','Nessun fattore di stress particolare','Non saprei individuarlo'], opt:true },
  { key:'sonno', topic:'😴 Qualità del sonno', q:'Come valuti il tuo sonno della notte scorsa?', o:['Molto buono','Buono','Nella media','Poco soddisfacente','Molto insoddisfacente'] },
  { key:'sonno_f', topic:'😴 Qualità del sonno · facoltativa', q:'Quale aspetto del sonno ti ha dato maggiori difficoltà?', o:['Addormentarmi','Svegliarmi durante la notte','Svegliarmi troppo presto','Alzarmi al mattino','Sentirmi riposato durante il giorno','Nessuna difficoltà particolare'], opt:true },
  { key:'carico', topic:'🧠 Carico cognitivo', q:'Quanto ti sei sentito mentalmente sovraccarico oggi?', o:['Per niente','Poco','Moderatamente','Molto','Tantissimo'] },
  { key:'carico_f', topic:'🧠 Carico cognitivo · facoltativa', q:'Cosa ha contribuito maggiormente al tuo carico mentale?', o:['Troppe attività da svolgere','Difficoltà a organizzare le priorità','Dover ricordare molte cose','Passare frequentemente da un\'attività all\'altra','Prendere molte decisioni','Rumori o stimoli ambientali','Nessuna difficoltà particolare','Non saprei'], opt:true },
];
let dqIndex = 0, dqAnswers = {};
async function dqLoad() {
  if (!document.getElementById('dq-card')) return;
  try { dqAnswers = (await api.get('/api/checkins/questionnaire/today')).answers || {}; } catch (e) { dqAnswers = {}; }
  // riparte dalla prima domanda senza risposta (tra quelle obbligatorie)
  const first = DQ_STEPS.findIndex(s => !s.opt && !dqAnswers[s.key]);
  dqIndex = first === -1 ? DQ_STEPS.length : first;
  dqRender();
}
function dqRender() {
  const total = DQ_STEPS.length;
  document.getElementById('dq-progress-fill').style.width = Math.min(100, dqIndex / total * 100) + '%';
  const topic = document.getElementById('dq-topic'), qEl = document.getElementById('dq-question');
  const opts = document.getElementById('dq-options');
  const back = document.getElementById('dq-back'), skip = document.getElementById('dq-skip');
  if (dqIndex >= total) {
    topic.textContent = 'Fatto';
    qEl.textContent = 'Grazie! Il tuo diario di oggi è completo 🌿';
    opts.innerHTML = DQ_STEPS.filter(x => !x.opt && dqAnswers[x.key]).map(x => {
      const det = dqAnswers[x.key + '_f'];
      return `<div class="dq-recap-row"><span class="dq-recap-q">${escapeHtml(x.topic)}</span><span class="dq-recap-a">${escapeHtml(dqAnswers[x.key])}${det ? `<small>${escapeHtml(det)}</small>` : ''}</span></div>`;
    }).join('');
    back.style.display = 'none'; skip.style.display = 'none';
    return;
  }
  const st = DQ_STEPS[dqIndex];
  topic.textContent = st.topic;
  qEl.textContent = st.q;
  opts.innerHTML = '';
  st.o.forEach(label => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'dq-option' + (dqAnswers[st.key] === label ? ' selected' : '');
    b.textContent = label;
    b.onclick = () => dqAnswer(st.key, label);
    opts.appendChild(b);
  });
  back.style.display = dqIndex > 0 ? '' : 'none';
  skip.style.display = st.opt ? '' : 'none';
}
async function dqAnswer(key, value) {
  dqAnswers[key] = value;
  dqRender();
  try { await api.post('/api/checkins/questionnaire', { key, value }); } catch (e) { console.error(e); }
  setTimeout(dqNext, 250);
}
function dqNext() { if (dqIndex < DQ_STEPS.length) { dqIndex++; dqRender(); } }
function dqBack() { if (dqIndex > 0) { dqIndex--; dqRender(); } }


/* ========================= NOTIFICHE NEL BROWSER (solo con il consenso) ========================= */
function askBrowserNotifications() {
  if (!('Notification' in window) || Notification.permission !== 'default') return;
  try { Notification.requestPermission(); } catch (e) {}
}
function notifyUser(title, body) {
  const u = state.user;
  if (!u || !u.notif_push) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try { new Notification(title, { body }); } catch (e) {}
}
async function saveProfileNotifs() {
  const payload = {
    push: document.getElementById('pn-push').checked,
    email: document.getElementById('pn-email').checked,
    reminders: document.getElementById('pn-reminders').checked,
    morningTime: document.getElementById('pn-morning').value,
    leadMin: Number(document.getElementById('pn-lead').value),
  };
  const data = await api.put('/api/profile/notifications', payload);
  state.user = data.user;
  if (payload.push) askBrowserNotifications();
  const el = document.getElementById('pn-saved');
  el.style.display = 'block';
  setTimeout(() => el.style.display = 'none', 2000);
}
const notifiedKeys = new Set();
function notifTick() {
  const u = state.user;
  if (!u || !u.notif_push) return;
  const now = new Date();
  const hhmm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  const day = now.toISOString().slice(0, 10);
  if (u.role === 'patient' && u.notif_reminders) {
    const today = (state.agendaItems || []).filter(it => state.agendaDate === day && it.status !== 'done');
    const sorted = today.slice().sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
    // mattina (all'orario scelto, o appena apri l'app nelle 4 ore dopo): riepilogo delle attività della giornata, una sola volta
    const mins = now.getHours() * 60 + now.getMinutes();
    const sumKey = 'notif_sum_' + u.id + '_' + day;
    const [mh, mm] = String(u.notif_morning_time || '08:00').split(':').map(Number);
    const morning = mh * 60 + mm;
    if (mins >= morning && mins < morning + 240 && state.agendaDate === day && !localStorage.getItem(sumKey)) {
      localStorage.setItem(sumKey, '1');
      if (sorted.length) {
        const list = sorted.slice(0, 4).map(it => (it.time ? String(it.time).slice(0, 5) + ' ' : '') + it.title).join(' · ');
        notifyUser('Le attività di oggi ☀️', list + (sorted.length > 4 ? ` · +${sorted.length - 4}` : ''));
      } else {
        notifyUser('Buongiorno ☀️', 'Oggi non hai ancora attività: vuoi aggiungerne una?');
      }
    }
    // 15 minuti prima di ogni attività
    sorted.forEach(it => {
      if (!it.time) return;
      const [h, m] = String(it.time).slice(0, 5).split(':').map(Number);
      if (isNaN(h) || isNaN(m)) return;
      if (h * 60 + m - (u.notif_lead_min || 15) !== mins) return;
      const k = day + '|' + it.id;
      if (notifiedKeys.has(k)) return;
      notifiedKeys.add(k);
      notifyUser(`Tra ${u.notif_lead_min || 15} minuti ⏰`, it.title);
    });
    if (hhmm === '20:00' && !notifiedKeys.has(day + '|diario')) {
      notifiedKeys.add(day + '|diario');
      notifyUser('Il tuo diario 🌿', 'Come è andata oggi? Dedica un minuto al diario.');
    }
  }
}
setInterval(notifTick, 20000);

function tchatTab(name, btn) {
  document.querySelectorAll('#page-therapist-chat .tc-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('tc-' + name).classList.add('active');
  document.querySelectorAll('#page-therapist-chat .tc-tabs .subtab-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
}

function pchildTab(name, btn) {
  document.querySelectorAll('#page-parent-child .tc-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('pc-' + name).classList.add('active');
  document.querySelectorAll('#page-parent-child .pc-tabs .subtab-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
}
