import path from "node:path";
import { fileURLToPath } from "node:url";
import { redactAuditString } from "@ai-office-suite/audit";
import { NodePgDatabaseAdapter } from "@ai-office-suite/database";
import { createMcpGeminiApp } from "./app.ts";
import { loadMcpGatewayConfig } from "./config.ts";

async function startMcpServer(): Promise<void> {
  const config = loadMcpGatewayConfig(process.env, {
    onWarn: (msg) => {
      process.stderr.write(
        `${JSON.stringify({ ts: new Date().toISOString(), level: "warn", service: "ai-office-suite-mcp-gemini", event: "config.warn", message: msg })}\n`,
      );
    },
  });

  if (!config.databaseUrl) {
    throw new Error("DATABASE_URL is required to start the AI Office Suite MCP gateway.");
  }

  const db = new NodePgDatabaseAdapter(config.databaseUrl, config.pgPoolConfig);
  let shuttingDown = false;

  const app = createMcpGeminiApp({
    db,
    config,
    isShuttingDown: () => shuttingDown,
  });

  const server = app.listen(config.port, config.host, () => {
    process.stdout.write(
      `${JSON.stringify({
        ts: new Date().toISOString(),
        level: "info",
        service: "ai-office-suite-mcp-gemini",
        event: "mcp_server.started",
        host: config.host,
        port: config.port,
        publicOrigin: config.publicOrigin,
        clientProfile: config.clientProfile,
        writeToolsEnabled: config.writeToolsEnabled,
      })}\n`,
    );
  });

  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;

  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(
      `${JSON.stringify({ ts: new Date().toISOString(), level: "info", service: "ai-office-suite-mcp-gemini", event: "mcp_server.shutdown", signal })}\n`,
    );
    const timer = setTimeout(() => process.exit(1), 10_000);
    timer.unref?.();
    server.close(async () => {
      try {
        await db.close();
      } finally {
        clearTimeout(timer);
        process.exit(0);
      }
    });
    if (typeof server.closeIdleConnections === "function") {
      server.closeIdleConnections();
    }
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

function isEntrypointModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const resolvedEntry = path.resolve(entry);
  const currentFile = fileURLToPath(import.meta.url);
  return process.platform === "win32"
    ? resolvedEntry.toLowerCase() === currentFile.toLowerCase()
    : resolvedEntry === currentFile;
}

if (isEntrypointModule()) {
  startMcpServer().catch((err) => {
    process.stderr.write(
      `${JSON.stringify({
        ts: new Date().toISOString(),
        level: "error",
        service: "ai-office-suite-mcp-gemini",
        event: "mcp_server.startup_failed",
        error: redactAuditString(err instanceof Error ? err.message : String(err)),
      })}\n`,
    );
    process.exit(1);
  });
}
