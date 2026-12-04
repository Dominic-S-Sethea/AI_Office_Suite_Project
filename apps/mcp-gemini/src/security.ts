import type { NextFunction, Request, Response } from "express";
import { checkAndIncrementPgRateLimit, pruneExpiredPgRateLimits, type PgDatabaseAdapter } from "@ai-office-suite/database";
import type { McpGatewayConfig } from "./config.ts";

export const GEMINI_WEB_OAUTH_REDIRECT_URI = "https://vertexaisearch.google.com/oauth-redirect";
export const READ_ONLY_PILOT_SCOPES = ["documents:read", "workspace:read"] as const;
export const DENIED_IN_PILOT_SCOPES = [
  "documents:propose",
  "documents:write",
  "ai:apply",
  "audit:read",
] as const;

export function getSupportedScopesForConfig(
  config: Pick<McpGatewayConfig, "clientProfile" | "writeToolsEnabled">,
): string[] {
  if (!config.writeToolsEnabled || config.clientProfile === "read_only_pilot") {
    return [...READ_ONLY_PILOT_SCOPES];
  }
  return [...READ_ONLY_PILOT_SCOPES, "documents:propose"];
}

export function resolveAllowedScopes(
  requestedRaw: string | readonly string[] | undefined,
  config: Pick<McpGatewayConfig, "clientProfile" | "writeToolsEnabled">,
  clientAllowedScopes?: readonly string[],
): { ok: true; scopes: string[] } | { ok: false; rejectedScopes: string[] } {
  const supported = new Set(getSupportedScopesForConfig(config));
  if (clientAllowedScopes && clientAllowedScopes.length > 0) {
    const clientSet = new Set(clientAllowedScopes);
    for (const s of Array.from(supported)) {
      if (!clientSet.has(s)) supported.delete(s);
    }
  }

  const parsedList = Array.isArray(requestedRaw)
    ? requestedRaw.map((s) => String(s).trim()).filter(Boolean)
    : typeof requestedRaw === "string"
      ? requestedRaw
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  if (parsedList.length === 0) {
    return { ok: true, scopes: Array.from(supported) };
  }

  const unique = Array.from(new Set(parsedList));
  const rejectedScopes = unique.filter((scope) => !supported.has(scope));
  if (rejectedScopes.length > 0) {
    return { ok: false, rejectedScopes };
  }
  return { ok: true, scopes: unique };
}

export function isAllowedRedirectUri(rawUri: string, extraAllowedHttpsUris: readonly string[] = []): boolean {
  let url: URL;
  try {
    url = new URL(rawUri);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;

  const normalized = url.toString();
  if (normalized === GEMINI_WEB_OAUTH_REDIRECT_URI) {
    return true;
  }
  if (extraAllowedHttpsUris.includes(normalized)) {
    return true;
  }

  // RFC 8252 native/CLI loopback redirect URIs
  const host = url.hostname.toLowerCase();
  if (url.protocol === "http:" && (host === "127.0.0.1" || host === "localhost" || host === "[::1]")) {
    const portNum = url.port ? Number.parseInt(url.port, 10) : 0;
    return Number.isInteger(portNum) && portNum >= 1 && portNum <= 65_535;
  }

  return false;
}

const LOOPBACK_HOST_HEADER_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/i;
const LOOPBACK_REMOTE_ADDRS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function extractHostHeaderHostname(rawHost: string): string {
  if (!rawHost) return "";
  if (rawHost.startsWith("[")) {
    const closeIdx = rawHost.indexOf("]");
    if (closeIdx <= 1) return "";
    const suffix = rawHost.slice(closeIdx + 1);
    if (suffix.length > 0) {
      const portMatch = suffix.match(/^:(\d{1,5})$/);
      if (!portMatch) return "";
      const portNum = Number.parseInt(portMatch[1]!, 10);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65_535) return "";
    }
    return rawHost.slice(1, closeIdx);
  }
  const colonIdx = rawHost.indexOf(":");
  if (colonIdx === -1) return rawHost;
  if (rawHost.indexOf(":", colonIdx + 1) !== -1) return "";
  const portRaw = rawHost.slice(colonIdx + 1);
  if (!/^\d{1,5}$/.test(portRaw)) return "";
  const portNum = Number.parseInt(portRaw, 10);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65_535) return "";
  return rawHost.slice(0, colonIdx);
}

