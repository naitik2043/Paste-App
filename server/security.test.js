import test from "node:test";
import assert from "node:assert/strict";
import { createMongoRateLimitStore, createRateLimiter, isSameOrigin } from "./security.js";

const ENV_KEYS = ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "VERCEL", "NODE_ENV"];
async function withCleanRateLimitEnv(callback) {
  const previous = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  try { return await callback(); } finally {
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

test("accepts same-origin requests using the forwarded public host", () => {
  assert.equal(isSameOrigin({
    headers: {
      origin: "https://vault.example.com",
      host: "internal.vercel",
      "x-forwarded-host": "vault.example.com"
    }
  }), true);
});

test("rejects cross-origin and malformed origin headers", () => {
  assert.equal(isSameOrigin({
    headers: { origin: "https://attacker.example", host: "vault.example.com" }
  }), false);
  assert.equal(isSameOrigin({
    headers: { origin: "not a URL", host: "vault.example.com" }
  }), false);
});

test("rejects fetch-marked cross-site requests without an Origin header", () => {
  assert.equal(isSameOrigin({
    headers: { "sec-fetch-site": "cross-site" }
  }), false);
});

test("allows same-origin and non-browser requests without a cross-site marker", () => {
  assert.equal(isSameOrigin({ headers: {} }), true);
  assert.equal(isSameOrigin({
    headers: { origin: "https://vault.example.com", host: "vault.example.com" }
  }), true);
});

test("rate limits a client within its local window and resets after expiry", async () => withCleanRateLimitEnv(async () => {
  const limit = createRateLimiter();
  const req = { headers: { "x-forwarded-for": "203.0.113.10" } };
  const options = { key: "share-unlock", limit: 2, windowMs: 1000, now: 10_000 };

  assert.deepEqual(await limit(req, options), { allowed: true, retryAfterSeconds: 0 });
  assert.deepEqual(await limit(req, options), { allowed: true, retryAfterSeconds: 0 });
  assert.deepEqual(await limit(req, options), { allowed: false, retryAfterSeconds: 1 });
  assert.deepEqual(await limit(req, { ...options, now: 11_001 }), { allowed: true, retryAfterSeconds: 0 });
}));

test("isolates local rate-limit buckets by action and client address", async () => withCleanRateLimitEnv(async () => {
  const limit = createRateLimiter();
  const firstClient = { headers: { "x-forwarded-for": "203.0.113.10" } };
  const secondClient = { headers: { "x-forwarded-for": "203.0.113.11" } };
  const options = { key: "auth", limit: 1, windowMs: 60_000, now: 5_000 };

  assert.equal((await limit(firstClient, options)).allowed, true);
  assert.equal((await limit(firstClient, options)).allowed, false);
  assert.equal((await limit(secondClient, options)).allowed, true);
  assert.equal((await limit(firstClient, { ...options, key: "share" })).allowed, true);
}));

test("uses Upstash Lua evaluation for a shared atomic rate-limit counter", async () => {
  const previous = {
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
    vercel: process.env.VERCEL,
    nodeEnv: process.env.NODE_ENV
  };
  process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
  process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";
  delete process.env.VERCEL;
  delete process.env.NODE_ENV;
  let request;
  const limit = createRateLimiter({
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ result: [3, 12_000] }) };
    }
  });

  try {
    const result = await limit(
      { headers: { "x-forwarded-for": "203.0.113.12" } },
      { key: "auth-login", limit: 2, windowMs: 60_000 }
    );
    assert.deepEqual(result, { allowed: false, retryAfterSeconds: 12 });
    assert.equal(request.url, "https://example.upstash.io");
    assert.equal(request.options.headers.Authorization, "Bearer test-token");
    const command = JSON.parse(request.options.body);
    assert.equal(command[0], "EVAL");
    assert.equal(command[2], 1);
  } finally {
    for (const [key, value] of Object.entries({
      UPSTASH_REDIS_REST_URL: previous.url,
      UPSTASH_REDIS_REST_TOKEN: previous.token,
      VERCEL: previous.vercel,
      NODE_ENV: previous.nodeEnv
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("fails closed when configured distributed rate limiting is unavailable", async () => {
  const previous = {
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
    vercel: process.env.VERCEL,
    nodeEnv: process.env.NODE_ENV
  };
  process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
  process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";
  delete process.env.VERCEL;
  delete process.env.NODE_ENV;
  const limit = createRateLimiter({ fetchImpl: async () => { throw new Error("Redis unavailable"); } });
  try {
    assert.deepEqual(
      await limit({ headers: {} }, { key: "auth-login", limit: 3, windowMs: 60_000 }),
      { allowed: false, retryAfterSeconds: 1, unavailable: true }
    );
  } finally {
    for (const [key, value] of Object.entries({
      UPSTASH_REDIS_REST_URL: previous.url,
      UPSTASH_REDIS_REST_TOKEN: previous.token,
      VERCEL: previous.vercel,
      NODE_ENV: previous.nodeEnv
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("rejects a partial Upstash configuration instead of silently degrading", async () => {
  const previous = {
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
    vercel: process.env.VERCEL,
    nodeEnv: process.env.NODE_ENV
  };
  process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.VERCEL;
  delete process.env.NODE_ENV;
  try {
    assert.equal((await createRateLimiter()({ headers: {} }, { key: "auth", limit: 2, windowMs: 1000 })).unavailable, true);
  } finally {
    for (const [key, value] of Object.entries({
      UPSTASH_REDIS_REST_URL: previous.url,
      UPSTASH_REDIS_REST_TOKEN: previous.token,
      VERCEL: previous.vercel,
      NODE_ENV: previous.nodeEnv
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("uses an atomic MongoDB update pipeline for a shared rate-limit bucket", async () => {
  let connected = false;
  let captured;
  const store = createMongoRateLimitStore({
    connect: async () => { connected = true; },
    model: {
      findOneAndUpdate(filter, pipeline, options) {
        captured = { filter, pipeline, options };
        return { lean: async () => ({ count: 4, expiresAt: new Date(70_000) }) };
      }
    }
  });
  const result = await store.consume(
    { headers: { "x-forwarded-for": "203.0.113.12" } },
    { key: "auth-login", limit: 3, windowMs: 60_000, now: 10_000 }
  );

  assert.equal(connected, true);
  assert.equal(captured.options.upsert, true);
  assert.equal(captured.options.new, true);
  assert.equal(captured.filter.key.startsWith("auth-login:"), true);
  assert.equal(captured.filter.key.includes("203.0.113.12"), false);
  assert.equal(captured.pipeline[0].$set.count.$cond[0].$gt[0], "$expiresAt");
  assert.deepEqual(result, { allowed: false, retryAfterSeconds: 60 });
});

test("retries a concurrent MongoDB rate-limit bucket insert after duplicate-key conflict", async () => {
  const calls = [];
  const store = createMongoRateLimitStore({
    connect: async () => {},
    model: {
      findOneAndUpdate(filter, pipeline, options) {
        calls.push({ filter, pipeline, options });
        return {
          lean: async () => {
            if (calls.length === 1) {
              const error = new Error("duplicate key");
              error.code = 11000;
              throw error;
            }
            return { count: 1, expiresAt: new Date(50_000) };
          }
        };
      }
    }
  });

  const result = await store.consume(
    { headers: { "x-forwarded-for": "203.0.113.13" } },
    { key: "auth-register", limit: 5, windowMs: 60_000, now: 10_000 }
  );

  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.upsert, true);
  assert.equal(calls[1].options.upsert, false);
  assert.deepEqual(result, { allowed: true, retryAfterSeconds: 0 });
});

test("fails closed instead of falling back to memory when the shared MongoDB store fails", async () => {
  const previous = {
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
    vercel: process.env.VERCEL,
    nodeEnv: process.env.NODE_ENV
  };
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.VERCEL;
  delete process.env.NODE_ENV;
  try {
    const limiter = createRateLimiter({
      sharedStore: { consume: async () => { throw new Error("MongoDB unavailable"); } }
    });
    assert.deepEqual(
      await limiter({ headers: {} }, { key: "auth-login", limit: 3, windowMs: 60_000 }),
      { allowed: false, retryAfterSeconds: 1, unavailable: true }
    );
  } finally {
    for (const [key, value] of Object.entries({
      UPSTASH_REDIS_REST_URL: previous.url,
      UPSTASH_REDIS_REST_TOKEN: previous.token,
      VERCEL: previous.vercel,
      NODE_ENV: previous.nodeEnv
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
