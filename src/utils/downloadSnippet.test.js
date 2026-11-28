import test from "node:test";
import assert from "node:assert/strict";
import { getSnippetFilename } from "./downloadSnippet.js";

test("creates a safe filename with the language-specific extension", () => {
  assert.equal(getSnippetFilename("  Graph / BFS!! ", "cpp"), "graph-bfs.cpp");
  assert.equal(getSnippetFilename("Two Sum", "python"), "two-sum.py");
});

test("uses a safe fallback for missing titles and unknown languages", () => {
  assert.equal(getSnippetFilename("", "unknown-language"), "snippet.txt");
  assert.equal(getSnippetFilename("My Notes", "text"), "my-notes.txt");
});

test("limits generated slugs and strips unsafe punctuation", () => {
  const name = getSnippetFilename("A".repeat(100) + "../bad", "javascript");
  assert.equal(name.length, 67);
  assert.match(name, /^[a-z0-9-]+\.js$/);
});


test("uses an explicit file extension for every supported language", () => {
  const extensions = {
    bash: "sh", c: "c", cpp: "cpp", csharp: "cs", css: "css", dart: "dart",
    dockerfile: "dockerfile", go: "go", graphql: "graphql", html: "html",
    java: "java", javascript: "js", json: "json", jsx: "jsx", kotlin: "kt",
    lua: "lua", markdown: "md", perl: "pl", php: "php", powershell: "ps1",
    python: "py", r: "r", ruby: "rb", rust: "rs", scala: "scala", sql: "sql",
    swift: "swift", text: "txt", tsx: "tsx", typescript: "ts", xml: "xml", yaml: "yml"
  };
  for (const [language, extension] of Object.entries(extensions)) {
    assert.equal(getSnippetFilename("Sample", language), "sample." + extension);
  }
});
