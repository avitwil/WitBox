// The model list of the Claude sign-in is brought up to date on request (server/claudemodels.mjs).  Run: node tests/claude-models.test.mjs
import os from 'node:os'; import path from 'node:path'; import fs from 'node:fs';
const DATA = process.env.WITBOX_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-cmodels-'));
process.env.WITBOX_NO_SCHEDULER = '1';
process.env.ANTHROPIC_API_KEY = 'test-key-not-real'; delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
// a state file from an earlier run: one added model switched on, one damaged entry, and a bot that runs on the added model
fs.writeFileSync(path.join(DATA, 'state.json'), JSON.stringify({ bots: [{ id: 'bot1', name: 'Dana', model: 'claude-opus-4-8', modelMode: 'manual' }], routines: [], inbox: [], devices: {}, dashboard: {}, settings: { autoModels: ['claude-haiku-5-5', 'claude-sonnet-5-5'] },
  claudeModels: { at: 5, list: [{ id: 'claude-opus-4-8', name: 'Opus 4.8', line: 'opus', tier: 3, created: Date.parse('2026-05-28'), on: true }, { id: '../etc', name: 'x', tier: 9 }, 'junk'] } }));
const { state, MODELS, BASE_MODELS } = await import('../server/store.mjs');
const C = await import('../server/claudemodels.mjs');
const aux = await import('../server/engine/aux.mjs');
let pass = 0, fail = 0; const failed = [];
async function test(name, fn) { try { await fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; failed.push(name); console.log('  ✗ ' + name + '\n      ' + e.message); } }
const eq = (a, b, what = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, what) => { if (!v) throw new Error(what); };
const ids = () => MODELS.map((m) => m.id);
const M = (id, name, line, created, extra = {}) => ({ type: 'model', id, display_name: 'Claude ' + name, line, created_at: created, lifecycle: 'active', ...extra });
const BASE = [M('claude-haiku-5-5', 'Haiku 5.5', 'haiku', '2026-10-07T18:00:00Z'), M('claude-sonnet-5-5', 'Sonnet 5.5', 'sonnet', '2026-09-28T00:00:00Z'), M('claude-opus-5-5', 'Opus 5.5', 'opus', '2026-09-21T16:24:00Z'), M('claude-fable-5-2', 'Fable 5.2', 'fable', '2026-11-09T18:30:00Z')];
const OLD = [M('claude-opus-4-8', 'Opus 4.8', 'opus', '2026-05-28T00:00:00Z'), M('claude-sonnet-5', 'Sonnet 5', 'sonnet', '2026-06-29T00:00:00Z'), M('claude-opus-4-5-20251101', 'Opus 4.5', 'opus', '2025-11-24T00:00:00Z', { lifecycle: 'deprecated' })];
const NEW = [M('claude-sonnet-5-6', 'Sonnet 5.6', 'sonnet', '2026-12-21T00:00:00Z'), M('claude-opus-5-6', 'Opus 5.6', 'opus', '2026-12-21T00:00:00Z')];
let calls = [];
const answer = (data, status = 200) => { C._test.fetch = async (url, o) => { calls.push({ url, headers: o.headers }); return { ok: status === 200, status, json: async () => ({ data, has_more: false }) }; }; };

