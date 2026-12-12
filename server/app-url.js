// app-url.js — indirizzo pubblico dell'app, usato per costruire i link nelle
// email (verifica email, reset password, approvazione tutor).
//
// In produzione APP_BASE_URL è OBBLIGATORIA (es. https://adhd-coach.example.it)
// e senza il server non parte. Motivo: se ricavassimo l'indirizzo dalla
// richiesta (intestazione "Host"), un malintenzionato potrebbe chiedere il
// reset della password di qualcun altro mandando un Host falso: la vittima
// riceverebbe un'email vera con un link verso il sito dell'attaccante, e
// cliccandolo gli consegnerebbe il codice di reset.
// In sviluppo, se manca, usiamo l'indirizzo con cui è stata aperta la pagina
// (es. http://localhost:3000).
const isProd = process.env.NODE_ENV === 'production';
const configured = (process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');

if (configured && !/^https?:\/\/[^\s/]+/.test(configured)) {
  throw new Error(`APP_BASE_URL non valida: "${configured}" (esempio corretto: https://adhd-coach.example.it)`);
}
if (isProd && !configured) {
  throw new Error('APP_BASE_URL mancante: in produzione è obbligatoria (serve per i link nelle email).');
}

function appBaseUrl(req) {
  if (configured) return configured;
  return `${req.protocol}://${req.get('host')}`;
}

module.exports = { appBaseUrl };
