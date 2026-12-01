// Posts your signals into a WhatsApp group. Runs on a server that stays on (not on Cloudflare).
// Settings (environment): RELAY_SECRET, GROUP_NAME, PORT (default 3000)
import http from 'node:http';
import makeWASocket, { useMultiFileAuthState, fetchLatestBaileysVersion, fetchLatestWaWebVersion, DisconnectReason } from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import pino from 'pino';

const SECRET = process.env.RELAY_SECRET || '';
const GROUP_NAME = (process.env.GROUP_NAME || '').trim().toLowerCase();
const PORT = Number(process.env.PORT || 3000);
// Link with a code instead of a QR: set PAIR_PHONE to the spare number with the country code, digits only (e.g. 2547XXXXXXXX)
const PAIR_PHONE = (process.env.PAIR_PHONE || '').replace(/\D/g, '');
if (!SECRET || !GROUP_NAME) { console.error('Set RELAY_SECRET and GROUP_NAME first.'); process.exit(1); }

let sock = null;
let ready = false;
let groupId = null;
let pairAsked = false;

async function findGroup() {
  const all = await sock.groupFetchAllParticipating();
  const hit = Object.values(all).find(g => (g.subject || '').trim().toLowerCase() === GROUP_NAME);
  groupId = hit ? hit.id : null;
  console.log(groupId ? `Group found: ${hit.subject}` : `Group "${process.env.GROUP_NAME}" not found. Check the name.`);
}

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  // WhatsApp refuses old versions (error 405). The live version comes from web.whatsapp.com; the list kept by the library can be out of date.
  let version;
  try {
    const live = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10000) });
    if (!live.isLatest || !Array.isArray(live.version)) throw new Error(live.error?.message || 'no live version');
    version = live.version;
    console.log('WhatsApp version (live)', version.join('.'));
  } catch (e) {
    console.log('Could not read the live WhatsApp version (' + e.message + '), using the library list');
    try { ({ version } = await fetchLatestBaileysVersion()); console.log('WhatsApp version (list)', version.join('.')); } catch (e2) { /* library default */ }
  }
  console.log('Connecting to WhatsApp...');
  sock = makeWASocket({ version, auth: state, logger: pino({ level: 'silent' }), browser: ['EPM Signals', 'Chrome', '1.0'] });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr && PAIR_PHONE && !sock.authState.creds.registered) {
      if (!pairAsked) {
        pairAsked = true;
        try {
          const raw = await sock.requestPairingCode(PAIR_PHONE);
          const code = String(raw).replace(/(.{4})(?=.)/, '$1-');
          console.log('');
          console.log('PAIRING CODE:  ' + code);
          console.log('On the phone: WhatsApp > Linked devices > Link a device > "Link with phone number instead" > type the code.');
          console.log('');
        } catch (e) { console.log('Could not get a pairing code:', e.message); pairAsked = false; }
      }
    } else if (qr) { console.log('Scan this with WhatsApp > Linked devices > Link a device:'); qrcode.generate(qr, { small: true }); }
    if (connection === 'open') { ready = true; console.log('WhatsApp connected'); await findGroup().catch(e => console.error(e.message)); }
    if (connection === 'close') {
      ready = false;
      pairAsked = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log('Connection closed. Code:', code, '-', lastDisconnect?.error?.message || 'no message');
      if (code === DisconnectReason.loggedOut) { console.log('Logged out. Delete the "auth" folder and start again.'); process.exit(1); }
      setTimeout(connect, 3000);
    }
  });
}

http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') { res.end(ready ? 'ok' : 'not connected'); return; }
  if (req.method !== 'POST' || req.url !== '/send') { res.statusCode = 404; res.end(); return; }
  if (req.headers['x-relay-secret'] !== SECRET) { res.statusCode = 401; res.end(); return; }
  let body = '';
  req.on('data', c => { body += c; if (body.length > 8e6) req.destroy(); });
  req.on('end', async () => {
    try {
      const { text, image } = JSON.parse(body || '{}');
      if (!ready) throw new Error('WhatsApp not connected');
      if (!groupId) await findGroup();
      if (!groupId) throw new Error('group not found');
      if (image) await sock.sendMessage(groupId, { image: Buffer.from(image, 'base64'), caption: text || '' });
      else await sock.sendMessage(groupId, { text: text || '' });
      res.end('sent');
    } catch (e) { res.statusCode = 500; res.end(e.message); }
  });
}).listen(PORT, () => console.log('Relay listening on', PORT));

connect();
