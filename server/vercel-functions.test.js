import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const apiRoot = fileURLToPath(new URL("../api/", import.meta.url));

function listJavaScriptFiles(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relativePath = prefix ? join(prefix, entry.name) : entry.name;
    const absolutePath = join(directory, entry.name);
    if (entry.isDirectory()) return listJavaScriptFiles(absolutePath, relativePath);
    return entry.isFile() && entry.name.endsWith(".js")
      ? [relativePath.split(sep).join("/")]
      : [];
  });
}

test("the Vercel deployment uses one API function entry point", () => {
  assert.deepEqual(listJavaScriptFiles(apiRoot).sort(), ["index.js"]);
});
