// auth-emails.js — testi delle email legate all'account.
// Ogni funzione prepara e spedisce un'email con sendMail (vedi mailer.js: se
// l'invio non è configurato il contenuto viene stampato nel terminale, così
// in sviluppo si può copiare il link da lì). I link di verifica e di reset NON
// vengono scritti nei log quando l'email parte davvero: chi legge i log non
// deve poter entrare negli account altrui.
// I testi stanno tutti qui per poterli rileggere e correggere in un unico posto.
const { sendMail } = require('./mailer');

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Pulsante HTML + link testuale di riserva (alcuni programmi di posta non
// mostrano i pulsanti).
function buttonHtml(link, label) {
  return `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:#6b4fd8;color:#fff;border-radius:10px;text-decoration:none;font-weight:600">${escapeHtml(label)}</a></p>
<p style="font-size:13px;color:#666">Se il pulsante non funziona, copia questo indirizzo nel browser:<br>${escapeHtml(link)}</p>`;
}

function sendVerificationEmail(user, link) {
  const isTutor = user.role === 'therapist';
  const after = isTutor
    ? 'Dopo la conferma la tua richiesta di account Tutor passerà all\'approvazione: riceverai un\'altra email quando sarà attivo.'
    : 'Dopo la conferma potrai completare la configurazione e iniziare a usare l\'app.';
  return sendMail({
    to: user.email,
    subject: 'Conferma la tua email — ADHD Coach',
    text: `Ciao ${user.name},\n\nper attivare il tuo account ADHD Coach conferma la tua email aprendo questo link (valido 48 ore):\n${link}\n\n${after}\n\nSe non hai creato tu questo account, ignora questa email.`,
    html: `<p>Ciao ${escapeHtml(user.name)},</p><p>per attivare il tuo account ADHD Coach conferma la tua email (il link vale 48 ore).</p>${buttonHtml(link, 'Conferma la mia email')}<p>${escapeHtml(after)}</p><p style="font-size:13px;color:#666">Se non hai creato tu questo account, ignora questa email.</p>`,
  });
}

function sendPasswordResetEmail(user, link) {
  return sendMail({
    to: user.email,
    subject: 'Reimposta la tua password — ADHD Coach',
    text: `Ciao ${user.name},\n\nabbiamo ricevuto una richiesta per reimpostare la password del tuo account ADHD Coach. Per sceglierne una nuova apri questo link (valido 1 ora, si può usare una sola volta):\n${link}\n\nSe non sei stato/a tu, ignora questa email: la tua password resta quella di prima.`,
    html: `<p>Ciao ${escapeHtml(user.name)},</p><p>abbiamo ricevuto una richiesta per reimpostare la password del tuo account ADHD Coach. Il link vale 1 ora e si può usare una sola volta.</p>${buttonHtml(link, 'Scegli una nuova password')}<p style="font-size:13px;color:#666">Se non sei stato/a tu, ignora questa email: la tua password resta quella di prima.</p>`,
  });
}

function sendPasswordChangedEmail(user) {
  return sendMail({
    to: user.email,
    subject: 'La tua password è stata cambiata — ADHD Coach',
    text: `Ciao ${user.name},\n\nla password del tuo account ADHD Coach è appena stata cambiata e sei stato/a disconnesso/a da tutti i dispositivi.\n\nSe non sei stato/a tu, usa subito "Password dimenticata?" nella schermata di accesso e avvisa il tuo tutor o l'amministrazione dell'app.`,
  });
}

// Richiesta di approvazione di un nuovo tutor, all'amministratrice, con il CV allegato.
function sendTutorApprovalRequest(tutor, link, cvBuffer) {
  console.log('\n>>> LINK PER APPROVARE IL TUTOR:', link, '\n');
  const adminEmail = process.env.ADMIN_EMAIL || 'bellomofrancesca28@gmail.com';
  return sendMail({
    to: adminEmail,
    subject: `Nuova richiesta account Tutor: ${tutor.name}`,
    text: `Un nuovo tutor ha chiesto di registrarsi su ADHD Coach (la sua email è già stata confermata).\n\nNome: ${tutor.name}\nEmail: ${tutor.email}\nSpecializzazione: ${tutor.specialty}\nN. iscrizione all'ordine: ${tutor.order_number}\n\nDescrizione della formazione:\n${tutor.bio}\n\n${cvBuffer ? 'Il CV è allegato a questa email.' : 'Il CV si apre dalla pagina di approvazione.'}\n\nPer approvare o rifiutare apri questo link:\n${link}\n`,
    html: `<p>Un nuovo tutor ha chiesto di registrarsi su ADHD Coach (la sua email è già stata confermata).</p><p><b>Nome:</b> ${escapeHtml(tutor.name)}<br><b>Email:</b> ${escapeHtml(tutor.email)}<br><b>Specializzazione:</b> ${escapeHtml(tutor.specialty)}<br><b>N. iscrizione all'ordine:</b> ${escapeHtml(tutor.order_number)}</p><p><b>Descrizione della formazione:</b><br>${escapeHtml(tutor.bio).replace(/\n/g, '<br>')}</p><p>${cvBuffer ? 'Il CV è allegato a questa email.' : 'Il CV si apre dalla pagina di approvazione.'}</p><p><a href="${escapeHtml(link)}">Apri per approvare o rifiutare</a></p>`,
    attachments: cvBuffer
      ? [{ filename: `CV-${tutor.name.replace(/[^\w]+/g, '_')}.pdf`, content: cvBuffer, contentType: 'application/pdf' }]
      : undefined,
  });
}

module.exports = { sendVerificationEmail, sendPasswordResetEmail, sendPasswordChangedEmail, sendTutorApprovalRequest, escapeHtml };
