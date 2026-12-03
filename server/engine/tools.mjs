// The bots' own tools, defined once and independent of any model vendor. A tool is { name, description, shape, handler }:
// `shape` is a zod shape (the fields of the input object) and `handler(args)` resolves to an MCP-style result,
// { content: [{ type: 'text', text } | { type: 'image', data, mimeType }], isError? }. Every engine exposes the same list
// in its own way; the Claude engine serves it as an in-process MCP server, so the model sees mcp__<server>__<name>.
import { z } from 'zod';

export const def = (name, description, shape, handler) => ({ name, description, shape, handler });
export const txt = (t) => ({ content: [{ type: 'text', text: String(t) }] });
export const errOut = (t) => ({ content: [{ type: 'text', text: 'Error: ' + String(t) }], isError: true });
// The input schema as JSON Schema, for engines that pass tools to a model API themselves.
export const schemaOf = (t) => z.toJSONSchema(z.object(t.shape), { target: 'draft-7', io: 'input' });
