const baseArgument = process.argv[2] || process.env.SMOKE_BASE_URL || "https://paste-app-wine.vercel.app";
const baseUrl = new URL(baseArgument);

if (!["http:", "https:"].includes(baseUrl.protocol)) {
  throw new Error("SMOKE_BASE_URL must be an HTTP or HTTPS URL.");
}

const origin = baseUrl.origin;
const checks = [];
let failures = 0;

function add(name, passed, detail = "") {
  checks.push({ name, passed, detail });
  console.log((passed ? "PASS" : "FAIL") + " " + name + (detail ? " — " + detail : ""));
  if (!passed) failures += 1;
}

async function request(path, options = {}) {
  const response = await fetch(new URL(path, origin), {
    redirect: "manual",
    ...options
  });
  const text = await response.text();
  return { response, text };
}

const publicAndProtectedPages = [
  "/", "/about", "/help", "/privacy", "/terms",
  "/login", "/signup", "/verify-email", "/forgot-password", "/reset-password",
  "/dashboard", "/pastes", "/pastes/000000000000000000000000",
  "/analytics", "/compare", "/review", "/profile", "/settings",
  "/share/paste-vault-smoke-check"
];

for (const path of publicAndProtectedPages) {
  try {
    const { response, text } = await request(path);
    const isHtml = (response.headers.get("content-type") || "").includes("text/html");
    add("page " + path, response.status === 200 && isHtml, "HTTP " + response.status);
    if (path === "/") {
      add("global security headers", 
        response.headers.get("x-content-type-options") === "nosniff" &&
        response.headers.get("x-frame-options") === "DENY" &&
        response.headers.get("referrer-policy") === "strict-origin-when-cross-origin");
    }
    const noindexPaths = new Set([
      "/login", "/signup", "/verify-email", "/forgot-password", "/reset-password",
      "/dashboard", "/pastes", "/pastes/000000000000000000000000",
      "/analytics", "/compare", "/review", "/profile", "/settings",
      "/share/paste-vault-smoke-check"
    ]);
    if (noindexPaths.has(path)) {
      const value = response.headers.get("x-robots-tag") || "";
      add("noindex " + path, /noindex/i.test(value) && /nofollow/i.test(value), value || "missing header");
    }
    if (!isHtml) add("HTML content type " + path, false, "unexpected content type");
    if (!text.startsWith("<!doctype html>") && !text.startsWith("<!DOCTYPE html>")) {
      add("SPA document " + path, false, "HTML document marker not found");
    }
  } catch (error) {
    add("page " + path, false, error.message);
  }
}

const apiChecks = [
  { name: "session endpoint", method: "GET", path: "/api/auth/me", expected: 200 },
  { name: "login method guard", method: "GET", path: "/api/auth/login", expected: 405 },
  { name: "register method guard", method: "GET", path: "/api/auth/register", expected: 405 },
  { name: "snippet collection protected", method: "GET", path: "/api/pastes", expected: 401 },
  { name: "snippet item protected", method: "GET", path: "/api/pastes/000000000000000000000000", expected: 401 },
  { name: "revision restore protected", method: "GET", path: "/api/pastes/000000000000000000000000/restore", expected: 401 },
  { name: "folder collection protected", method: "GET", path: "/api/folders", expected: 401 },
  { name: "folder item protected", method: "GET", path: "/api/folders/000000000000000000000000", expected: 401 },
  { name: "analytics endpoint protected", method: "GET", path: "/api/stats", expected: 401 },
  { name: "revision queue protected", method: "GET", path: "/api/reviews", expected: 401 },
  { name: "export endpoint protected", method: "GET", path: "/api/export", expected: 401 },
  { name: "invalid share token", method: "GET", path: "/api/share/paste-vault-smoke-check", expected: 404 }
];

for (const check of apiChecks) {
  try {
    const { response } = await request(check.path, { method: check.method, headers: { Accept: "application/json" } });
    add(check.name, response.status === check.expected, "HTTP " + response.status + ", expected " + check.expected);
  } catch (error) {
    add(check.name, false, error.message);
  }
}

const safeAuthRequests = [
  {
    name: "invalid login credentials",
    path: "/api/auth/login",
    body: { email: "not-an-email", password: "invalid" },
    expected: 401
  },
  {
    name: "invalid registration payload",
    path: "/api/auth/register",
    body: {},
    expected: 400
  },
  {
    name: "invalid verification token",
    path: "/api/auth/verify",
    body: { token: "invalid" },
    expected: 400
  },
  {
    name: "invalid password reset token",
    path: "/api/auth/reset-password",
    body: { token: "invalid", password: "this-is-not-a-real-password" },
    expected: 400
  },
  {
    name: "forgot-password generic invalid-email response",
    path: "/api/auth/forgot-password",
    body: { email: "invalid" },
    expected: 200
  },
  {
    name: "resend-verification generic invalid-email response",
    path: "/api/auth/resend-verification",
    body: { email: "invalid" },
    expected: 200
  }
];

for (const check of safeAuthRequests) {
  try {
    const { response } = await request(check.path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(check.body)
    });
    add(check.name, response.status === check.expected, "HTTP " + response.status + ", expected " + check.expected);
  } catch (error) {
    add(check.name, false, error.message);
  }
}

try {
  const { response } = await request("/api/auth/logout", {
    method: "POST",
    headers: {
      Origin: "https://cross-origin-smoke.invalid",
      "Content-Type": "application/json"
    },
    body: "{}"
  });
  add("cross-origin mutation rejected", response.status === 403, "HTTP " + response.status);
} catch (error) {
  add("cross-origin mutation rejected", false, error.message);
}

try {
  const { response, text } = await request("/robots.txt");
  const complete = response.status === 200 &&
    text.includes("Disallow: /analytics") &&
    text.includes("Disallow: /compare");
  add("robots excludes authenticated analytics routes", complete, "HTTP " + response.status);
} catch (error) {
  add("robots excludes authenticated analytics routes", false, error.message);
}

console.log("\nProduction smoke checks: " + (checks.length - failures) + "/" + checks.length + " passed.");
console.log("These checks do not create accounts, modify user data, send email, or prove authenticated account journeys.");
process.exitCode = failures ? 1 : 0;