console.log('claude models');
await test('the saved list is loaded at start: a model that was switched on is there, damaged entries are not', async () => {
  eq(ids(), ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-4-8', 'claude-opus-5-5', 'claude-fable-5-2']);
  eq(state.claudeModels.list.length, 1);
  eq(BASE_MODELS.length, 4);
});

await test('an update adds what the account offers: a newly released model switched on, an older one switched off', async () => {
  answer([...NEW, ...BASE, ...OLD, { id: 'not a model' }, M('gpt-9', 'x', '', '2027-01-01T00:00:00Z')]);
  const r = await C.refresh();
  eq(r.added.sort(), ['Opus 5.6', 'Sonnet 5', 'Sonnet 5.6'], 'added');
  eq(r.enabled.sort(), ['Opus 5.6', 'Sonnet 5.6'], 'enabled');
  eq(ids(), ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-opus-4-8', 'claude-opus-5-5', 'claude-opus-5-6', 'claude-fable-5-2']);
  ok(!ids().includes('claude-sonnet-5') && !ids().includes('claude-opus-4-5-20251101'), 'an older or deprecated model is not switched on');
  ok(!r.models.some((m) => m.id.startsWith('gpt') || m.id === 'claude-opus-4-5-20251101'), 'only usable Claude models are listed');
  eq(calls[0].headers['x-api-key'], 'test-key-not-real'); ok(calls[0].url.startsWith('https://api.anthropic.com/v1/models'), 'asked the account');
  eq(MODELS.find((m) => m.id === 'claude-opus-5-6').tier, 3); eq(MODELS.find((m) => m.id === 'claude-sonnet-5-6').tier, 2);
});

await test('nothing the owner set is touched: the bot\'s model, the automatic list, a switch that was changed', async () => {
  eq(state.bots[0].model, 'claude-opus-4-8'); eq(state.settings.autoModels, ['claude-haiku-5-5', 'claude-sonnet-5-5']);
  ok(!aux.autoPool().includes('claude-opus-5-6'), 'automatic choice does not start using a new model by itself');
  C.patch({ models: { 'claude-sonnet-5-6': { enabled: false }, 'claude-sonnet-5': { enabled: true } } });
  ok(!ids().includes('claude-sonnet-5-6') && ids().includes('claude-sonnet-5'), 'switches apply');
  answer([...NEW, ...BASE, ...OLD]); const r = await C.refresh();
  eq([r.added, r.enabled], [[], []], 'a second update adds nothing');
  ok(!ids().includes('claude-sonnet-5-6') && ids().includes('claude-sonnet-5'), 'switches survive an update');
});

await test('a failed update leaves the list as it was', async () => {
  const before = JSON.stringify([ids(), state.claudeModels]);
  for (const prep of [() => answer([], 500), () => answer([]), () => { C._test.fetch = async () => { throw new Error('network down'); }; }, () => answer([], 401)]) {
    prep(); let err = null; try { await C.refresh(); } catch (e) { err = e; }
    ok(err && err.status >= 400, 'the failure is reported'); eq(JSON.stringify([ids(), state.claudeModels]), before, 'unchanged');
  }
});

await test('a model a bot runs on cannot be switched off; one in the automatic list leaves that list', async () => {
  let err = null; try { C.patch({ models: { 'claude-opus-4-8': { enabled: false } } }); } catch (e) { err = e; }
  eq(err?.status, 409); ok(/Dana/.test(err.message), 'names the bot'); ok(ids().includes('claude-opus-4-8'), 'still on');
  state.settings.autoModels.push('claude-sonnet-5'); C.patch({ models: { 'claude-sonnet-5': { enabled: false } } });
  ok(!state.settings.autoModels.includes('claude-sonnet-5') && !ids().includes('claude-sonnet-5'), 'gone from both');
  err = null; try { C.patch({ models: { 'claude-haiku-5-5': { enabled: false } } }); } catch (e) { err = e; } eq(err?.status, 404, 'a base model has no switch');
  err = null; try { C.patch({ models: { '__proto__': { enabled: true } } }); } catch (e) { err = e; } ok(!err || err.status === 404, 'odd names are refused or ignored');
});

await test('a model the account stops listing stays while it is switched on, and is dropped when it is off', async () => {
  answer([...NEW, ...BASE]); const r = await C.refresh();
  const gone = r.models.find((m) => m.id === 'claude-opus-4-8'); ok(gone?.gone && gone.enabled, 'kept and marked'); ok(ids().includes('claude-opus-4-8'), 'still usable');
  ok(!r.models.some((m) => m.id === 'claude-sonnet-5'), 'the switched-off one is dropped');
});

await test('a model newer than the newest known one arrives switched on at a later update too', async () => {
  answer([M('claude-fable-5-3', 'Fable 5.3', 'fable', '2027-02-01T00:00:00Z'), M('claude-haiku-5-1', 'Haiku 5.1', 'haiku', '2026-07-01T00:00:00Z'), ...NEW, ...BASE]);
  const r = await C.refresh(); eq(r.enabled, ['Fable 5.3']); eq(r.added.sort(), ['Fable 5.3', 'Haiku 5.1']);
  eq(ids().at(-1), 'claude-fable-5-3'); eq(aux.tierOf('claude-fable-5-3'), 4);
});

await test('what the app is shown: the base models first, always on, then the added ones', async () => {
  const v = C.view(); eq(v.models.slice(0, 4).map((m) => [m.id, m.base, m.enabled]), BASE_MODELS.map((m) => [m.id, true, true])); ok(v.at > 5, 'when it was updated');
  ok(v.models.slice(4).every((m) => m.base === false), 'added ones are marked');
});

fs.rmSync(DATA, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed` + (failed.length ? ': ' + failed.join('; ') : ''));
process.exit(fail ? 1 : 0);
