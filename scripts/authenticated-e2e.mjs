const baseArgument = process.argv[2] || process.env.E2E_BASE_URL;
const email = process.env.E2E_TEST_EMAIL;
const password = process.env.E2E_TEST_PASSWORD;

if (!baseArgument || !email || !password) {
  console.error("Set E2E_BASE_URL, E2E_TEST_EMAIL and E2E_TEST_PASSWORD before running this authenticated test.");
  process.exit(2);
}

const baseUrl = new URL(baseArgument);
if (!["http:", "https:"].includes(baseUrl.protocol)) {
  throw new Error("E2E_BASE_URL must use HTTP or HTTPS.");
}

const cookies = new Map();
const origin = baseUrl.origin;
let pasteId = "";
let folderId = "";
let authenticated = false;
let failures = 0;

function check(name, passed, detail = "") {
  console.log((passed ? "PASS" : "FAIL") + " " + name + (detail ? " — " + detail : ""));
  if (!passed) failures += 1;
}

function cookieHeader() {
  return [...cookies.entries()].map(([name, value]) => name + "=" + value).join("; ");
}

function saveCookies(response) {
  const headers = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie")].filter(Boolean);
  for (const header of headers) {
    const pair = header.split(";", 1)[0];
    const separator = pair.indexOf("=");
    if (separator < 1) continue;
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    if (/max-age=0/i.test(header) || !value) cookies.delete(name);
    else cookies.set(name, value);
  }
}

async function request(path, { method = "GET", body, expected } = {}) {
  const headers = { Accept: "application/json" };
  if (method !== "GET") {
    headers.Origin = origin;
    headers["Content-Type"] = "application/json";
  }
  const existingCookies = cookieHeader();
  if (existingCookies) headers.Cookie = existingCookies;
  const response = await fetch(new URL(path, origin), {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000)
  });
  saveCookies(response);
  const payload = await response.json().catch(() => ({}));
  if (expected !== undefined) check(method + " " + path, response.status === expected, "HTTP " + response.status + ", expected " + expected);
  return { response, payload };
}

try {
  const login = await request("/api/auth/login", {
    method: "POST",
    body: { email, password }
  });
  check("verified test account login", login.response.status === 200 && Boolean(login.payload.user?.id));
  authenticated = login.response.status === 200;

  if (authenticated) {
    const me = await request("/api/auth/me", { expected: 200 });
    check("session resolves authenticated identity", Boolean(me.payload.user?.id));

    const suffix = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
    const createdFolder = await request("/api/folders", {
      method: "POST",
      body: { name: "E2E " + suffix, color: "blue" },
      expected: 201
    });
    folderId = createdFolder.payload.folder?.id || "";

    const createdPaste = await request("/api/pastes", {
      method: "POST",
      body: {
        title: "Authenticated E2E " + suffix,
        content: "int main() { return 0; }",
        language: "cpp",
        category: "solution",
        problemTitle: "Paste Vault E2E " + suffix,
        topic: "Testing",
        difficulty: "Easy",
        folderId,
        visibility: "private"
      },
      expected: 201
    });
    pasteId = createdPaste.payload.paste?.id || "";

    if (pasteId) {
      const item = await request("/api/pastes/" + encodeURIComponent(pasteId), { expected: 200 });
      check("created snippet is owned and readable", item.payload.paste?.id === pasteId);

      const updated = await request("/api/pastes/" + encodeURIComponent(pasteId), {
        method: "PATCH",
        body: { title: "Updated E2E " + suffix },
        expected: 200
      });
      check("snippet update creates a revision", Number(updated.payload.paste?.historyCount) >= 1);

      const reviewed = await request("/api/pastes/" + encodeURIComponent(pasteId) + "/review", {
        method: "POST",
        body: { rating: "good" },
        expected: 200
      });
      check("DSA review schedules its next due date", Boolean(reviewed.payload.review?.reviewDueAt));

      const listed = await request("/api/pastes?limit=10&page=1", { expected: 200 });
      check("snippet appears in authenticated library", (listed.payload.pastes || []).some((item) => item.id === pasteId));

      await request("/api/stats", { expected: 200 });
      await request("/api/reviews", { expected: 200 });
      await request("/api/export?page=1&limit=1", { expected: 200 });
    }

    if (folderId) {
      const folder = await request("/api/folders/" + encodeURIComponent(folderId), { expected: 405 });
      check("folder route rejects unsupported read method", folder.response.status === 405);
    }
  }
} catch (error) {
  check("authenticated E2E workflow completed", false, error.message);
} finally {
  if (authenticated) {
    if (pasteId) {
      try { await request("/api/pastes/" + encodeURIComponent(pasteId), { method: "DELETE" }); }
      catch (error) { console.error("Cleanup warning: snippet cleanup failed:", error.message); }
    }
    if (folderId) {
      try { await request("/api/folders/" + encodeURIComponent(folderId), { method: "DELETE" }); }
      catch (error) { console.error("Cleanup warning: collection cleanup failed:", error.message); }
    }
    try { await request("/api/auth/logout", { method: "POST" }); }
    catch (error) { console.error("Cleanup warning: logout failed:", error.message); }
  }
}

console.log("\nAuthenticated E2E checks: " + (failures ? "FAILED" : "PASSED") + " (" + failures + " failed assertions).");
process.exitCode = failures ? 1 : 0;
