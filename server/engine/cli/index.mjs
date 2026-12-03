// The vendor command-line agents WitBox can drive, by adapter id. An adapter holds only what differs between them:
// command line, environment, config files, sign-in, model listing, error patterns.
import codex from './codex.mjs';
import grok from './grok.mjs';
import agy from './agy.mjs';
import mock from './mock.mjs';

// looked up at call time: the adapters and the engine import each other
export const adapter = (id) => ({ codex, grok, agy, mock })[id] || null;
