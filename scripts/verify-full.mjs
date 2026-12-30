// Финальная верификация task 3.4: полный цикл на реальном чайнике.
// connect → status → нагрев до 80 → status (ON) → stop → status (READY).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const MAC = process.argv[2] ?? 'EA:1A:DE:27:9C:02';
const env = { ...process.env, SKYKETTLE_MAC: MAC, SKYKETTLE_NAME: 'RK-G', SKYKETTLE_LOG_LEVEL: 'debug' };
delete env.SKYKETTLE_MCP_READ_ONLY;

const transport = new StdioClientTransport({
  command: 'node',
  args: ['packages/skykettle-mcp/dist/index.js'],
  env,
});
const client = new Client({ name: 'final-verify', version: '0.0.1' });
await client.connect(transport);

let failures = 0;
const call = async (tool, args = {}, expectOk = true) => {
  console.log(`\n=== ${tool} ${JSON.stringify(args)} ===`);
  const res = await client.callTool({ name: tool, arguments: args });
  for (const c of res.content ?? []) if (c.type === 'text') console.log(c.text);
  if (!!res.isError === expectOk) {
    failures++;
    console.log(`[ОЖИДАНИЕ НЕ ВЫПОЛНЕНО: isError=${res.isError}, ожидалось ${!expectOk}]`);
  }
  return res;
};

await call('skykettle_connect', { mac: MAC });
await call('skykettle_status');
await call('skykettle_set_temperature', { celsius: 80 });
await call('skykettle_status'); // должен быть ON / нагрев до 80
await new Promise((r) => setTimeout(r, 1500));
await call('skykettle_status'); // стабильность
await call('skykettle_stop');
await call('skykettle_status'); // обратно READY
await client.close();
console.log(failures === 0 ? '\nФИНАЛЬНАЯ ВЕРИФИКАЦИЯ: OK' : `\nФИНАЛЬНАЯ ВЕРИФИКАЦИЯ: ${failures} проблем`);
process.exit(failures === 0 ? 0 : 1);
