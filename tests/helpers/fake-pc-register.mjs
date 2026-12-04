// node --import ./tests/helpers/fake-pc-register.mjs server/index.mjs — a server whose bots' computer is the test stand-in.
import { register } from 'node:module';
register('./fake-pc-hooks.mjs', import.meta.url);
