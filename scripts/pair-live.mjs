// Живая привязка ключа + верификация: connect (Auth с ретраями) → status.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const MAC = process.argv[2] ?? 'EA:1A:DE:27:9C:02';
const env = {
  ...process.env,
  SKYKETTLE_MAC: MAC,
  SKYKETTLE_NAME: 'RK-G',
  SKYKETTLE_LOG_LEVEL: 'debug',
};
delete env.SKYKETTLE_MCP_READ_ONLY;

const transport = new StdioClientTransport({
  command: 'node',
  args: ['packages/skykettle-mcp/dist/index.js'],
  env,
});
const client = new Client({ name: 'pair-verify', version: '0.0.1' });
await client.connect(transport);

const call = async (tool, args = {}) => {
  console.log(`\n=== ${tool} ${JSON.stringify(args)} ===`);
  const res = await client.callTool({ name: tool, arguments: args });
  for (const c of res.content ?? []) if (c.type === 'text') console.log(c.text);
  return !res.isError;
};

const connected = await call('skykettle_connect', { mac: MAC });
if (connected) {
  await call('skykettle_status');
}
await client.close();
process.exit(connected ? 0 : 1);
