const RATINGS = new Set(["again", "hard", "good", "easy"]);
const DAY_MS = 24 * 60 * 60 * 1000;

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

/**
 * Calculate the next spaced-repetition interval for a saved DSA solution.
 * This is an SM-2-inspired schedule, not a claim about measured mastery.
 */
export function scheduleReview(current = {}, rating, now = new Date()) {
  if (!RATINGS.has(rating)) throw invalid("Choose Again, Hard, Good, or Easy.");
  const previousInterval = Math.max(0, Number(current.reviewIntervalDays) || 0);
  const repetitions = Math.max(0, Number(current.reviewRepetitions) || 0);
  const ease = Math.min(3.5, Math.max(1.3, Number(current.reviewEaseFactor) || 2.5));
  let intervalDays;
  let nextRepetitions;
  let nextEase = ease;

  if (rating === "again") {
    intervalDays = 1;
    nextRepetitions = 0;
    nextEase = Math.max(1.3, ease - 0.2);
  } else if (rating === "hard") {
    intervalDays = repetitions === 0 ? 1 : Math.max(1, Math.ceil(previousInterval * 1.2));
    nextRepetitions = repetitions + 1;
    nextEase = Math.max(1.3, ease - 0.15);
  } else if (rating === "good") {
    intervalDays = repetitions === 0 ? 1 : repetitions === 1 ? 3 : Math.max(1, Math.ceil(previousInterval * ease));
    nextRepetitions = repetitions + 1;
  } else {
    intervalDays = repetitions === 0 ? 2 : repetitions === 1 ? 5 : Math.max(1, Math.ceil(previousInterval * ease * 1.3));
    nextRepetitions = repetitions + 1;
    nextEase = Math.min(3.5, ease + 0.15);
  }

  const reviewedAt = new Date(now);
  if (Number.isNaN(reviewedAt.getTime())) throw invalid("A valid review date is required.");
  return {
    reviewStatus: intervalDays <= 1 ? "learning" : "review",
    reviewIntervalDays: intervalDays,
    reviewRepetitions: nextRepetitions,
    reviewEaseFactor: Number(nextEase.toFixed(2)),
    lastReviewedAt: reviewedAt,
    reviewDueAt: new Date(reviewedAt.getTime() + intervalDays * DAY_MS)
  };
}

export function isReviewRating(value) {
  return RATINGS.has(value);
}
