// Offline checks of the rules behind the bots' own browser and connectors (no model, no computer):
// which page a saved login may be typed into, what a connector manifest must hold, and which command a call runs.
//   WITBOX_DATA=<an empty folder> node tests/connectors.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
process.env.WITBOX_DATA ||= fs.mkdtempSync(path.join(os.tmpdir(), 'wb-conn-'));
process.env.PC_BACKEND ||= 'containers'; // nothing is started; this only keeps the test away from a real shared machine
const { siteMatch, siteOf, siteFor, plainFor } = await import('../server/browser.mjs');
const { checkManifest } = await import('../server/skills.mjs');
const { command, keyOf } = await import('../server/connectors.mjs');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('  ok   ' + name); };

ok('a saved login is typed only into its own site', () => {
  const M = (site, url) => siteMatch(site, url);
  assert.equal(M('example.com', 'https://example.com/login'), 'match');
  assert.equal(M('example.com', 'https://accounts.example.com/'), 'match');
  assert.equal(M('https://www.example.com/login', 'https://example.com/'), 'match');
  assert.equal(M('example.com', 'https://example.com.evil.io/'), 'mismatch');
  assert.equal(M('example.com', 'https://examp1e.com/'), 'mismatch');
  assert.equal(M('example.com', 'https://notexample.com/'), 'mismatch');
  assert.equal(M('accounts.example.com', 'https://example.com/'), 'mismatch');
  assert.equal(M('example.com', 'http://example.com/'), 'mismatch'); // not over plain http unless the saved site says so
  assert.equal(M('http://shop.test:8123', 'http://shop.test:8123/login'), 'match');
  assert.equal(M('http://shop.test:8123', 'http://shop.test:9000/login'), 'mismatch');
  for (const vague of ['My bank', '', 'com', 'co.il', 'github.io']) assert.equal(M(vague, 'https://x.github.io/'), 'unknown');
  assert.equal(siteOf('WWW.Example.com').host, 'example.com');
  assert.equal(siteFor('https://www.example.com/a?b'), 'example.com'); assert.equal(siteFor('http://shop.test:8123/x'), 'http://shop.test:8123');
  assert.equal(plainFor('https://accounts.google.com/'), true); assert.equal(plainFor('https://google.com.evil.io/'), false);
});
const GOOD = { service: 'acme', title: 'Acme', domains: ['acme.example'], auth: 'browser', commands: [{ name: 'orders', summary: 'x', mode: 'read' }, { name: 'order add', summary: 'y', mode: 'write' }, { name: 'selftest', mode: 'read' }] };
ok('a connector manifest is checked', () => {
  const m = checkManifest(GOOD);
  assert.deepEqual(m.commands.map((c) => c.name + ':' + c.mode), ['orders:read', 'order add:write']);
  for (const bad of [{ ...GOOD, service: 'Acme Shop' }, { ...GOOD, auth: 'magic' }, { ...GOOD, domains: [] }, { ...GOOD, commands: [] }, { ...GOOD, commands: [{ name: 'orders' }] }, { ...GOOD, commands: [{ name: 'rm -rf', mode: 'read' }] }, { ...GOOD, login_url: 'https://evil.example/login' }, null, []]) assert.throws(() => checkManifest(bad), /connector\.json/);
  assert.equal(checkManifest({ ...GOOD, login_url: 'https://app.acme.example/login' }).login_url, 'https://app.acme.example/login');
  assert.equal(keyOf(m.service), 'own_acme');
});
ok('a call runs a declared command or nothing', () => {
  const c = checkManifest(GOOD);
  assert.equal(command(c, ['orders', '--max', '3']).cmd.mode, 'read');
  assert.equal(command(c, ['order', 'add', 'Lamp', '9']).cmd.mode, 'write'); assert.deepEqual(command(c, ['order', 'add', 'Lamp', '9']).rest, ['Lamp', '9']);
  assert.equal(command(c, ['order add', 'Lamp']).cmd.name, 'order add');
  assert.equal(command(c, ['auth', 'status', '--json']).cmd.mode, 'read'); assert.equal(command(c, ['selftest']).cmd.name, 'selftest');
  assert.equal(command(c, ['--exec', 'rm']), null); assert.equal(command(c, ['order']), null); assert.equal(command(c, []), null);
});
ok('a command that sends, changes or deletes cannot be declared read (AT-03)', () => {
  const M = (cmds) => checkManifest({ ...GOOD, commands: cmds });
  for (const name of ['send', 'mark read', 'messages delete', 'draft create', 'reply', 'upload_file']) assert.throws(() => M([{ name, mode: 'read' }]), /must be "write"/, name);
  for (const name of ['get post', 'list drafts', 'orders', 'search mail', 'show settings', 'inbox']) assert.equal(M([{ name, mode: 'read' }]).commands[0].mode, 'read', name);
  assert.equal(M([{ name: 'send', mode: 'write' }]).commands[0].mode, 'write');
});
console.log(`\nALL PASS — ${n}/${n}`);
process.exit(0);
