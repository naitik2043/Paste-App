import { createHash } from "node:crypto";

const DISTRIBUTED_LIMIT_SCRIPT = [
  "local count = redis.call('INCR', KEYS[1])",
  "if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end",
  "local ttl = redis.call('PTTL', KEYS[1])",
  "return { count, ttl }"
].join("\n");

function clientAddress(req) {
  const forwarded = String(req.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.socket?.remoteAddress || "unknown";
}

function localRateLimit(buckets, maxBuckets, req, { key, limit, windowMs, now = Date.now() }) {
  const bucketKey = key + ":" + createHash("sha256").update(clientAddress(req)).digest("hex");
  const current = buckets.get(bucketKey);

  if (!current || current.resetAt <= now) {
    buckets.delete(bucketKey);
    buckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
  } else if (current.count >= limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000))
    };
  } else {
    current.count += 1;
    buckets.delete(bucketKey);
    buckets.set(bucketKey, current);
  }

  for (const [storedKey, entry] of buckets) {
    if (entry.resetAt <= now) buckets.delete(storedKey);
  }
  while (buckets.size > maxBuckets) {
    const oldestKey = buckets.keys().next().value;
    if (oldestKey === undefined) break;
    buckets.delete(oldestKey);
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

async function distributedRateLimit(fetchImpl, url, token, req, { key, limit, windowMs }) {
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { allowed: false, retryAfterSeconds: 1, unavailable: true };
  }
  if (parsedUrl.protocol !== "https:") {
    return { allowed: false, retryAfterSeconds: 1, unavailable: true };
  }

  const addressHash = createHash("sha256").update(clientAddress(req)).digest("hex");
  const redisKey = "paste-vault:rate-limit:" + key + ":" + addressHash;

  try {
    const response = await fetchImpl(parsedUrl.origin + parsedUrl.pathname.replace(/\/$/, ""), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["EVAL", DISTRIBUTED_LIMIT_SCRIPT, 1, redisKey, String(windowMs), String(limit)]),
      signal: AbortSignal.timeout(2500)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.error || !Array.isArray(payload.result) || payload.result.length < 2) {
      throw new Error("Distributed rate-limit response was invalid.");
    }

    const count = Number(payload.result[0]);
    const ttl = Number(payload.result[1]);
    if (!Number.isFinite(count) || !Number.isFinite(ttl)) {
      throw new Error("Distributed rate-limit values were invalid.");
    }
    return {
      allowed: count <= limit,
      retryAfterSeconds: count <= limit ? 0 : Math.max(1, Math.ceil(Math.max(0, ttl) / 1000))
    };
  } catch {
    // Do not silently fall back to per-instance counters when Redis was explicitly configured.
    return { allowed: false, retryAfterSeconds: 1, unavailable: true };
  }
}

export function isSameOrigin(req) {
  const origin = req.headers?.origin;
  if (!origin) return req.headers?.["sec-fetch-site"] !== "cross-site";

  const requestHost = String(
    req.headers?.["x-forwarded-host"] || req.headers?.host || ""
  ).split(",")[0].trim().toLowerCase();

  try {
    return Boolean(requestHost) && new URL(origin).host.toLowerCase() === requestHost;
  } catch {
    return false;
  }
}

export function createRateLimiter({ maxBuckets = 5000, fetchImpl } = {}) {
  const buckets = new Map();
  let warnedAboutLocalFallback = false;

  return async function rateLimit(req, options) {
    const url = String(process.env.UPSTASH_REDIS_REST_URL || "").trim();
    const token = String(process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
    const isProduction = process.env.NODE_ENV === "production" || process.env.VERCEL === "1";

    if (Boolean(url) !== Boolean(token)) {
      return { allowed: false, retryAfterSeconds: 1, unavailable: true };
    }

    if (url && token) {
      return distributedRateLimit(fetchImpl || globalThis.fetch, url, token, req, options);
    }

    if (isProduction && !warnedAboutLocalFallback) {
      warnedAboutLocalFallback = true;
      console.warn(JSON.stringify({
        event: "rate_limit.degraded",
        message: "Upstash is not configured; mutation limits are isolated to each serverless instance."
      }));
    }

    return localRateLimit(buckets, maxBuckets, req, options);
  };
}
