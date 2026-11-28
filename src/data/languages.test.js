import test from "node:test";
import assert from "node:assert/strict";
import { LANGUAGE_OPTIONS, LANGUAGE_LABELS, LANGUAGES, getLanguageLabel } from "./languages.js";
import { LANGUAGES as API_LANGUAGES } from "../../server/validation.js";

test("language options expose unique identifiers and readable labels", () => {
  const values = LANGUAGE_OPTIONS.map((language) => language.value);
  assert.equal(new Set(values).size, values.length);
  assert.ok(LANGUAGE_OPTIONS.every((language) => language.label && language.value));
});

test("language labels cover core and additional programming languages", () => {
  assert.equal(getLanguageLabel("cpp"), "C++");
  assert.equal(getLanguageLabel("python"), "Python");
  assert.equal(getLanguageLabel("csharp"), "C#");
  assert.equal(getLanguageLabel("typescript"), "TypeScript");
  assert.ok(LANGUAGE_LABELS.graphql);
});


test("the frontend and backend use the same complete language catalog", () => {
  assert.equal(LANGUAGE_OPTIONS.length, 32);
  assert.deepEqual([...LANGUAGES].sort(), [...API_LANGUAGES].sort());
});
