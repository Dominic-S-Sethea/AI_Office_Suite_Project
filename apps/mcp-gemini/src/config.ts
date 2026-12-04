import { z } from "zod";
import { createPgPoolConfigFromEnv, type McpClientProfile } from "@ai-office-suite/database";
import type { PoolConfig } from "pg";

const ALLOWED_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

const optionalIntString = (name: string, min: number, max: number, fallback: number) =>
  z
    .string()
    .optional()
    .transform((raw, ctx): number => {
      const trimmed = (raw ?? "").trim();
      if (!trimmed) return fallback;
      if (!/^\d+$/.test(trimmed)) {
        ctx.addIssue({
          code: "custom",
          message: `Invalid ${name} '${raw}': expected integer in [${min}, ${max}].`,
        });
        return z.NEVER;
      }
      const n = Number.parseInt(trimmed, 10);
      if (!Number.isFinite(n) || n < min || n > max) {
        ctx.addIssue({
          code: "custom",
          message: `Invalid ${name} '${raw}': expected integer in [${min}, ${max}].`,
        });
        return z.NEVER;
      }
      return n;
    });

const optionalBooleanDefault = (name: string, fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((raw, ctx): boolean => {
      const trimmed = (raw ?? "").trim().toLowerCase();
      if (!trimmed) return fallback;
      if (trimmed === "true") return true;
      if (trimmed === "false") return false;
      ctx.addIssue({
        code: "custom",
        message: `Invalid ${name} '${raw}'. Allowed: true, false.`,
      });
      return z.NEVER;
    });

const trustProxySchema = z
  .string()
  .optional()
  .transform((raw, ctx): number | string | false => {
    const trimmed = (raw ?? "").trim().toLowerCase();
    if (!trimmed || trimmed === "false" || trimmed === "0") return false;
    if (/^[1-5]$/.test(trimmed)) return Number.parseInt(trimmed, 10);
    if (trimmed === "loopback" || trimmed === "linklocal" || trimmed === "uniquelocal") return trimmed;
    ctx.addIssue({
      code: "custom",
      message: `Invalid TRUST_PROXY value '${raw}'. Allowed: false, 0..5, loopback, linklocal, uniquelocal.`,
    });
    return z.NEVER;
  });

const clientProfileSchema = z
  .string()
  .optional()
  .transform((raw, ctx): McpClientProfile => {
    const trimmed = (raw ?? "").trim().toLowerCase();
    if (!trimmed) return "read_only_pilot";
    if (trimmed === "read_only_pilot" || trimmed === "propose_only") return trimmed;
    ctx.addIssue({
      code: "custom",
      message: `Invalid MCP_CLIENT_PROFILE '${raw}'. Allowed: read_only_pilot, propose_only.`,
    });
    return z.NEVER;
  });

const mcpEnvSchema = z.object({
  NODE_ENV: z.string().optional(),
  MCP_ENABLED: optionalBooleanDefault("MCP_ENABLED", true),
  MCP_HOST: z.string().optional(),
  MCP_PORT: optionalIntString("MCP_PORT", 1, 65535, 8788),
  MCP_PUBLIC_ORIGIN: z.string().optional(),
  MCP_CLIENT_PROFILE: clientProfileSchema,
  MCP_WRITE_TOOLS_ENABLED: optionalBooleanDefault("MCP_WRITE_TOOLS_ENABLED", false),
  MCP_ALLOWED_ORIGINS: z.string().optional(),
  MCP_ALLOWED_REDIRECT_URIS: z.string().optional(),
  MCP_RATE_LIMIT_MAX: optionalIntString("MCP_RATE_LIMIT_MAX", 10, 10_000, 120),
  MCP_RATE_LIMIT_WINDOW_MS: optionalIntString("MCP_RATE_LIMIT_WINDOW_MS", 1_000, 3_600_000, 60_000),
  MCP_MAX_BODY_BYTES: optionalIntString("MCP_MAX_BODY_BYTES", 16_384, 4_194_304, 1_048_576),
  MCP_ACCESS_TOKEN_TTL_SECONDS: optionalIntString("MCP_ACCESS_TOKEN_TTL_SECONDS", 60, 86_400, 1_800),
  MCP_REFRESH_TOKEN_TTL_SECONDS: optionalIntString("MCP_REFRESH_TOKEN_TTL_SECONDS", 300, 2_592_000, 604_800),
  TRUST_PROXY: trustProxySchema,
  DATABASE_URL: z.string().optional(),
  REQUIRE_NON_SUPERUSER_DB: z.string().optional(),
  ALLOW_SUPERUSER_DB_RUNTIME: z.string().optional(),
});

export interface McpGatewayConfig {
  nodeEnv: string;
  enabled: boolean;
  host: string;
  port: number;
  publicOrigin: string;
  isLoopbackPublicOrigin: boolean;
  clientProfile: McpClientProfile;
  writeToolsEnabled: boolean;
  allowedOrigins: string[];
  allowedRedirectUris: string[];
  rateLimitMax: number;
  rateLimitWindowMs: number;
  maxBodyBytes: number;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  trustProxy: number | string | false;
  databaseUrl?: string;
  pgPoolConfig?: Omit<PoolConfig, "connectionString">;
  requireNonSuperuserDb: boolean;
}

export function loadMcpGatewayConfig(
  env: Record<string, string | undefined> = process.env,
  opts?: { onWarn?: (msg: string) => void },
): McpGatewayConfig {
  const parsed = mcpEnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid MCP gateway environment configuration.");
  }
  const v = parsed.data;
  const nodeEnv = (v.NODE_ENV ?? "development").trim().toLowerCase();
  const host = (v.MCP_HOST?.trim() || "127.0.0.1").trim();
  const rawOrigin = (v.MCP_PUBLIC_ORIGIN?.trim() || `http://127.0.0.1:${v.MCP_PORT}`).replace(/\/+$/, "");

  let originUrl: URL;
  try {
    originUrl = new URL(rawOrigin);
  } catch {
    throw new Error(`Invalid MCP_PUBLIC_ORIGIN '${rawOrigin}': expected valid http:// or https:// origin.`);
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
    throw new Error(`Invalid MCP_PUBLIC_ORIGIN '${rawOrigin}': protocol must be http: or https:.`);
  }
  const publicOrigin = originUrl.origin;
  const isLoopbackPublicOrigin = ALLOWED_LOOPBACK_HOSTS.has(originUrl.hostname.toLowerCase());

  if (nodeEnv === "production" && !isLoopbackPublicOrigin && originUrl.protocol !== "https:") {
    throw new Error(
      "MCP_HTTPS_REQUIRED_IN_PRODUCTION: Non-loopback production MCP gateway requires an https:// MCP_PUBLIC_ORIGIN.",
    );
  }

  const databaseUrl = v.DATABASE_URL?.trim() || undefined;
  if (nodeEnv === "production" && !databaseUrl) {
    throw new Error("DATABASE_URL_REQUIRED_IN_PRODUCTION: DATABASE_URL is required in production mode.");
  }

  const extraOrigins = (v.MCP_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((raw) => {
      try {
        return new URL(raw).origin;
      } catch {
        throw new Error(`Invalid MCP_ALLOWED_ORIGINS entry '${raw}': expected valid origin URL.`);
      }
    });
  const allowedOrigins = Array.from(new Set([publicOrigin, "https://gemini.google.com", ...extraOrigins]));

  const allowedRedirectUris = (v.MCP_ALLOWED_REDIRECT_URIS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((raw) => {
      let parsedRedir: URL;
      try {
        parsedRedir = new URL(raw);
      } catch {
        throw new Error(`Invalid MCP_ALLOWED_REDIRECT_URIS entry '${raw}'.`);
      }
      if (parsedRedir.protocol !== "https:") {
        throw new Error(`MCP_ALLOWED_REDIRECT_URIS entry '${raw}' must use https:.`);
      }
      return parsedRedir.toString();
    });

  const pgPoolConfig = databaseUrl ? createPgPoolConfigFromEnv(env, opts) : undefined;
  const requireNonSuperuserDb =
    v.REQUIRE_NON_SUPERUSER_DB === "true" ||
    (nodeEnv === "production" && v.ALLOW_SUPERUSER_DB_RUNTIME !== "true");

  return {
    nodeEnv,
    enabled: v.MCP_ENABLED,
    host,
    port: v.MCP_PORT,
    publicOrigin,
    isLoopbackPublicOrigin,
    clientProfile: v.MCP_CLIENT_PROFILE,
    writeToolsEnabled: v.MCP_WRITE_TOOLS_ENABLED,
    allowedOrigins,
    allowedRedirectUris,
    rateLimitMax: v.MCP_RATE_LIMIT_MAX,
    rateLimitWindowMs: v.MCP_RATE_LIMIT_WINDOW_MS,
    maxBodyBytes: v.MCP_MAX_BODY_BYTES,
    accessTokenTtlSeconds: v.MCP_ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlSeconds: v.MCP_REFRESH_TOKEN_TTL_SECONDS,
    trustProxy: v.TRUST_PROXY,
    databaseUrl,
    pgPoolConfig,
    requireNonSuperuserDb,
  };
}
