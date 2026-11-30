import { useCallback, useEffect, useState } from "react";
import { BrainCircuit, CalendarClock, CheckCircle2, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import toast from "react-hot-toast";
import PageTitle from "../components/PageTitle";
import { getLanguageLabel } from "../data/languages.js";

function formatDueDate(value) {
  if (!value) return "New · ready to review";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Ready to review";
  return "Due " + date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export default function Review() {
  const [reviews, setReviews] = useState([]);
  const [summary, setSummary] = useState({ due: 0, returned: 0, reviewedToday: 0 });
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/reviews", { credentials: "same-origin", headers: { Accept: "application/json" } });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Unable to load your revision queue.");
      setReviews(result.reviews || []);
      setSummary(result.summary || { due: 0, returned: 0, reviewedToday: 0 });
    } catch (error) {
      toast.error(error.message || "Unable to load your revision queue.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  return (
    <>
      <PageTitle title="DSA revision planner" description="Review saved solutions on a spaced schedule." />
      <section className="review-intro">
        <div>
          <p className="eyebrow">SPACED REPETITION</p>
          <h1>Remember the patterns.<br /><span>Not just the answers.</span></h1>
          <p>Revisit saved DSA solutions before they fade from memory. Your next review date adapts to how difficult each solution felt.</p>
        </div>
        <div className="review-intro-icon"><BrainCircuit size={30} /></div>
      </section>

      <section className="review-summary-grid" aria-label="Revision summary">
        <article><span>Due now</span><strong>{summary.due}</strong><small>Solutions ready for revision</small></article>
        <article><span>Reviewed today</span><strong>{summary.reviewedToday}</strong><small>Reviews completed today</small></article>
        <article><span>In this queue</span><strong>{summary.returned}</strong><small>Showing up to 50 due solutions</small></article>
      </section>

      <div className="review-list-heading">
        <div><p className="eyebrow">YOUR REVISION QUEUE</p><h2>Ready when you are</h2></div>
        <button className="secondary-button" type="button" onClick={load} disabled={loading}><RefreshCw size={14} className={loading ? "analytics-spinning" : ""} /> Refresh</button>
      </div>

      {loading ? <div className="empty-panel" role="status">Preparing your revision queue…</div> : reviews.length ? (
        <section className="review-queue" aria-label="Solutions due for review">
          {reviews.map((item) => (
            <article className="review-queue-card" key={item.id}>
              <div className="review-queue-main">
                <div className="review-queue-meta">
                  <span className="review-language">{getLanguageLabel(item.language)}</span>
                  {item.difficulty && <span className={"difficulty-pill " + item.difficulty.toLowerCase()}>{item.difficulty}</span>}
                  <span className="review-due"><CalendarClock size={13} /> {formatDueDate(item.review?.dueAt)}</span>
                </div>
                <h3>{item.problemTitle || item.title}</h3>
                <p>{item.topic || "DSA solution"}{item.approach ? " · " + item.approach.slice(0, 150) : ""}</p>
                <small>{item.review?.repetitions ? item.review.repetitions + " successful review step(s)" : "First revision · build your recall"}</small>
              </div>
              <Link className="primary-button review-open-button" to={"/pastes/" + encodeURIComponent(item.id)}>Open & review</Link>
            </article>
          ))}
          {summary.due > reviews.length && <p className="review-queue-note">Showing the next 50 of {summary.due} due solutions. Review these to reveal more.</p>}
        </section>
      ) : (
        <div className="review-empty-state">
          <CheckCircle2 size={28} />
          <h2>You&apos;re all caught up.</h2>
          <p>Save more DSA solutions or come back when your next revision is due. Newly saved solutions enter the queue automatically.</p>
          <Link className="primary-button" to="/pastes">Open snippet library</Link>
        </div>
      )}
      <p className="review-disclaimer">Scheduling is an SM-2-inspired planning aid, not a validated measurement of mastery. Choose the rating that best reflects your recall.</p>
    </>
  );
}
