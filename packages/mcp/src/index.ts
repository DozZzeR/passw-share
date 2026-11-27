#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { PasswShareAgentClient } from './client.js';
import { createMcpHandler } from './server.js';

const apiUrl = process.env.PASSWSHARE_API_URL ?? '';
const agentKey = process.env.PASSWSHARE_AGENT_KEY ?? '';

let client: PasswShareAgentClient;
try {
  client = new PasswShareAgentClient(apiUrl, agentKey);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'Invalid MCP configuration'}\n`);
  process.exit(1);
}

const handle = createMcpHandler(client);
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
    return;
  }
  void handle(parsed).then((response) => {
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  });
});
