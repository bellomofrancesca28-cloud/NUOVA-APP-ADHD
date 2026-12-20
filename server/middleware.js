// middleware.js
// Un "middleware" in Express è una funzione che si inserisce prima della
// risposta vera e propria, per fare controlli comuni (qui: "questo utente è
// loggato?", "ha il ruolo giusto?"). Se il controllo fallisce, la richiesta si
// ferma qui con un errore 401/403 e non arriva mai alla logica della rotta.
const db = require('./db');
const { readToken, sessionMatches } = require('./auth-utils');

async function requireAuth(req, res, next) {
  const payload = readToken(req);
  if (!payload) return res.status(401).json({ error: 'Non autenticato. Effettua di nuovo il login.' });
  const user = await db.get('SELECT * FROM users WHERE id = ?', payload.id);
  if (!user) return res.status(401).json({ error: 'Utente non trovato.' });
  // Sessione chiusa (es. password reimpostata da un altro dispositivo), email
  // non confermata o account disattivato: bisogna rifare il login.
  if (!sessionMatches(payload, user)) return res.status(401).json({ error: 'Sessione scaduta. Effettua di nuovo il login.' });
  // Gli admin non usano mai le API dell'app (dati clinici compresi): solo /api/admin.
  if (user.role === 'admin') return res.status(403).json({ error: 'Gli account admin usano solo l\'area admin.' });
  if (user.role === 'therapist' && user.approved === 0) {
    return res.status(403).json({ error: 'Il tuo account tutor è in attesa di approvazione.' });
  }
  req.user = user; // riga completa dal database, sempre aggiornata
  next();
}

function requireRole(role) {
  return (req, res, next) => {
    if (!req.user || req.user.role !== role) {
      return res.status(403).json({ error: 'Questa azione non è disponibile per il tuo ruolo.' });
    }
    next();
  };
}

module.exports = { requireAuth, requireRole };
