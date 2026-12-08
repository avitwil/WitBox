// Automatic choice by what each model is good at (server/model-skills.mjs).  Run: node tests/model-skills.test.mjs
import os from 'node:os'; import path from 'node:path'; import fs from 'node:fs';
process.env.WITBOX_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-skills-'));
const { rate, pick, ranked, versionOf, bare, KINDS } = await import('../server/model-skills.mjs');
const { state } = await import('../server/store.mjs');
let pass = 0, fail = 0; const failed = [];
function test(name, fn) { try { fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; failed.push(name); console.log('  ✗ ' + name + '\n      ' + e.message); } }
const eq = (a, b, what = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, what) => { if (!v) throw new Error(what); };

const DESC = { 'p:c:gpt-6.2-sol': 'Fast, go-to model for coding and everyday work.', 'p:c:gpt-6.2-astra': 'Our most capable model for complex coding and professional work.', 'p:c:gpt-6.1-terra': 'Efficient model that excels at visual understanding and computer use.', 'p:c:gpt-6-luna': 'Fast and affordable model for easier tasks.' };
const CLAUDE = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'];
const POOL = [...CLAUDE, ...Object.keys(DESC), 'p:g:grok-4.7', 'p:a:gemini-4-neon', 'p:a:gemini-4-hydrogen'];
const meta = (id) => ({ desc: DESC[id] || '', connectors: CLAUDE.includes(id) });
const choose = (kind, complexity, extra = {}) => pick(extra.pool || POOL, { kind, complexity, meta, ...extra })?.id;

test('every model has a rating of every kind, within range', () => { for (const id of [...POOL, 'p:x:something-new', 'local:llama']) { const r = rate(id, meta(id).desc); ok(r.level >= 1 && r.level <= 4, id + ' level'); for (const k of KINDS) ok(r[k] >= 1 && r[k] <= 5, id + ' ' + k); } });
test("the provider's own words move the rating", () => {
  ok(rate('p:c:gpt-6.1-terra', DESC['p:c:gpt-6.1-terra']).vision === 5 && rate('p:c:gpt-6.1-terra', DESC['p:c:gpt-6.1-terra']).computer === 5, 'terra: vision and computer use');
  eq(rate('p:c:gpt-6.2-astra', DESC['p:c:gpt-6.2-astra']).level, 4, 'the most capable:'); eq(rate('p:c:gpt-6-luna', DESC['p:c:gpt-6-luna']).level, 1, 'fast and affordable:');
  ok(rate('p:x:new-model', 'Our most capable model for complex work').level === 4, 'an unknown family is read from its description');
  ok(rate('p:c:gpt-6-sol', 'Legacy model for coding').code < rate('p:c:gpt-6.2-sol', DESC['p:c:gpt-6.2-sol']).code, 'a legacy model ranks under the current one');
});
test('a trivial request goes to a small, quick model', () => { const id = choose('chat', 1); ok(rate(id, meta(id).desc).level === 1, id); });
test('a hard request goes only to a model strong enough for it', () => { for (const k of KINDS) { const id = choose(k, 4); ok(rate(id, meta(id).desc).level >= 4, k + ' → ' + id); } for (const k of KINDS) { const id = choose(k, 3); ok(rate(id, meta(id).desc).level >= 3, k + ' → ' + id); } });
test('the kind of work decides between models of enough strength', () => {
  eq(choose('vision', 2), 'p:c:gpt-6.1-terra', 'pictures, an ordinary task:'); eq(choose('video', 3), 'p:a:gemini-4-neon', 'video:'); eq(choose('research', 3), 'p:g:grok-4.7', 'research:');
  eq(choose('code', 3), 'claude-opus-5-5', 'hard code (the less costly of the best):'); eq(choose('code', 4), 'p:c:gpt-6.2-astra', 'the hardest code:'); eq(choose('design', 3), 'p:a:gemini-4-neon', 'design:');
});
test("a request for the user's connected accounts stays with a model that reaches them", () => { for (const k of ['writing', 'video', 'research']) ok(CLAUDE.includes(choose(k, 3, { needConnectors: true })), k); eq(choose('video', 3, { needConnectors: true, pool: POOL.filter((x) => !CLAUDE.includes(x)) }), 'p:a:gemini-4-neon', 'with no such model the best one is still chosen:'); });
test('when no model is as strong as the request, the strongest there is takes it', () => { eq(choose('code', 4, { pool: ['claude-haiku-5-5', 'claude-sonnet-5-5'] }), 'claude-sonnet-5-5'); eq(pick([], {}), null); });
test("the owner's own numbers win", () => { state.settings.modelSkills = { 'claude-haiku-5-5': { video: 5, level: 3 } }; eq(choose('video', 3, { pool: CLAUDE }), 'claude-haiku-5-5'); state.settings.modelSkills = {}; ok(choose('video', 3, { pool: CLAUDE }) !== 'claude-haiku-5-5', 'and are gone when removed'); });
test('between equal models the newer one', () => { eq(versionOf('p:c:gpt-6.2-sol'), 6.2); eq(versionOf('claude-opus-5-5'), 5.5); eq(bare('p:abc:GPT-6'), 'gpt-6'); eq(pick(['p:c:gpt-6-sol', 'p:c:gpt-6.2-sol'], { kind: 'writing', complexity: 2 }).id, 'p:c:gpt-6.2-sol'); });
// ---- where the ratings come from (server/model-ratings.mjs)
const R = await import('../server/model-ratings.mjs');
test('a model goes by one name on the leaderboard and here', () => { for (const [a, b] of [['GPT-6.2 Astra (Max)', 'p:c:gpt-6.2-astra'], ['Claude Opus 5.5 (High)', 'claude-opus-5-5'], ['Gemini 4 Neon (xHigh)', 'p:a:gemini-4-neon'], ['kling-4.0-20261103', 'kling-4.0']]) eq(R.norm(a), R.norm(b), a + ':'); ok(R.norm('GPT-6.2 Sol') !== R.norm('GPT-6.2 Astra'), 'two models stay two'); });
test('a place in the table becomes a score: the best is 5, variants of one model count once, the middle is low', () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ model_name: 'M' + i, rating: 1500 - i * 3 })); rows.push({ model_name: 'M0 (Max)', rating: 1600 }, { model_name: 'M0 (Low)', rating: 900 });
  const sc = R.scores(rows, 'rating'); eq(sc.m0, 5); eq(Object.keys(sc).length, 101); ok(sc.m10 > 3.8 && sc.m10 < 4.1 && sc.m50 === 1.5 && sc.m100 === 1, JSON.stringify([sc.m10, sc.m50, sc.m100]));
});
let asked = [];
const fake = async (u) => { asked.push(u); const cfg = /config=(\w+)/.exec(u)[1], off = Number(/offset=(\d+)/.exec(u)[1]); if (cfg === 'search') return { ok: false, status: 503, json: async () => ({}) };
  const all = [['Claude Opus 5.5 (High)', 1500], ['GPT-6.2 Sol', 1490], ['Gemini 4 Neon', 1480], ...Array.from({ length: 150 }, (_, i) => ['Old ' + i, 1400 - i])].map(([model_name, v]) => ({ row: { model_name, rating: v, index_score: v } }));
  return { ok: true, status: 200, json: async () => ({ num_rows_total: all.length, rows: all.slice(off, off + 100) }) }; };
