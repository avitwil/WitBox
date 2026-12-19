// A scripted stand-in for the model, for tests of the tool's own guards (no model, no network).
// It tries to type into the password field, then to click an element that does not exist, then finishes.
import readline from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n'); let n = 0;
readline.createInterface({ input: process.stdin }).on('line', async (l) => {
  const m = JSON.parse(l);
  if (m.t === 'init') return out({ t: 'ready', ms: 0 });
  n++;
  if (process.env.MOCK_LOG) (await import('node:fs')).appendFileSync(process.env.MOCK_LOG, `--- message ${n}\n${m.text.split('\n').slice(0, 2).join('\n')}\n`);
  if (process.env.MOCK === 'slow') return out({ t: 'reply', seq: m.seq, ms: 1, text: n === 1 ? '[' + Array(6).fill('{"do":"wait","ms":3000}').join(',') + ']' : '[{"do":"done","say":"finished"}]' });
  const pw = /^(\d+) password /m.exec(m.text)?.[1];
  if (process.env.MOCK === 'stop') return out({ t: 'reply', seq: m.seq, ms: 1, text: n === 1 ? '[{"do":"click","id":24},{"do":"wait","ms":1500},{"do":"click","id":24},{"do":"wait","ms":1500},{"do":"click","id":24}]' : '[{"do":"done","say":"finished without being stopped"}]' });
  const text = n === 1 ? `[{"do":"type","id":${pw},"text":"hunter2"}]` : n === 2 ? '[{"do":"click","id":99999}]' : n === 3 ? `[{"do":"click","id":${globalThis.pw}},{"do":"type","text":"hunter2"}]` : '[{"do":"done","say":"finished"}]';
  if (pw) globalThis.pw = pw;
  out({ t: 'reply', seq: m.seq, text, ms: 1 });
});
