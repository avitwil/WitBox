// The bots' own tools, defined once and independent of any model vendor. A tool is { name, description, shape, handler }:
// `shape` is a zod shape (the fields of the input object) and `handler(args)` resolves to an MCP-style result,
// { content: [{ type: 'text', text } | { type: 'image', data, mimeType }], isError? }. Every engine exposes the same list
// in its own way; the Claude engine serves it as an in-process MCP server, so the model sees mcp__<server>__<name>.
import { z } from 'zod';
import { builtins as makeBuiltins, checkArgs } from './builtins.mjs';
import { untrusted } from './untrusted.mjs';
export { untrusted };

// `opts.safe` marks a tool that only reads: an engine may run several such calls of one step at the same time.
export const def = (name, description, shape, handler, opts) => ({ name, description, shape, handler, ...opts });
export const txt = (t) => ({ content: [{ type: 'text', text: String(t) }] });
export const errOut = (t) => ({ content: [{ type: 'text', text: 'Error: ' + String(t) }], isError: true });
// The input schema as JSON Schema, for engines that pass tools to a model API themselves.
export const schemaOf = (t) => z.toJSONSchema(z.object(t.shape), { target: 'draft-7', io: 'input' });
// The other way: the JSON Schema subset of builtins.mjs as a zod shape (for an engine that wants zod, the Claude SDK).
const zodOf = (s) => {
  let z0 = s.type === 'string' ? (s.enum ? z.enum(s.enum) : z.string()) : s.type === 'number' ? z.number() : s.type === 'boolean' ? z.boolean() : s.type === 'array' ? z.array(s.items ? zodOf(s.items) : z.any()) : s.type === 'object' ? z.object(shapeOf(s)) : z.any();
  return s.description ? z0.describe(s.description) : z0;
};
export const shapeOf = (schema) => Object.fromEntries(Object.entries(schema?.properties || {}).map(([k, v]) => [k, (schema.required || []).includes(k) ? zodOf(v) : zodOf(v).optional()]));
/** The file tools of builtins.mjs as registry entries of the bot's own tool server, run through toolset().call. */
export function fileTools(spec, names) {
  const ts = toolset({ cwd: spec.cwd, builtins: names, tools: [], gate: spec.gate, redact: spec.redact });
  return [...ts.tools.values()].map((t) => def(t.name, t.description, shapeOf(t.schema), async (args) => { const r = await ts.call(t.name, args); return { content: r.content, ...(r.isError ? { isError: true } : {}) }; }));
}

// The compact tool profile for models that cannot carry the whole set (toolTier "limited"): the core tools only, each
// description cut to its opening sentences. What is dropped is the specialised part — dashboard, devices, vault,
// skill building, team management — never what a bot needs to answer, act on its computer, remember and ask.
export const CORE_TOOLS = ['pc_shell', 'computer', 'browser', 'show_artifact', 'send_file', 'notify', 'recall', 'remember', 'message_bot', 'ask_approval', 'skill_run', 'seen', 'routine', 'secure_input', 'request_takeover', 'team'];
export const CORE_BUILTINS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebFetch'];
const brief = (d, n = 260) => { d = String(d || ''); if (d.length <= n) return d; const cut = d.slice(0, n), i = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf(': ')); return (i > 80 ? cut.slice(0, i + 1) : cut.replace(/\s+\S*$/, '') + '…').trim(); };
export const slim = (tools, { images = true } = {}) => tools.filter((t) => CORE_TOOLS.includes(t.name) && (images || t.name !== 'computer')).map((t) => ({ ...t, description: brief(t.description) }));

