import { pathToFileURL } from 'node:url';
import { createIWalletMcpServer, runStdioMcpServer } from './mcp/mcp.server.js';

export { createIWalletMcpServer, runStdioMcpServer };

const isDirectEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntrypoint) {
  await runStdioMcpServer().catch((err) => {
    console.error('[MCP] Fatal error:', err);
    process.exit(1);
  });
}
