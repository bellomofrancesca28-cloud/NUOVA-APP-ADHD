# ADHD Coach — versione con backend reale

Questa è la versione "vera" dell'app: non più un solo file HTML con dati finti,
ma un piccolo programma (server) che gira sul tuo computer, con un database
che salva davvero i dati, account con password, e la separazione reale tra
pazienti e terapeuti.

## Glossario minimo

- **Server**: un programma che resta acceso e "ascolta" richieste in rete.
  Qui è scritto in Node.js (un modo di far girare JavaScript fuori dal
  browser) e si trova nella cartella `server/`.
- **Database**: il posto dove i dati restano salvati davvero (non in memoria).
  Qui usiamo **PostgreSQL**, un database vero che gira su un server a parte
  (non un file). L'app si collega tramite le variabili `PG*` (vedi sotto) e lo
  schema è creato automaticamente all'avvio dai file in `server/migrations/`.
- **API**: l'insieme di "indirizzi" (es. `/api/agenda`) attraverso cui il
  frontend (quello che vedi nel browser) chiede o invia dati al server.
- **Frontend**: i file in `public/` — quello che vedi e con cui interagisci
  nel browser.

## Come provarla sul tuo computer

1. Installa **Node.js 20.x** (una volta sola): https://nodejs.org, versione
   "LTS". Serve anche l'accesso a un database PostgreSQL (vedi punto 3).
2. Nel Terminale, nella cartella del progetto, esegui:
   ```
   npm install
   ```
   (una volta sola, o di nuovo se cambiano le dipendenze).
3. **Configura la connessione al database.** Copia `.env.example` in `.env`
   (non viene mai committato) e compila i valori: `PGHOST`, `PGPORT`,
   `PGDATABASE`, `PGUSER`, `DB_SSL`, ecc. La password è meglio non scriverla
   nel file: esportala nella shell prima di avviare l'app:
   ```
   read -rs PGPASSWORD; export PGPASSWORD
   ```
   Il database deve essere raggiungibile dal tuo computer (rete interna/VPN).
   Per un Postgres locale di sviluppo usa `DB_SSL=disable`.
4. Avvia il server:
   ```
   npm start
   ```
   Al primo avvio applica le migrazioni (`Migrazione applicata: 001_init.sql`)
   e poi scrive `ADHD Coach in ascolto su http://localhost:3000`. Se il
   database non è raggiungibile il server non parte e indica host, database e
   utente usati (mai la password).
5. Apri `http://localhost:3000` e crea un account tutor e uno utente (con due
   email diverse), oppure lancia prima:
   ```
   npm run seed
   ```
   per creare 3 tutor demo (`demo.calvo@example.com`, ecc., password
   `DemoPass123`). Il seed e la demo si rifiutano di partire con
   `NODE_ENV=production`.

   Per una copia di prova con un utente adolescente già pronto, su un
   database SEPARATO: `DEMO_PGDATABASE=adhd_demo npm run demo`
   (porta 3001, `teen@demo.it` / `tutor@demo.it`, password `DemoPass123`).

### Variabili d'ambiente importanti

- `JWT_SECRET`: **obbligatoria in produzione** (almeno 32 caratteri casuali);
  con `NODE_ENV=production` e il valore mancante il server non parte. In
  sviluppo, se manca, usa una chiave locale e lo segnala.
- `DB_SSL`: `require` (default, TLS senza verifica del certificato),
  `verify` (con `DB_SSL_CA`) o `disable` (solo Postgres locale).
- `AZURE_STORAGE_ACCOUNT` (o `AZURE_STORAGE_CONNECTION_STRING`) e
  `AZURE_STORAGE_CONTAINER`: dove vanno foto profilo e CV dei tutor (Azure Blob
  Storage, contenitore privato da creare in anticipo; con l'identità gestita
  serve il ruolo "Storage Blob Data Contributor"). Il disco del container non
  si usa perché si azzera a ogni riavvio. In produzione il server non parte se
  mancano; in sviluppo, senza, i file vanno in `server/data/files/`.
- `APP_BASE_URL`: indirizzo pubblico dell'app (es. `https://adhd-coach.example.it`),
  usato per i link nelle email. **Obbligatoria in produzione**: senza, il server
  non parte (vedi `server/app-url.js` per il motivo di sicurezza).
- `ADMIN_EMAIL`, `BREVO_API_KEY`, ecc.: vedi `.env.example`. Senza configurazione
  email il server funziona lo stesso e stampa le email (con i link) nel terminale.

### Account: conferma dell'email e password dimenticata

- Dopo la registrazione l'utente riceve un'email con un link di conferma
  (valido 48 ore). **Finché non lo apre non può accedere.** Aprendolo entra
  direttamente e prosegue con la configurazione iniziale.
