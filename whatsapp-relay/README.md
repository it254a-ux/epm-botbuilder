# WhatsApp relay (unofficial)

Posts every signal into your WhatsApp group. Use a spare WhatsApp number (it can be banned).
Needs a server that stays on (VPS with Node 20+).

1. Upload this folder to the server, then: `npm install`
2. Start it: `RELAY_SECRET=pick-a-long-password GROUP_NAME="Exact group name" node index.js`
3. Scan the QR code with the spare number: WhatsApp > Linked devices > Link a device.
   The spare number must be a member of the group.
4. In Cloudflare add: `WA_RELAY_URL` = `http://SERVER-IP:3000` and `WA_RELAY_SECRET` = the same password.
5. Keep it running: `npm i -g pm2 && pm2 start index.js --name wa-relay && pm2 save`
