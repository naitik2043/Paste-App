import test from "node:test";
import assert from "node:assert/strict";
import { scheduleReview } from "./review-scheduler.js";

const NOW = new Date("2026-11-30T12:00:00.000Z");

test("starts a new solution with a one-day learning interval after Good", () => {
  const next = scheduleReview({}, "good", NOW);
  assert.equal(next.reviewStatus, "learning");
  assert.equal(next.reviewIntervalDays, 1);
  assert.equal(next.reviewRepetitions, 1);
  assert.equal(next.reviewEaseFactor, 2.5);
  assert.equal(next.reviewDueAt.toISOString(), "2026-12-01T12:00:00.000Z");
});

test("grows Good intervals using the ease factor", () => {
  const next = scheduleReview({
    reviewIntervalDays: 3,
    reviewRepetitions: 2,
    reviewEaseFactor: 2.5
  }, "good", NOW);
  assert.equal(next.reviewIntervalDays, 8);
  assert.equal(next.reviewRepetitions, 3);
});

test("Easy grows the interval faster and modestly raises ease", () => {
  const next = scheduleReview({
    reviewIntervalDays: 5,
    reviewRepetitions: 2,
    reviewEaseFactor: 2.5
  }, "easy", NOW);
  assert.equal(next.reviewIntervalDays, 17);
  assert.equal(next.reviewEaseFactor, 2.65);
});

test("Again resets repetitions and reduces ease without dropping below the floor", () => {
  const next = scheduleReview({
    reviewIntervalDays: 21,
    reviewRepetitions: 5,
    reviewEaseFactor: 1.35
  }, "again", NOW);
  assert.equal(next.reviewIntervalDays, 1);
  assert.equal(next.reviewRepetitions, 0);
  assert.equal(next.reviewEaseFactor, 1.3);
});

test("Hard uses a conservative interval and reduces ease", () => {
  const next = scheduleReview({
    reviewIntervalDays: 10,
    reviewRepetitions: 3,
    reviewEaseFactor: 2.5
  }, "hard", NOW);
  assert.equal(next.reviewIntervalDays, 12);
  assert.equal(next.reviewEaseFactor, 2.35);
});

test("rejects unsupported ratings and invalid dates", () => {
  assert.throws(() => scheduleReview({}, "perfect", NOW), /Again, Hard, Good, or Easy/);
  assert.throws(() => scheduleReview({}, "good", new Date("invalid")), /valid review date/);
});
