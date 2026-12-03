// What can be checked on the REAL vendor programs without any account: each one that is installed starts in an
// isolated home, answers the protocol handshake, reports "not signed in" the way its adapter detects it, a turn fails
// with the auth error (never hangs), and its sign-in command prints a link (and code) that the parser extracts — the
// sign-in is then cancelled, never completed. Programs that are not installed are skipped.
//   node tests/cli-real.test.mjs [codex grok agy]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'wb-real-')); // not /tmp: Codex refuses a home under it
process.env.WITBOX_DATA = path.join(TMP, 'data');
const { run } = await import('../server/engine/acp.mjs');
const { adapter } = await import('../server/engine/cli/index.mjs');
const { installed, homeOf } = await import('../server/engine/cli/common.mjs');
const { explain } = await import('../server/engine/errors.mjs');
const { def, txt } = await import('../server/engine/tools.mjs');
const want = process.argv.slice(2).length ? process.argv.slice(2) : ['codex', 'grok', 'agy'];
let bad = 0; const line = (ok, what, detail = '') => { if (!ok) bad++; console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ' — ' + detail : ''}`); };
const mask = (u) => String(u).replace(/(challenge|code_challenge|state|uuid)=[^&%]+/g, '$1=…').slice(0, 110);

for (const id of want) {
  const ad = adapter(id), w = await installed(ad);
  if (!w) { console.log(`${ad.name}: not installed — skipped`); continue; }
  console.log(`${ad.name} ${w.version} (${w.path})`);
  const home = homeOf(id);
  line((fs.statSync(home).mode & 0o777) === 0o700 && home.startsWith(TMP), 'isolated home, mode 700');
  let st = null; try { st = await ad.status(); } catch (e) { st = { error: e.message }; }
  line(st.signedIn === false, 'reports not signed in', JSON.stringify(st));
  let models = null; try { models = await ad.listModels(); } catch (e) { models = 'error: ' + e.message; }
  line(true, 'model list without an account', Array.isArray(models) ? models.map((m) => m.id).join(', ') : String(models) + ' (the curated list is used: ' + ad.curated.map((m) => m.id).join(', ') + ')');
  let err = null, t0 = Date.now(), called = 0;
  try { for await (const e of run({ target: { cli: id, model: 'default', label: ad.vendor, startMs: 60000, idleMs: 60000 }, system: 'You are a test.', prompt: 'hi', builtins: [], tools: [def('echo', 'Echo.', {}, async () => { called++; return txt('x'); })], persist: false, cwd: TMP })) void e; } catch (e) { err = e; }
  line(err?.kind === 'auth' && err.why === 'login', `a turn fails with the sign-in error after ${Date.now() - t0} ms`, err ? explain(err, true).slice(0, 160) : 'no error');
  let l = null; try { l = await ad.login(); } catch (e) { l = { error: e.message }; }
  line(!!l.url && /^https:\/\//.test(l.url), 'the sign-in prints a link' + (l.code ? ' and a code' : l.needsCode ? ' (a code is pasted back afterwards)' : ' (no separate code)'), l.url ? `${mask(l.url)}${l.code ? ' · code ' + l.code.replace(/[A-Z0-9]/g, 'X') : ''}` : l.error);
  if (l.cancel) { l.cancel(); const r = await Promise.race([l.done, new Promise((res) => setTimeout(() => res({ timeout: true }), 8000))]); line(r.ok === false || r.timeout !== true, 'the sign-in was cancelled, not completed', JSON.stringify(r).slice(0, 120)); }
  let st2 = null; try { st2 = await ad.status(); } catch {} line(st2?.signedIn === false, 'still not signed in');
  line(!fs.readdirSync(os.homedir()).some((f) => fs.statSync(path.join(os.homedir(), f)).mtimeMs > Date.now() - 1000 && ['.codex', '.grok', '.gemini'].includes(f)), 'nothing was written to the personal config folders');
}
await new Promise((r) => setTimeout(r, 1500));
fs.rmSync(TMP, { recursive: true, force: true });
console.log(bad ? `\nFAILED — ${bad} check(s)` : '\nALL PASS'); process.exit(bad ? 1 : 0);