// ---- one run's tools, as an engine that carries the tools itself serves them (the generic engine to a model API, the
// CLI engine through its MCP endpoint): the registry under mcp__<server>__<name>, the file tools of builtins.mjs under
// their own names. → { tools: Map(name → { name, description, schema, safe, run }), defs, todo, call }.
const says = (text) => ({ isError: true, content: [{ type: 'text', text }] });
// A model that asks for a tool this run does not have usually means one that exists under another name: the tool of
// another product (Bash, a terminal) or the bare name without its server prefix. The answer names the tool to use.
const ALIAS = [
  [/^(bash|shell|sh|zsh|terminal|exec|execute|run|run_command|run_terminal_cmd|run_shell_command|execute_command|shell_command|local_shell|container\.exec|command)$/i, 'pc_shell', 'it runs a bash script on your computer'],
  [/^(computer|computer_use|screenshot|take_screenshot|mouse|keyboard|desktop|click|type)$/i, 'computer', 'it controls your desktop and returns a screenshot'],
  [/^(browser|browse|open_url|navigate|web_browser|chrome)$/i, 'browser', 'it opens and reads pages in your Chrome'],
  [/^(memory|save_memory|remember_fact|store_memory)$/i, 'remember', 'it saves a fact to the Brain'],
  [/^(search_memory|memory_search|recall_memory)$/i, 'recall', 'it searches the Brain'],
];
export function unknownTool(name, tools, server = 'bot') {
  const n = String(name || ''), bare = n.replace(/^mcp__[^_]+(?:_[^_]+)*__/, '').replace(/^functions?[.:]/, ''), has = (x) => tools.has(x);
  let hint = '';
  for (const c of [`mcp__${server}__${bare}`, bare, bare.charAt(0).toUpperCase() + bare.slice(1).toLowerCase()]) if (!hint && c !== n && has(c)) hint = ` Use ${c}.`;
  if (!hint) { const a = ALIAS.find(([re]) => re.test(bare)), t = a && `mcp__${server}__${a[1]}`; if (t && has(t)) hint = ` Use ${t}: ${a[2]}.`; }
  return `Error: there is no tool named ${n}.${hint || ' Use only the tools you were given, by their exact names.'}`;
}
export function toolset(spec) {
  const todo = { todos: [] }, tools = new Map(), own = makeBuiltins(spec.cwd || process.cwd(), todo);
  for (const n of spec.builtins || []) if (own[n]) tools.set(n, { ...own[n], builtin: true });
  for (const r of spec.tools || []) {
    const shape = r.shape || r.inputSchema || {}, name = `mcp__${spec.toolServer || 'bot'}__${r.name}`, zo = z.object(shape);
    tools.set(name, { name, description: r.description, schema: (() => { const s = schemaOf({ shape }); delete s.$schema; return s; })(), safe: !!r.safe,
      run: async (input) => { const p = zo.safeParse(input); if (!p.success) return { isError: true, content: [{ type: 'text', text: 'Error: invalid arguments — ' + p.error.issues.slice(0, 4).map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') }] }; return r.handler(p.data, {}); } });
  }
  const defs = [...tools.values()].map((x) => ({ name: x.name, description: x.description, schema: x.schema }));
  /**
   * One call, start to finish: unknown tool → the permission gate → validation and the handler → what the memory
   * found meanwhile (afterTool). `racing(promise)` lets the engine cut a wait short when the turn is stopped; it then
   * rejects, and so does this. → { isError, content: [text | image parts], text, hasImage }.
   */
  async function call(name, input, { racing = (p) => p, bad = null } = {}) {
    let out; const tool = tools.get(name);
    if (bad != null) out = says('Error: the arguments of this call were not valid JSON, so it did not run. Send the call again with a complete, valid JSON object.');
    else if (!tool) out = says(unknownTool(name, tools, spec.toolServer || 'bot'));
    else {
      // A built-in is checked against its own schema BEFORE the gate sees the call: an argument the tool does not have
      // is dropped (and said so in the result), a wrong type is an error. The gate then judges exactly what will run,
      // and hands the tool the paths it resolved (d.ctx) — the tool opens those, never a path derived a second time.
      let ignored = [];
      if (tool.builtin) { const c = checkArgs(tool.schema, input); if (!c.ok) out = says(`Error: invalid arguments — ${c.message}.`); else { input = c.input; ignored = c.ignored; } }
      if (!out) {
        const d = spec.gate ? await racing(spec.gate(name, input)) : { behavior: 'allow', updatedInput: input };
        if (d.behavior !== 'allow') out = says(d.message || 'This action is not allowed.');
        else { try { out = await racing(tool.run(d.updatedInput ?? input, d.ctx)); } catch (e) { if (e?.name === 'AbortError') throw e; out = says('Error: ' + (e.message || e)); } }
        if (ignored.length && out?.content) out = { ...out, content: [...out.content, { type: 'text', text: `(ignored: ${name} has no argument named ${ignored.slice(0, 5).map((k) => JSON.stringify(k)).join(', ')})` }] };
      }
    }
    const content = (out?.content || []).filter((p) => p.type === 'text' || p.type === 'image').map((p) => (p.type === 'image' ? { type: 'image', data: p.data, mimeType: p.mimeType } : { type: 'text', text: String(p.text) }));
    if (spec.redact) for (const p of content) if (p.type === 'text') p.text = spec.redact(p.text); // values typed for the bot never come back to it, whatever tool they surface in
    const text = content.filter((p) => p.type === 'text').map((p) => p.text).join('\n'), hasImage = content.some((p) => p.type === 'image');
    const late = spec.afterTool?.(); if (late) content.push({ type: 'text', text: late }); // what the memory found meanwhile rides on this result
    return { isError: !!out?.isError, content, text, hasImage };
  }
  return { tools, defs, todo, call };
}
