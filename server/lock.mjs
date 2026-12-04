// The server takes its data folder before anything reads it: index.mjs imports this first. One server per data folder;
// a new one waits for the old one to finish writing and let go (persist.mjs acquireLock). Other programs that load the
// server's modules (tests, tools, a helper process of the server) do not take the lock.
import fs from 'node:fs';
import path from 'node:path';
import { acquireLock } from './persist.mjs';

const DATA = process.env.WITBOX_DATA ? path.resolve(process.env.WITBOX_DATA) : path.resolve(import.meta.dirname, '..', 'data');
fs.mkdirSync(DATA, { recursive: true });
acquireLock(DATA);
