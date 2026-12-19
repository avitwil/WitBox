// WitBox Live — the bridge to the deciding model. Text in, text out: this file has no way to send an image.
// It keeps one model session open (opened and warmed up before the first task, so the first action is not a cold
// start). Used when the tool runs on its own (developer use): it talks to the command-line
// engine of a WitBox server's files on this machine. From WitBox, the server's /ws/live channel does this (server/live.mjs).
//   stdin : {"t":"init","system":"…","model":"codex:gpt-6.1-terra:low","server":"/path/to/server"} then {"t":"user","seq":N,"text":"…"}
//   stdout: {"t":"ready","ms":N} · {"t":"reply","seq":N,"text":"…","ms":N} · {"t":"error","text":"…"}
import readline from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
let session = null; const waiting = []; let warm = null;

async function start({ system, model, server }) {
  const { run } = await import(server + '/engine/acp.mjs');
  const [cli, id, effort] = String(model).split(':');
  session = run({ target: { cli, model: id, label: cli, startMs: 90000, idleMs: 120000 }, system, promptStream: true, builtins: [], tools: [], ...(effort ? { effort } : {}) });
  warm = Date.now(); session.push('Warm-up, no task yet. Reply with exactly: [{"do":"wait","ms":0}]');
  (async () => {
    try {
      for await (const e of session) {
        if (e.type !== 'result') continue;
        if (warm) { out({ t: 'ready', ms: Date.now() - warm }); warm = null; continue; }
        const w = waiting.shift(); if (w) out({ t: 'reply', seq: w.seq, text: String(e.text || '').trim(), ms: Date.now() - w.at });
      }
    } catch (e) { out({ t: 'error', text: String(e?.message || e).slice(0, 300) }); }
    process.exit(0);
  })();
}
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  let m; try { m = JSON.parse(l); } catch { return; }
  if (m.t === 'init') start(m).catch((e) => { out({ t: 'error', text: String(e?.message || e).slice(0, 300) }); process.exit(1); });
  else if (m.t === 'user' && session) { waiting.push({ seq: m.seq, at: Date.now() }); session.push(m.text); }
}).on('close', () => { try { session?.end(); } catch {} setTimeout(() => process.exit(0), 300); });
