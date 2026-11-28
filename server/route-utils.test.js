import test from "node:test";
import assert from "node:assert/strict";
import { createRouteHandler, normalizeRouteSegments } from "./route-utils.js";

test("maps a static API route into request path segments", async () => {
  const req = { query: { existing: "value" } };
  const expected = { ok: true };
  const handler = createRouteHandler((request) => {
    assert.deepEqual(request.query, { existing: "value", path: ["pastes", "123"] });
    return expected;
  }, ["pastes", "123"]);

  assert.equal(await handler(req, {}), expected);
});

test("resolves route segments from the incoming request", () => {
  const req = { query: { id: "abc" } };
  const handler = createRouteHandler((request) => request.query.path, (request) => [
    "pastes", request.query.id, "", null
  ]);

  assert.deepEqual(handler(req, {}), ["pastes", "abc"]);
});

test("rejects invalid handler and path configuration", () => {
  assert.throws(() => createRouteHandler(null, "pastes"), /handler function/);
  assert.throws(() => createRouteHandler(() => {}, 42), /route path/);
});


test("normalizes rewritten API paths into route segments", () => {
  assert.deepEqual(normalizeRouteSegments("pastes/abc123/restore"), ["pastes", "abc123", "restore"]);
  assert.deepEqual(normalizeRouteSegments(["auth", "password"]), ["auth", "password"]);
  assert.deepEqual(normalizeRouteSegments(["pastes/abc123", "", null]), ["pastes", "abc123"]);
  assert.deepEqual(normalizeRouteSegments(undefined), []);
});

test("supports a route resolver that reads the rewritten path", () => {
  const handler = createRouteHandler((request) => request.query.path, (request) => normalizeRouteSegments(request.query.route));
  assert.deepEqual(handler({ query: { route: "share/opaque-token" } }, {}), ["share", "opaque-token"]);
});
