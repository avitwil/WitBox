// Internal errors that must not take the server down. A timer callback, an event handler or a stray exception is
// logged — once per distinct fault, with its stack — and counted; the server keeps serving, and the app can say
// "the server recovered from N internal errors — see the log" (state.server.faults). What stays fatal: an error while
// the server is still starting, and a storm of faults (something is badly wrong: let the service manager restart us).
export const faults = { count: 0, last: null };
export const hooks = { fault: null }; // bugs.mjs records each fault as an incident (set there; nothing here depends on it)
const seen = new Set(), recent = [];
let started = false;
export const markStarted = () => { started = true; };

export function report(where, e) {
  const message = String(e?.message || e).slice(0, 300), key = where + '|' + message;
  faults.count++; faults.last = { where, message, at: Date.now() };
  try { hooks.fault?.(where, message); } catch {}
  if (!seen.has(key)) { if (seen.size > 200) seen.clear(); seen.add(key); console.error(`[internal error] ${where}: ${e?.stack || message}`); }
  const now = Date.now(); recent.push(now); while (recent.length && now - recent[0] > 60000) recent.shift();
  if (recent.length > 200) { console.error('[fatal] more than 200 internal errors in a minute; exiting so the service manager can restart the server'); process.exit(1); }
}
/** fn wrapped so that neither a throw nor a rejected promise leaves it: for setInterval/setTimeout callbacks and event handlers. */
export const guard = (where, fn) => (...a) => { try { const r = fn(...a); return r && typeof r.then === 'function' ? r.catch((e) => { report(where, e); }) : r; } catch (e) { report(where, e); } };

export function install() {
  process.on('uncaughtException', (e) => {
    if (!started) { console.error('[fatal] the server could not start:', e?.stack || e); process.exit(1); }
    report('uncaught exception', e);
  });
  process.on('unhandledRejection', (e) => report('unhandled rejection', e));
}
