/**
 * Точка входа: stdio MCP-сервер (design.md §2.1). Логи — только в stderr.
 */
import { parseConfig } from './config.js';
import { createLogger } from './logger.js';
import { KettleService } from './domain/kettleService.js';
import { buildServer } from './mcp/server.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

async function main(): Promise<void> {
  const config = parseConfig();
  const log = createLogger(config.logLevel);
  const service = new KettleService(config, log);
  const { server, visibleNames } = buildServer(config, service, log);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log.info(`skykettle-mcp запущен (stdio), инструментов: ${visibleNames.length} [${visibleNames.join(', ')}]`);
  const shutdown = () => {
    void service.disconnect().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  process.stderr.write(`[skykettle-mcp] FATAL: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
