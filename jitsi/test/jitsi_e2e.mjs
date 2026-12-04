// End-to-end check of our Jitsi for Rocket.Chat calls: two headless participants join one room with the same
// link shape the Rocket.Chat Jitsi app builds (JWT + #config... hash), then:
//   1) caller's mic / camera right after join (expect: mic on, camera off, whatever the link asks),
//   2) callee hangs up -> the caller's conference ends (mod_muc_auto_end_alone).
// Run on jitsirocket (see docs/jitsi-calls.md, "Проверка звонка тест-клиентом"); `docker run` needs root, which is
// `sudo -S -p '' -k bash -s` with the password on the first stdin line (react has no NOPASSWD):
//   MIC=true|false|none  - what the link asks for the mic (none: no startWithAudioMuted key)
//   CAM=on|off           - what the link asks for the camera
//   CUSTOM_CONFIG=/t/x.js - optional: serve the room page with this file appended to config.js
//                           (try a new custom-config.js before putting it on the server)
import crypto from 'node:crypto';
import fs from 'node:fs';
import { chromium } from 'playwright';

const SECRET = process.env.JWT_SECRET;
const DOMAIN = process.env.JITSI_DOMAIN || 'rocket-call.swgaming.dev';
const room = 'rocketchattest' + Date.now();
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

function token(name, moderator) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: 'rocketchat', sub: DOMAIN, iat: now, nbf: now, exp: now + 3600, aud: 'RocketChat', room,
    context: { user: { name, email: `${name}@test.local` } }, ...(moderator ? { moderator: true } : {}) };
  const unsigned = `${b64({ typ: 'JWT', alg: 'HS256' })}.${b64(payload)}`;
  return `${unsigned}.${crypto.createHmac('sha256', SECRET).update(unsigned).digest('base64url')}`;
}

const mic = process.env.MIC === 'none' ? undefined : process.env.MIC !== 'false';
const hash = [
  ...(mic === undefined ? [] : [`config.startWithAudioMuted=${mic ? 'false' : 'true'}`]),
  `config.startWithVideoMuted=${process.env.CAM === 'on' ? 'false' : 'true'}`,
  'config.prejoinPageEnabled=false', 'config.prejoinConfig.enabled=false',
].join('&');
const url = (name, moderator) => `https://${DOMAIN}/${room}?jwt=${token(name, moderator)}#${hash}`;

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const ctxA = await browser.newContext({ permissions: ['microphone', 'camera'] });
const ctxB = await browser.newContext({ permissions: ['microphone', 'camera'] });
const A = await ctxA.newPage(), B = await ctxB.newPage();

if (process.env.CUSTOM_CONFIG) {
  const custom = fs.readFileSync(process.env.CUSTOM_CONFIG, 'utf8');
  for (const pg of [A, B]) await pg.route((u) => u.pathname === '/' + room, async (route) => {
    const r = await route.fetch();
    const body = await r.text();
    const end = body.indexOf('</script>', body.indexOf('config.hosts'));  // end of the inline config.js
    if (end < 0) throw new Error('inline config.js not found in the room page');
    await route.fulfill({ response: r, body: body.slice(0, end) + '\n' + custom + '\n' + body.slice(end) });
  });
}

const state = (p) => p.evaluate(() => {
  try {  // APP.conference getters throw until the conference object exists
    const c = window.APP && window.APP.conference;
    if (!c || !c.isJoined()) return { joined: false };
    const st = APP.store.getState();
    const local = (st['features/base/tracks'] || []).filter((t) => t.local);
    return {
      joined: true, members: c.membersCount,
      mic: local.some((t) => t.mediaType === 'audio' && !t.muted) ? 'on' : 'off',
      camera: local.some((t) => t.mediaType === 'video' && !t.muted) ? 'on' : 'off',
      disableInitialGUM: !!st['features/base/config'].disableInitialGUM,
      prejoin: !!(st['features/base/config'].prejoinConfig || {}).enabled,
    };
  } catch (e) { return { joined: false, error: String(e) }; }
});
const waitFor = async (p, pred, ms) => {
  const t = Date.now(); let s;
  while (Date.now() - t < ms) { s = await state(p); if (pred(s)) return s; await p.waitForTimeout(500); }
  return s;
};

console.log(`room ${room}, link asks: mic=${mic === undefined ? 'default' : mic}, camera=${process.env.CAM === 'on'}`);
await A.goto(url('caller', true));
console.log('caller joined     :', JSON.stringify(await waitFor(A, (s) => s.joined, 30000)));
await B.goto(url('callee', false));
await waitFor(B, (s) => s.joined, 30000);
const both = await waitFor(A, (s) => s.members >= 2, 15000);
await A.waitForTimeout(2000);  // let the initial tracks settle
console.log('caller with callee:', JSON.stringify(await state(A)));
await B.evaluate(() => APP.conference.hangup(false));
const t0 = Date.now();
const after = await waitFor(A, (s) => !s.joined, 15000);
console.log(`callee hung up    : caller joined=${after.joined} after ${Date.now() - t0} ms (expect false: auto-end)`);
await browser.close();
process.exit(both.members >= 2 && !after.joined ? 0 : 1);
