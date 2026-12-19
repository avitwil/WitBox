// A stand-in for the WitBox server's /ws/live, for checks of the tool alone (no model, no account):
// it starts a session as soon as the tool connects and answers each message with the next scripted reply.
//   node mock-server.mjs PORT '[[{"do":"type","text":"hi"}],[{"do":"done","say":"ok"}]]'
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../server/', import.meta.url));
const { WebSocketServer } = require('ws');
const port = Number(process.argv[2] || 8899), script = JSON.parse(process.argv[3] || '[[{"do":"done","say":"ok"}]]');
// the speech models are handed out the way the real server does it (GET /api/live/tool?os=windows&part=NAME), from MODELS
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const web = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), f = path.join(process.env.MODELS || '/nonexistent', path.basename(u.searchParams.get('part') || 'none'));
  if (u.pathname !== '/api/live/tool' || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  console.log('download:', path.basename(f)); res.writeHead(200, { 'content-length': fs.statSync(f).size }); fs.createReadStream(f).pipe(res);
}).listen(port);
const wss = new WebSocketServer({ server: web, path: '/ws/live' });
wss.on('connection', (ws, req) => {
  console.log('tool connected', req.url);
  let i = 0;
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.t === 'init') ws.send(JSON.stringify({ t: 'ready', gen: m.gen, ms: 1 }));
    else if (m.t === 'user') { console.log('user:', m.text.slice(0, 700)); ws.send(JSON.stringify({ t: 'reply', gen: m.gen, seq: m.seq, text: JSON.stringify(script[Math.min(i++, script.length - 1)]), ms: 1 })); }
    else console.log(m.t + ':', JSON.stringify(m).slice(0, 300));
  });
  ws.on('close', () => console.log('tool gone'));
  setTimeout(() => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'start', sid: 'test', bot: { id: 'b', name: 'בוט בדיקה' }, model: 'mock', models: [{ id: 'mock', name: 'Mock' }], lang: 'he' })), Number(process.env.START_AFTER || 500));
});
console.log('mock /ws/live on', port);
