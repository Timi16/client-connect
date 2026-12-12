// Runs inside the MeshCentral container, once the server is up.
// Creates the device group and a restricted service account, then prints the
// credentials the dashboard needs as one JSON line. Safe to run repeatedly.
'use strict';
const crypto = require('crypto');
const WebSocket = require('/opt/meshcentral/meshcentral/node_modules/ws');

const URL = 'ws://localhost:8080/control.ashx';
const GROUP = 'Client Connect';
const SERVICE = 'cc-service';
// manage computers | remote control | no terminal | no files | uninstall | guest sharing
const RIGHTS = 4 | 8 | 512 | 1024 | 32768 | 524288;

const b64 = (s) => Buffer.from(s).toString('base64');

function connect(user, pass) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL, { headers: { 'x-meshauth': b64(user) + ',' + b64(pass) } });
    const waiting = new Set();
    const api = {
      userinfo: null,
      close: () => ws.close(),
      // Sends a command and resolves with the first message that matches.
      ask(command, match) {
        return new Promise((ok, fail) => {
          const w = { match, ok: (m) => { clearTimeout(t); waiting.delete(w); ok(m); } };
          const t = setTimeout(() => { waiting.delete(w); fail(new Error('No reply to ' + command.action)); }, 15000);
          waiting.add(w);
          ws.send(JSON.stringify(command));
        });
      },
    };
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.action === 'close') return reject(new Error('Login refused for ' + user + ': ' + (m.msg || m.cause)));
      if (m.action === 'userinfo' && !api.userinfo) { api.userinfo = m.userinfo; resolve(api); }
      for (const w of [...waiting]) if (w.match(m)) w.ok(m);
    });
    ws.on('error', reject);
    ws.on('close', () => reject(new Error('Connection closed for ' + user)));
  });
}

const reply = (action, id) => (m) => m.action === action && m.responseid === id;

async function tokenWorks(user, pass) {
  if (!user || !pass) return false;
  try { (await connect(user, pass)).close(); return true; } catch { return false; }
}

(async () => {
  const { ADMIN_PASSWORD, TOKEN_USER, TOKEN_PASS } = process.env;
  const admin = await connect('admin', ADMIN_PASSWORD);

  const list = await admin.ask({ action: 'meshes' }, (m) => m.action === 'meshes');
  let groupId = (list.meshes || []).find((g) => g.name === GROUP && g.mtype === 2)?._id;
  if (!groupId) {
    const r = await admin.ask({ action: 'createmesh', meshname: GROUP, meshtype: 2, responseid: 'g' }, reply('createmesh', 'g'));
    if (r.result !== 'ok') throw new Error('Could not create the device group: ' + r.result);
    groupId = r.meshid;
  }

  let tokenUser = TOKEN_USER, tokenPass = TOKEN_PASS;
  if (!(await tokenWorks(tokenUser, tokenPass))) {
    const pass = crypto.randomBytes(24).toString('hex') + 'Aa1!';
    let r = await admin.ask({ action: 'adduser', username: SERVICE, pass, responseid: 'u' }, reply('adduser', 'u'));
    if (r.result !== 'ok') {
      // The account exists but its token was lost: give it a new password so we can sign in once.
      r = await admin.ask({ action: 'changeuserpass', userid: 'user//' + SERVICE, pass, hint: '', removeMultiFactor: false, responseid: 'p' }, reply('changeuserpass', 'p'));
      if (r.result !== 'ok') throw new Error('Could not prepare the service account: ' + r.result);
    }
    r = await admin.ask({ action: 'addmeshuser', meshid: groupId, userids: ['user//' + SERVICE], meshadmin: RIGHTS, responseid: 'r' }, reply('addmeshuser', 'r'));
    if (r.success === 0) throw new Error('Could not give the service account access: ' + r.result);

    const service = await connect(SERVICE, pass);
    const t = await service.ask({ action: 'createLoginToken', name: 'Client Connect dashboard', expire: 0 },
      (m) => m.action === 'createLoginToken' && m.tokenUser);
    tokenUser = t.tokenUser; tokenPass = t.tokenPass;
    service.close();
  }
  admin.close();

  console.log(JSON.stringify({ groupId, tokenUser, tokenPass }));
  process.exit(0);
})().catch((e) => { console.error('Setup failed: ' + e.message); process.exit(1); });
