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
  if (process.env.MOCK === 'draw') { // a house: a square, a roof and a door inside the canvas; then a drag that leaves the window, which the tool refuses
    const c = /^\d+ canvas "[^"]*" @(\d+),(\d+) (\d+)x(\d+)/m.exec(m.text); if (c) globalThis.cv = c.slice(1).map(Number);
    const [x, y] = globalThis.cv || [0, 0], P = (l) => JSON.stringify(l.map(([a, b]) => [x + a, y + b]));
    const text = n === 1 ? (globalThis.cv ? `[{"do":"drag","path":${P([[-100, 0], [100, 0], [100, 150], [-100, 150], [-100, 0]])}},{"do":"drag","path":${P([[-130, 0], [0, -110], [130, 0]])}},{"do":"drag","path":${P([[-20, 150], [-20, 80], [20, 80], [20, 150]])}}]` : '[{"do":"done","say":"no canvas in the map"}]')
      : n === 2 ? `[{"do":"drag","path":[[${x},${y}],[-500,${y}]]}]` : n === 3 ? `[{"do":"drag","path":[[${x},${y}]]}]` : '[{"do":"done","say":"finished"}]';
    return out({ t: 'reply', seq: m.seq, ms: 1, text });
  }
  const pw = /^(\d+) password /m.exec(m.text)?.[1];
  if (process.env.MOCK === 'stop') return out({ t: 'reply', seq: m.seq, ms: 1, text: n === 1 ? '[{"do":"click","id":24},{"do":"wait","ms":1500},{"do":"click","id":24},{"do":"wait","ms":1500},{"do":"click","id":24}]' : '[{"do":"done","say":"finished without being stopped"}]' });
  const text = n === 1 ? `[{"do":"type","id":${pw},"text":"hunter2"}]` : n === 2 ? '[{"do":"click","id":99999}]' : n === 3 ? `[{"do":"click","id":${globalThis.pw}},{"do":"type","text":"hunter2"}]` : '[{"do":"done","say":"finished"}]';
  if (pw) globalThis.pw = pw;
  out({ t: 'reply', seq: m.seq, text, ms: 1 });
});
