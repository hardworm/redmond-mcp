// Живая верификация task 3.4: только READ операции (connect → status → disconnect).
// Пробует MAC-ы по очереди: RK-G200S и RK-G210S.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const MACS = (process.env.VERIFY_MACS ?? 'EA:1A:DE:27:9C:02,D7:1D:30:E0:3E:D5').split(',');

const env = { ...process.env, SKYKETTLE_MCP_READ_ONLY: 'true', SKYKETTLE_LOG_LEVEL: 'debug', SKYKETTLE_NAME: 'RK-G' };
delete env.SKYKETTLE_MAC;

const transport = new StdioClientTransport({
  command: 'node',
  args: ['packages/skykettle-mcp/dist/index.js'],
  env,
});
const client = new Client({ name: 'verify-34', version: '0.0.1' });
await client.connect(transport);

const call = async (tool, args = {}) => {
  console.log(`\n=== ${tool} ${JSON.stringify(args)} ===`);
  const res = await client.callTool({ name: tool, arguments: args });
  for (const c of res.content ?? []) if (c.type === 'text') console.log(c.text);
  return res.isError ? 'error' : 'ok';
};

for (const mac of MACS) {
  const r = await call('skykettle_connect', { mac });
  if (r === 'ok') {
    await call('skykettle_status');
    await call('skykettle_status');
    console.log(`\n*** ВЕРИФИЦИРОВАН: ${mac} ***`);
    break;
  }
  console.log(`--- ${mac}: недоступен, пробуем следующий ---`);
}
await client.close();
