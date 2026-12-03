import { useEffect, useState } from "react";
import {
    fetchPullRequest,
    fetchPullRequestComparison,
    mergePullRequest,
    closePullRequest,
    submitPullRequestReview,
    assignPullRequestReviewers
} from "../services/pullRequestApi";
import "../PullRequests.css";

const REVIEW_STATES = [
    { value: "approved", label: "Approve" },
    { value: "changes_requested", label: "Request changes" },
    { value: "commented", label: "Leave a comment" }
];

function DiffBody({ lines = [] }) {
    return (
        <div className="pr-diff">
            {lines.map((line, index) => {
                let className = "pr-diff-line";

                if (line.startsWith("+++") || line.startsWith("---")) {
                    className += " meta";
                } else if (line.startsWith("@@")) {
                    className += " hunk";
                } else if (line.startsWith("+")) {
                    className += " added";
                } else if (line.startsWith("-")) {
                    className += " removed";
                }

                return (
                    <div key={index} className={className}>
                        {line || " "}
                    </div>
                );
            })}
        </div>
    );
}

function PullRequestDetail({ pullRequestId, onClose, onChanged }) {
    const [pullRequest, setPullRequest] = useState(null);
    const [comparison, setComparison] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [comparisonError, setComparisonError] = useState("");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [reviewState, setReviewState] = useState("approved");
    const [reviewBody, setReviewBody] = useState("");
    const [mergeMessage, setMergeMessage] = useState("");
    const [blockingReview, setBlockingReview] = useState(null);
    const [conflicts, setConflicts] = useState([]);
    const [reviewerUsername, setReviewerUsername] = useState("");
    const [reloadToken, setReloadToken] = useState(0);

    useEffect(() => {
        let active = true;

        const load = async () => {
            try {
                setLoading(true);
                setError("");

                const data = await fetchPullRequest(pullRequestId);

                if (active) setPullRequest(data.pullRequest);
            } catch (err) {
                if (active) setError(err.message);
            } finally {
                if (active) setLoading(false);
            }

            try {
                const data = await fetchPullRequestComparison(pullRequestId);

                if (active) {
                    setComparison(data.comparison);
                    setComparisonError("");
                }
            } catch (err) {
                if (active) {
                    setComparison(null);
                    setComparisonError(err.message);
                }
            }
        };

        load();

        return () => {
            active = false;
        };
    }, [pullRequestId, reloadToken]);

    const refresh = async () => {
        setReloadToken(token => token + 1);

        if (onChanged) {
            await onChanged();
        }
    };

    const handleReview = async (event) => {
        event.preventDefault();

        try {
            setBusy(true);
            setError("");
            setMessage("");

            await submitPullRequestReview(pullRequestId, {
                state: reviewState,
                body: reviewBody
            });

            setReviewBody("");
            setMessage("Review submitted.");
            await refresh();
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    };

    const handleMerge = async (force = false) => {
        if (
            !force &&
            !window.confirm(
                `Merge "${pullRequest.sourceBranch}" into "${pullRequest.targetBranch}"?`
            )
        ) {
            return;
        }

        try {
            setBusy(true);
            setError("");
            setMessage("");
            setConflicts([]);
            setBlockingReview(null);

            const result = await mergePullRequest(pullRequestId, {
                message: mergeMessage.trim() || undefined,
                force
            });

            setMessage(result.message);
            setMergeMessage("");
            await refresh();
        } catch (err) {
            if (err.conflicts?.length) {
                setConflicts(err.conflicts);
            }

            if (err.blockingReview) {
                setBlockingReview(err.blockingReview);
            }

            setError(err.message);
        } finally {
            setBusy(false);
        }
    };

    const handleClose = async () => {
        if (!window.confirm("Close this pull request without merging?")) {
            return;
        }

        try {
            setBusy(true);
            setError("");
            setMessage("");

            const result = await closePullRequest(pullRequestId);
            setMessage(result.message);
            await refresh();
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    };

    const handleAddReviewer = async (event) => {
        event.preventDefault();

        const username = reviewerUsername.trim();

        if (!username) return;

        const existing = (pullRequest.reviewers || [])
            .map(reviewer => reviewer.username || reviewer)
            .filter(Boolean)
            .map(reviewer => String(reviewer).toLowerCase());

        try {
            setBusy(true);
            setError("");
            setMessage("");

            await assignPullRequestReviewers(pullRequestId, {
                reviewerUsernames: [...new Set([...existing, username.toLowerCase()])]
            });

            setReviewerUsername("");
            setMessage("Reviewers updated.");
            await refresh();
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    };

    if (loading) {
        return <div className="panel">Loading pull request...</div>;
    }

    if (!pullRequest) {
        return (
            <div className="panel">
                <p>{error || "Pull request not found."}</p>
                <button onClick={onClose}>Back to pull requests</button>
            </div>
        );
    }

    const reviews = pullRequest.reviews || [];

    return (
        <div className="pr-page">
            <button className="pr-back" onClick={onClose}>
                {"\u2190"} All pull requests
            </button>

            <div className="pr-detail-header panel">
                <div>
                    <span className={`pr-status ${pullRequest.status}`}>
                        {pullRequest.status}
                    </span>
                    <h1>{pullRequest.title}</h1>

                    <div className="pr-row-branches">
                        <code>{pullRequest.sourceBranch}</code>
                        <span>{"\u2192"}</span>
                        <code>{pullRequest.targetBranch}</code>
                    </div>

                    <p className="pr-detail-meta">
                        Opened by{" "}
                        {pullRequest.author?.name ||
                            pullRequest.author?.username ||
                            "unknown"}{" "}
                        on{" "}
                        {new Date(pullRequest.createdAt).toLocaleString()}
                        {pullRequest.mergedAt
                            ? ` · Merged ${new Date(
                                  pullRequest.mergedAt
                              ).toLocaleString()} by ${
                                  pullRequest.mergedBy?.name ||
                                  pullRequest.mergedBy?.username ||
                                  "owner"
                              }`
                            : ""}
                    </p>

                    {pullRequest.mergeCommitId && (
                        <p className="pr-detail-meta">
                            Merge commit: <code>{pullRequest.mergeCommitId}</code>
                        </p>
                    )}
                </div>

                <div className="pr-detail-actions">
                    {pullRequest.status === "open" && (
                        <button onClick={handleClose} disabled={busy}>
                            Close pull request
                        </button>
                    )}
                </div>
            </div>

            {error && (
                <div className="pr-alert error" role="alert">
                    {error}
                </div>
            )}

            {message && <div className="pr-alert success">{message}</div>}

            {conflicts.length > 0 && (
                <div className="pr-alert error">
                    <strong>Conflicting files</strong>
                    <ul>
                        {conflicts.map(conflict => (
                            <li key={conflict.path || conflict.file_path}>
                                {conflict.path || conflict.file_path}
                            </li>
                        ))}
                    </ul>
                    <p>
                        Resolve these in Branch Management, then retry the merge.
                    </p>
                </div>
            )}

            {pullRequest.description && (
                <div className="panel pr-description">
                    <h3>Description</h3>
                    <p>{pullRequest.description}</p>
                </div>
            )}

            <section className="panel pr-changes">
                <div className="pr-section-heading">
                    <h3>Changes</h3>
                    {comparison && (
                        <span>
                            {comparison.changed_file_count} file(s) ·{" "}
                            <span className="pr-additions">
                                +{comparison.additions}
                            </span>{" "}
                            <span className="pr-deletions">
                                {"\u2212"}
                                {comparison.deletions}
                            </span>
                        </span>
                    )}
                </div>

                {comparisonError ? (
                    <p className="pr-muted">{comparisonError}</p>
                ) : !comparison || comparison.changed_file_count === 0 ? (
                    <p className="pr-muted">
                        No differences between these branches.
                    </p>
                ) : (
                    <div className="pr-files">
                        {comparison.files.map(file => (
                            <details key={file.file_path} className="pr-file">
                                <summary>
                                    <span
                                        className={`pr-file-status ${file.status}`}
                                    >
                                        {file.status}
                                    </span>
                                    <code>{file.file_path}</code>
                                    <span className="pr-file-counts">
                                        +{file.additions} {"\u2212"}
                                        {file.deletions}
                                    </span>
                                </summary>

                                {file.binary ? (
                                    <p className="pr-muted">
                                        Binary file preview is unavailable.
                                    </p>
                                ) : (
                                    <DiffBody lines={file.diff} />
                                )}
                            </details>
                        ))}
                    </div>
                )}
            </section>

            <section className="panel pr-reviews">
                <div className="pr-section-heading">
                    <h3>Reviews</h3>
                    <span>{reviews.length} submitted</span>
                </div>

                <div className="pr-reviewers">
                    <strong>Reviewers:</strong>{" "}
                    {pullRequest.reviewers?.length
                        ? pullRequest.reviewers
                              .map(
                                  reviewer =>
                                      reviewer.name ||
                                      reviewer.username ||
                                      "reviewer"
                              )
                              .join(", ")
                        : "none assigned"}
                </div>

                {pullRequest.status === "open" && (
                    <form className="pr-reviewer-form" onSubmit={handleAddReviewer}>
                        <input
                            type="text"
                            value={reviewerUsername}
                            onChange={event =>
                                setReviewerUsername(event.target.value)
                            }
                            placeholder="Reviewer username"
                        />
                        <button type="submit" disabled={busy}>
                            Add reviewer
                        </button>
                    </form>
                )}

                {reviews.length === 0 ? (
                    <p className="pr-muted">No reviews submitted yet.</p>
                ) : (
                    <ul className="pr-review-list">
                        {reviews.map((review, index) => (
                            <li key={review._id || index}>
                                <div>
                                    <span className={`pr-review-state ${review.state}`}>
                                        {review.state.replace("_", " ")}
                                    </span>
                                    <strong>
                                        {review.reviewer?.name ||
                                            review.reviewer?.username ||
                                            "Reviewer"}
                                    </strong>
                                    <span className="pr-muted">
                                        {review.submittedAt
                                            ? new Date(
                                                  review.submittedAt
                                              ).toLocaleString()
                                            : ""}
                                    </span>
                                </div>
                                {review.body && <p>{review.body}</p>}
                            </li>
                        ))}
                    </ul>
                )}

                {pullRequest.status === "open" && (
                    <form className="pr-review-form" onSubmit={handleReview}>
                        <label htmlFor="pr-review-state">Your review</label>
                        <select
                            id="pr-review-state"
                            value={reviewState}
                            onChange={event => setReviewState(event.target.value)}
                        >
                            {REVIEW_STATES.map(state => (
                                <option key={state.value} value={state.value}>
                                    {state.label}
                                </option>
                            ))}
                        </select>

                        <textarea
                            rows={3}
                            value={reviewBody}
                            onChange={event => setReviewBody(event.target.value)}
                            placeholder="Leave review feedback"
                        />

                        <button type="submit" disabled={busy}>
                            Submit review
                        </button>
                    </form>
                )}
            </section>

            {pullRequest.status === "open" && (
                <section className="panel pr-merge">
                    <h3>Merge</h3>
                    <p className="pr-muted">
                        Merging switches to the target branch, applies the source
                        branch, and records the merge commit on this pull
                        request.
                    </p>

                    <input
                        type="text"
                        maxLength={200}
                        value={mergeMessage}
                        onChange={event => setMergeMessage(event.target.value)}
                        placeholder="Optional merge commit message"
                    />

                    <div className="pr-merge-actions">
                        <button
                            className="primary-button"
                            onClick={() => handleMerge(false)}
                            disabled={busy}
                        >
                            {busy ? "Working..." : "Merge pull request"}
                        </button>

                        {blockingReview && (
                            <button
                                className="pr-danger"
                                onClick={() => handleMerge(true)}
                                disabled={busy}
                            >
                                Merge anyway (force)
                            </button>
                        )}
                    </div>
                </section>
            )}
        </div>
    );
}

export default PullRequestDetail;