- Per i **tutor**, la richiesta di approvazione all'amministratrice parte solo
  dopo che il tutor ha confermato la propria email.
- "Password dimenticata?" nella schermata di accesso spedisce un link valido
  1 ora e utilizzabile una sola volta. Dopo il cambio password l'utente viene
  disconnesso da tutti i dispositivi e riceve un'email di avviso.
- Gli account creati prima di questa funzione sono considerati già confermati.
- In locale, senza email configurata, i link si copiano dal terminale.

Dettagli tecnici: `server/routes/auth.js`, `server/email-tokens.js`,
`server/auth-emails.js` (testi delle email), migrazione
`server/migrations/002_verifica_email_e_recupero_password.sql`.

### Area admin

Gli amministratori gestiscono gli account (approvazione dei tutor, disattivazione,
reset degli accessi) **senza vedere contenuti clinici**. Ogni azione finisce in un
registro di audit che non si può modificare.

- **Si creano solo da riga di comando**, mai dall'app. In locale:
  `npm run admin -- create --email nome@dominio.it --name Nome_Cognome`
  (gli `_` del nome diventano spazi). Il nuovo admin riceve un link per
  scegliere la password.
- **In produzione** il comando va lanciato dentro il container dell'app:
  ```
  az containerapp exec -g <gruppo-risorse> -n <nome-app> --command "node server/admin-cli.js create --email nome@dominio.it --name Nome_Cognome"
  ```
- Altri comandi: `list`, `reset-mfa`, `disable`, `enable`, `close-sessions`
  (tutti con `--email`). Gli admin si gestiscono solo così: dall'area web un
  admin non può agire su un altro admin.
- **Accesso:** dalla normale schermata di login, oppure da `/admin/`. Dopo la
  password serve un codice a 6 cifre da un'app di autenticazione (Microsoft
  Authenticator, Google Authenticator, 1Password...). Al primo accesso si
  configura con un QR code e si ricevono 10 codici di recupero monouso.
- **`MFA_ENCRYPTION_KEY`** (32 byte, `openssl rand -hex 32`): obbligatoria in
  produzione, altrimenti l'area admin risponde "non disponibile" (il resto
  dell'app funziona). Se si perde, le MFA esistenti vanno azzerate con
  `reset-mfa`.

Dettagli nella documentazione di progetto (§7.8).

### Test automatici

`npm test` esegue i test (accesso, conferma email, password dimenticata,
autorizzazioni, area admin) su un database **dedicato** `adhd_test`, che viene azzerato a
ogni esecuzione. Va creato una volta: `createdb adhd_test`. I test non leggono
`.env` e rifiutano database che non finiscono per `_test` o non sono locali.
Dettagli nella documentazione di progetto (§12).

### Migrazioni del database

Gli aggiornamenti dello schema sono file numerati in `server/migrations/`
(`001_init.sql`, `002_...sql`). All'avvio viene applicato ogni file mancante,
una sola volta e in ordine, dentro una transazione. Per cambiare lo schema si
**aggiunge un nuovo file**, senza modificare quelli già applicati.

## Cosa NON è ancora pronto per un vero rilascio pubblico

Questa è una base solida ma resta un MVP. Prima di farla usare a pazienti
reali, servono ancora, in ordine di importanza:

1. **Hosting**: oggi il server gira solo sul tuo computer. Per farlo usare
   da altre persone va "ospitato" su un servizio online (es. Render,
   Railway, Fly.io) con un dominio vero e HTTPS.
2. **Revisione clinica del Coach**: le risposte e soprattutto il
   riconoscimento di messaggi "di crisi" (`server/coach-engine.js`) sono un
   punto di partenza tecnico, non validato clinicamente. Chiediamo alla
   psichiatra del team di rivedere frase per frase, in particolare
   `CRISIS_RX` e `CRISIS_MSG`.
3. **Privacy e normativa**: dati di salute mentale sono "categoria
   particolare" secondo il GDPR. Prima della distribuzione reale serve una
   valutazione legale su conservazione dati, consenso informato, e
   eventuali obblighi ulteriori.
4. **Email reali**: verifica dell'email e recupero password ci sono; resta da
   configurare l'invio vero in produzione (Brevo) e da verificare che le email
   non finiscano nello spam (dominio mittente con SPF/DKIM).
5. **Backup del database**: pianificare backup regolari di PostgreSQL
   (es. `pg_dump` o i backup gestiti del servizio che lo ospita) e provare
   ogni tanto a ripristinarli.

Sono felice di continuare su uno qualsiasi di questi punti quando siete
pronti.