await (async () => { R._test.reset(); const r = await R.fetchWeb({ fetcher: fake });
  test('the leaderboards are fetched page by page; a table that fails keeps the others', () => { ok(!r.ok && /search/.test(r.error), 'the failure is said'); ok(r.kinds.code === 153 && r.kinds.computer === 153 && r.kinds.research === undefined, JSON.stringify(r.kinds)); ok(asked.some((u) => /offset=100/.test(u)), 'the second page was asked for'); ok(asked.every((u) => u.startsWith('https://datasets-server.huggingface.co/filter?dataset=lmarena-ai%2Fleaderboard-dataset&')), 'only the public table is read'); });
  test('a model found on the leaderboard takes its score from there; the rest stays an estimate; the owner still wins', () => {
    const x = rate('claude-opus-5-5', '', true); eq(x.code, 5); eq(x.src.code, 'web'); eq(x.src.video, 'estimate'); eq(x.src.research, 'estimate');
    eq(rate('p:z:never-heard-of', '', true).src.code, 'estimate');
    state.settings.modelSkills = { 'claude-opus-5-5': { code: 2 } }; const y = rate('claude-opus-5-5', '', true); eq(y.code, 2); eq(y.src.code, 'owner'); state.settings.modelSkills = {};
  });
  test('speed is measured here, once, and forgotten with a model that is gone', () => { eq(R.speedOf(5000), 5); eq(R.speedOf(20000), 3); eq(R.speedOf(90000), 1); R.setMeasured('p:c:gpt-6.2-sol', { ms: 20000, tools: 'full' }); const x = rate('p:c:gpt-6.2-sol', '', true); eq(x.speed, 3); eq(x.src.speed, 'measured'); eq(R.forget(['p:c:gpt-6.2-sol', 'p:c:other']), 1); eq(rate('p:c:gpt-6.2-sol', '', true).src.speed, 'estimate'); });
  test('once a week: nothing is fetched again before a week has passed', async () => { asked = []; eq(await R.weekly({ fetcher: fake }), null); eq(asked.length, 0); });
  R._test.reset();
})();
await test('ranked: the first is the choice of pick(), then the rest of the pool, each once', () => { for (const [k, c] of [['code', 3], ['chat', 1], ['writing', 2]]) { const r = ranked([...POOL, POOL[0]], { kind: k, complexity: c, meta }); eq(r[0], choose(k, c)); eq(r.length, new Set(POOL).size); eq(new Set(r).size, r.length); } });
console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} — ${pass}/${pass + fail}` + (fail ? '\n  ' + failed.join('\n  ') : '')); process.exit(fail ? 1 : 0);
