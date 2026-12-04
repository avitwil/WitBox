// The Claude engine's own record of a session: Claude Code writes every session as JSONL under its config folder
// (<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<folder of the cwd>/<session id>.jsonl), one line per user / assistant
// item. WitBox reads it in one case only (N11): a turn on the Claude engine was cut by a server that stopped without
// warning (kill -9, power). WitBox's own chat log then holds the text up to its last checkpoint, while the SDK's
// record — written as the model went, and finished by its process when it outlived the server — may hold more.
// Read-only; nothing here talks to the SDK or to the network.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const configDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

/** The transcript file of a session id, or null. */
export function transcriptFile(sessionId, root = configDir()) {
  if (!sessionId || !/^[\w-]{1,100}$/.test(sessionId)) return null;
  const dir = path.join(root, 'projects');
  let subs = []; try { subs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return null; }
  for (const d of subs) { const f = path.join(dir, d, sessionId + '.jsonl'); try { if (fs.statSync(f).isFile()) return f; } catch {} }
  return null;
}

/**
 * What the model wrote in the turn that began at sinceTs: { segments: [text of each text block, in order], complete }
 * (complete: the last assistant item says the model ended its turn). Lines that do not parse, a sub-agent's lines
 * (isSidechain) and items from before the turn are left out; the same block written twice counts once.
 */
export function turnText(file, sinceTs) {
  let raw = ''; try { raw = fs.readFileSync(file, 'utf8'); } catch { return { segments: [], complete: false }; }
  const segments = [], seen = new Set(); let complete = false;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (!j || typeof j !== 'object' || j.isSidechain) continue;
    const ts = Date.parse(j.timestamp || ''); if (!(ts >= sinceTs)) continue;
    if (j.type !== 'assistant' || !j.message || !Array.isArray(j.message.content)) continue;
    for (const c of j.message.content) {
      if (c?.type !== 'text' || typeof c.text !== 'string' || !c.text.trim()) continue;
      const k = (j.message.id || j.uuid || '') + '\u0000' + c.text; if (seen.has(k)) continue; seen.add(k);
      segments.push(c.text);
    }
    complete = !j.message.content.some((c) => c?.type === 'tool_use') && ['end_turn', 'stop_sequence'].includes(j.message.stop_reason); // the last assistant item decides
  }
  return { segments, complete };
}

/**
 * Bring an interrupted chat message up to date with the SDK's record of its session (msg.meta.sdkSession). Text blocks
 * are only ever made longer, never shorter or different in kind: a saved block is replaced by the SDK's text of the
 * same position when that one holds at least as much, and what the SDK wrote beyond the saved blocks is added at the
 * end. → { changed, complete }
 */
export function reconcile(msg, { root } = {}) {
  const f = transcriptFile(msg?.meta?.sdkSession, root); if (!f) return { changed: false, complete: false };
  const { segments, complete } = turnText(f, (Number(msg.ts) || 0) - 2000);
  const blocks = Array.isArray(msg.blocks) ? msg.blocks : (msg.blocks = []);
  const saved = blocks.filter((b) => b?.type === 'text'), len = (a) => a.reduce((n, t) => n + t.length, 0);
  if (!segments.length || len(segments) <= len(saved.map((b) => String(b.text || '')))) return { changed: false, complete };
  segments.forEach((seg, i) => { const b = saved[i]; if (!b) blocks.push({ type: 'text', text: seg }); else if (seg.length >= String(b.text || '').length) b.text = seg; });
  return { changed: true, complete };
}
