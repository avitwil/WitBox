#!/usr/bin/env node
// The stdio end of a bot's tool endpoint (see mcp.mjs). A vendor's command-line agent starts this file as an MCP
// server; all it does is join the agent's stdio to the WitBox server's socket, after showing the token of the run.
// It carries no logic and imports nothing of WitBox, so it starts in a few milliseconds.
import net from 'node:net';

const sock = process.env.WITBOX_MCP_SOCK, token = process.env.WITBOX_MCP_TOKEN;
if (!sock || !token) { process.stderr.write('witbox tool endpoint: not started by WitBox\n'); process.exit(2); }
const c = net.connect(sock);
c.on('connect', () => { c.write(JSON.stringify({ token }) + '\n'); process.stdin.pipe(c); c.pipe(process.stdout); });
c.on('error', (e) => { process.stderr.write('witbox tool endpoint: ' + e.code + '\n'); process.exit(1); });
c.on('close', () => process.exit(0));
process.stdin.on('end', () => c.end());
