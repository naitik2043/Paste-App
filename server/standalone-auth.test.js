import test from "node:test";
import assert from "node:assert/strict";
import {
  assertEmailDeliveryReady,
  createAuthToken,
  hashAuthToken,
  hashPassword,
  normalizeEmail,
  normalizeProfileUpdate,
  verifyPassword
} from "./standalone-auth.js";

test("normalizes account email addresses consistently", () => {
  assert.equal(normalizeEmail("  Dev@Example.COM "), "dev@example.com");
});

test("stores password hashes with unique salts and verifies credentials safely", () => {
  const first = hashPassword("correct horse battery");
  const second = hashPassword("correct horse battery");

  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.hash, "correct horse battery");
  assert.equal(verifyPassword("correct horse battery", first.salt, first.hash), true);
  assert.equal(verifyPassword("incorrect horse battery", first.salt, first.hash), false);
  assert.equal(verifyPassword("correct horse battery", first.salt, "invalid"), false);
});

test("creates opaque verification tokens and stores only their digest", () => {
  const token = createAuthToken();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(hashAuthToken(token).length, 64);
  assert.notEqual(hashAuthToken(token), token);
});

test("normalizes editable profile fields and enforces HTTPS links", () => {
  assert.deepEqual(normalizeProfileUpdate({
    name: "  Ada Lovelace ",
    bio: "Engineer",
    location: "London",
    website: "example.com",
    github: "https://github.com/ada",
    linkedin: "linkedin.com/in/ada",
    avatarUrl: "https://cdn.example.com/avatar.png"
  }), {
    name: "Ada Lovelace",
    bio: "Engineer",
    location: "London",
    avatarUrl: "https://cdn.example.com/avatar.png",
    website: "https://example.com",
    github: "https://github.com/ada",
    linkedin: "https://linkedin.com/in/ada"
  });
  assert.throws(() => normalizeProfileUpdate({ name: "Ada", website: "javascript:alert(1)" }), /valid website URL/);
  assert.throws(() => normalizeProfileUpdate({ name: " " }), /required/);
});


test("blocks production account-email actions before database changes when sender setup is incomplete", () => {
  const keys = ["VERCEL", "NODE_ENV", "PUBLIC_APP_URL", "RESEND_API_KEY", "RESEND_FROM_EMAIL"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));

  try {
    process.env.VERCEL = "1";
    process.env.PUBLIC_APP_URL = "https://paste-app-wine.vercel.app";
    process.env.RESEND_API_KEY = "test-key";
    delete process.env.RESEND_FROM_EMAIL;

    assert.throws(
      () => assertEmailDeliveryReady({ headers: {} }),
      (error) => error.status === 503 && error.code === "EMAIL_DELIVERY_UNAVAILABLE"
    );

    process.env.RESEND_FROM_EMAIL = "Paste Vault <accounts@example.com>";
    assert.equal(assertEmailDeliveryReady({ headers: {} }), true);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test("rejects non-HTTPS canonical origins in the production email preflight", () => {
  const previous = {
    vercel: process.env.VERCEL,
    nodeEnv: process.env.NODE_ENV,
    publicUrl: process.env.PUBLIC_APP_URL,
    apiKey: process.env.RESEND_API_KEY,
    from: process.env.RESEND_FROM_EMAIL
  };
  try {
    process.env.VERCEL = "1";
    process.env.PUBLIC_APP_URL = "http://paste-vault.example.com";
    process.env.RESEND_API_KEY = "test-key";
    process.env.RESEND_FROM_EMAIL = "accounts@example.com";
    assert.throws(
      () => assertEmailDeliveryReady({ headers: {} }),
      (error) => error.status === 503 && /HTTPS/.test(error.message)
    );
  } finally {
    for (const [key, value] of Object.entries({
      VERCEL: previous.vercel,
      NODE_ENV: previous.nodeEnv,
      PUBLIC_APP_URL: previous.publicUrl,
      RESEND_API_KEY: previous.apiKey,
      RESEND_FROM_EMAIL: previous.from
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
