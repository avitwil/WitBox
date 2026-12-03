// The bots' own tools, defined once and independent of any model vendor. A tool is { name, description, shape, handler }:
// `shape` is a zod shape (the fields of the input object) and `handler(args)` resolves to an MCP-style result,
// { content: [{ type: 'text', text } | { type: 'image', data, mimeType }], isError? }. Every engine exposes the same list
// in its own way; the Claude engine serves it as an in-process MCP server, so the model sees mcp__<server>__<name>.
import { z } from 'zod';

// `opts.safe` marks a tool that only reads: an engine may run several such calls of one step at the same time.
export const def = (name, description, shape, handler, opts) => ({ name, description, shape, handler, ...opts });
export const txt = (t) => ({ content: [{ type: 'text', text: String(t) }] });
export const errOut = (t) => ({ content: [{ type: 'text', text: 'Error: ' + String(t) }], isError: true });
// The input schema as JSON Schema, for engines that pass tools to a model API themselves.
export const schemaOf = (t) => z.toJSONSchema(z.object(t.shape), { target: 'draft-7', io: 'input' });

// The compact tool profile for models that cannot carry the whole set (toolTier "limited"): the core tools only, each
// description cut to its opening sentences. What is dropped is the specialised part — dashboard, devices, vault,
// skill building, team management — never what a bot needs to answer, act on its computer, remember and ask.
export const CORE_TOOLS = ['pc_shell', 'computer', 'show_artifact', 'send_file', 'notify', 'recall', 'remember', 'message_bot', 'ask_approval', 'skill_run', 'seen', 'routine', 'secure_input', 'request_takeover', 'team'];
export const CORE_BUILTINS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebFetch'];
const brief = (d, n = 260) => { d = String(d || ''); if (d.length <= n) return d; const cut = d.slice(0, n), i = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf(': ')); return (i > 80 ? cut.slice(0, i + 1) : cut.replace(/\s+\S*$/, '') + '…').trim(); };
export const slim = (tools, { images = true } = {}) => tools.filter((t) => CORE_TOOLS.includes(t.name) && (images || t.name !== 'computer')).map((t) => ({ ...t, description: brief(t.description) }));
