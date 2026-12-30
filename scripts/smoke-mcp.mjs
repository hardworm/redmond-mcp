// Смоук: запускаем собранный сервер через stdio, получаем каталог инструментов.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const env = { ...process.env, SKYKETTLE_MAC: process.env.SMOKE_MAC ?? 'AA:BB:CC:DD:EE:FF' };
if (process.env.SMOKE_READ_ONLY === '1') env.SKYKETTLE_MCP_READ_ONLY = 'true';
delete env.SKYKETTLE_MCP_ENABLE_RAW;

const transport = new StdioClientTransport({
  command: 'node',
  args: ['packages/skykettle-mcp/dist/index.js'],
  env,
});
const client = new Client({ name: 'smoke', version: '0.0.1' });
await client.connect(transport);
const { tools } = await client.listTools();
console.log(`tools (${tools.length}): ${tools.map((t) => t.name).join(', ')}`);
const expected = process.env.SMOKE_READ_ONLY === '1'
  ? ['skykettle_scan', 'skykettle_connect', 'skykettle_disconnect', 'skykettle_status']
  : ['skykettle_scan', 'skykettle_connect', 'skykettle_disconnect', 'skykettle_status',
     'skykettle_start_boil', 'skykettle_stop', 'skykettle_set_temperature',
     'skykettle_set_sound', 'skykettle_set_light'];
const names = tools.map((t) => t.name);
const ok = expected.every((n) => names.includes(n)) && !names.includes('skykettle_send_raw');
console.log(ok ? 'SMOKE OK' : 'SMOKE FAIL');
await client.close();
process.exit(ok ? 0 : 1);