export function createHostAndOriginMiddleware(config: McpGatewayConfig) {
  const publicUrl = new URL(config.publicOrigin);
  const allowedHosts = new Set<string>([publicUrl.host.toLowerCase()]);
  if (config.isLoopbackPublicOrigin) {
    allowedHosts.add(`127.0.0.1:${config.port}`);
    allowedHosts.add(`localhost:${config.port}`);
    allowedHosts.add("127.0.0.1");
    allowedHosts.add("localhost");
  }
  const allowedOriginsSet = new Set(config.allowedOrigins.map((o) => o.toLowerCase()));

  return (req: Request, res: Response, next: NextFunction): void => {
    const rawHost = String(req.headers.host ?? "").trim().toLowerCase();
    if (!rawHost) {
      res.status(400).json({ error: "Missing Host header.", code: "MISSING_HOST" });
      return;
    }

    const remoteAddr = String(req.socket?.remoteAddress ?? "").trim().toLowerCase();
    const loopbackMatch = rawHost.match(LOOPBACK_HOST_HEADER_RE);
    const loopbackPortNum = loopbackMatch?.[1] ? Number.parseInt(loopbackMatch[1], 10) : null;
    const loopbackHostValid =
      Boolean(loopbackMatch) &&
      (loopbackPortNum === null ||
        (Number.isInteger(loopbackPortNum) && loopbackPortNum >= 1 && loopbackPortNum <= 65_535));
    const isLoopbackHealthcheck =
      req.method === "GET" &&
      req.path === "/healthz" &&
      loopbackHostValid &&
      LOOPBACK_REMOTE_ADDRS.has(remoteAddr) &&
      req.headers.origin === undefined;

    const hostHostname = extractHostHeaderHostname(rawHost);
    const hostOk =
      isLoopbackHealthcheck ||
      allowedHosts.has(rawHost) ||
      (config.isLoopbackPublicOrigin &&
        (hostHostname === "127.0.0.1" || hostHostname === "localhost" || hostHostname === "::1"));
    if (!hostOk) {
      res.status(403).json({ error: "Untrusted Host header.", code: "UNTRUSTED_HOST" });
      return;
    }

    const originHeader = req.headers.origin;
    if (typeof originHeader === "string" && originHeader.trim().length > 0) {
      let parsedOrigin: URL;
      try {
        parsedOrigin = new URL(originHeader.trim());
      } catch {
        res.status(403).json({ error: "Malformed Origin header.", code: "UNTRUSTED_ORIGIN" });
        return;
      }
      const normOrigin = parsedOrigin.origin.toLowerCase();
      const originHostname = parsedOrigin.hostname.toLowerCase();
      const loopbackOriginAllowed =
        config.isLoopbackPublicOrigin &&
        parsedOrigin.protocol === "http:" &&
        (originHostname === "127.0.0.1" ||
          originHostname === "localhost" ||
          originHostname === "[::1]" ||
          originHostname === "::1");
      if (!allowedOriginsSet.has(normOrigin) && !loopbackOriginAllowed) {
        res.status(403).json({ error: "Untrusted Origin header.", code: "UNTRUSTED_ORIGIN" });
        return;
      }
    }

    next();
  };
}

export function createMcpRateLimiter(options: {
  db?: PgDatabaseAdapter;
  windowMs: number;
  maxRequests: number;
  keyBuilder?: (req: Request) => string;
  onRateLimited?: (req: Request, key: string) => void;
}) {
  const windowMs = Math.max(1_000, Math.trunc(options.windowMs));
  const maxRequests = Math.max(1, Math.trunc(options.maxRequests));
  const memoryBuckets = new Map<string, number[]>();
  let callCounter = 0;

  const checkMemory = (key: string): { allowed: boolean; remaining: number; retryAfterSec: number } => {
    const now = Date.now();
    const cutoff = now - windowMs;
    const active = (memoryBuckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (active.length >= maxRequests) {
      const oldest = active[0] ?? now;
      memoryBuckets.set(key, active);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
      };
    }
    active.push(now);
    if (!memoryBuckets.has(key) && memoryBuckets.size >= 5_000) {
      const firstKey = memoryBuckets.keys().next().value;
      if (firstKey !== undefined) memoryBuckets.delete(firstKey);
    }
    memoryBuckets.set(key, active);
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - active.length),
      retryAfterSec: 1,
    };
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = String(req.ip || req.socket?.remoteAddress || "unknown").trim().slice(0, 96);
    const fullPath = `${req.baseUrl ?? ""}${req.path ?? ""}` || req.originalUrl || "";
    const builtKey = options.keyBuilder?.(req).trim();
    const key =
      builtKey && builtKey.length > 0
        ? builtKey.slice(0, 200)
        : `mcp:${fullPath.startsWith("/oauth") ? "oauth" : "rpc"}:${ip}`;
    callCounter++;

    if (!options.db) {
      const dec = checkMemory(key);
      res.setHeader("X-RateLimit-Limit", String(maxRequests));
      res.setHeader("X-RateLimit-Remaining", String(dec.remaining));
      if (!dec.allowed) {
        res.setHeader("Retry-After", String(dec.retryAfterSec));
        options.onRateLimited?.(req, key);
        res.status(429).json({ error: "Too many requests.", code: "RATE_LIMITED", retryAfterSeconds: dec.retryAfterSec });
        return;
      }
      next();
      return;
    }

    const db = options.db;
    void checkAndIncrementPgRateLimit(db, key, windowMs, maxRequests)
      .then((decision) => {
        if (callCounter % 200 === 0) {
          void pruneExpiredPgRateLimits(db, 200).catch(() => undefined);
        }
        if (res.writableEnded) return;
        res.setHeader("X-RateLimit-Limit", String(maxRequests));
        res.setHeader("X-RateLimit-Remaining", String(Math.max(0, maxRequests - decision.currentCount)));
        if (!decision.allowed) {
          const retrySec = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
          res.setHeader("Retry-After", String(retrySec));
          options.onRateLimited?.(req, key);
          res.status(429).json({ error: "Too many requests.", code: "RATE_LIMITED", retryAfterSeconds: retrySec });
          return;
        }
        next();
      })
      .catch(() => {
        if (res.writableEnded) return;
        const dec = checkMemory(key);
        res.setHeader("X-RateLimit-Limit", String(maxRequests));
        res.setHeader("X-RateLimit-Remaining", String(dec.remaining));
        if (!dec.allowed) {
          res.setHeader("Retry-After", String(dec.retryAfterSec));
          options.onRateLimited?.(req, key);
          res.status(429).json({ error: "Too many requests.", code: "RATE_LIMITED", retryAfterSeconds: dec.retryAfterSec });
          return;
        }
        next();
      });
  };
}
