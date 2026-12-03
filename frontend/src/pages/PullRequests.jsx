import { useEffect, useState } from "react";
import { fetchDashboardRepositories } from "../services/dashboardApi";
import { fetchBranches } from "../services/commitApi";
import { fetchPullRequests, createPullRequest } from "../services/pullRequestApi";
import PullRequestDetail from "../components/PullRequestDetail";
import "../PullRequests.css";

const FILTERS = ["open", "merged", "closed", "all"];

const readBranchNames = async (repositoryId) => {
    const data = await fetchBranches(repositoryId);
    const raw = data.branches;

    return Array.isArray(raw)
        ? raw
              .map(branch => (typeof branch === "string" ? branch : branch.name))
              .filter(Boolean)
        : Object.keys(raw || {});
};

const readPullRequests = async (repositoryId, status) => {
    const data = await fetchPullRequests(repositoryId, status);

    return Array.isArray(data.pullRequests) ? data.pullRequests : [];
};

function PullRequests() {
    const [repositories, setRepositories] = useState([]);
    const [selectedRepository, setSelectedRepository] = useState("");
    const [branches, setBranches] = useState([]);
    const [pullRequests, setPullRequests] = useState([]);
    const [statusFilter, setStatusFilter] = useState("open");
    const [selectedPullRequest, setSelectedPullRequest] = useState("");
    const [showCreateForm, setShowCreateForm] = useState(false);
    const [form, setForm] = useState({
        title: "",
        description: "",
        sourceBranch: "",
        targetBranch: ""
    });
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");
    const [reloadToken, setReloadToken] = useState(0);

    useEffect(() => {
        let active = true;

        const loadRepositories = async () => {
            try {
                const data = await fetchDashboardRepositories();
                const items = Array.isArray(data.repositories)
                    ? data.repositories
                    : [];

                if (!active) return;

                setRepositories(items);
                setSelectedRepository(current => {
                    const exists = items.some(
                        repo => String(repo._id || repo.id) === current
                    );

                    if (exists) return current;

                    return items.length
                        ? String(items[0]._id || items[0].id)
                        : "";
                });
            } catch (err) {
                if (active) setError(err.message);
            } finally {
                if (active) setLoading(false);
            }
        };

        loadRepositories();

        return () => {
            active = false;
        };
    }, []);

    useEffect(() => {
        let active = true;

        if (!selectedRepository) return undefined;

        const loadBranches = async () => {
            try {
                const names = await readBranchNames(selectedRepository);

                if (!active) return;

                setBranches(names);
                setForm(current => ({
                    ...current,
                    sourceBranch: names.includes(current.sourceBranch)
                        ? current.sourceBranch
                        : names.find(name => name !== "main") || names[0] || "",
                    targetBranch: names.includes(current.targetBranch)
                        ? current.targetBranch
                        : names.includes("main")
                            ? "main"
                            : names[0] || ""
                }));
            } catch (err) {
                if (active) setError(err.message);
            }
        };

        loadBranches();

        return () => {
            active = false;
        };
    }, [selectedRepository, reloadToken]);

    useEffect(() => {
        let active = true;

        const loadPullRequests = async () => {
            if (!selectedRepository) {
                if (active) setPullRequests([]);
                return;
            }

            try {
                const items = await readPullRequests(
                    selectedRepository,
                    statusFilter
                );

                if (active) setPullRequests(items);
            } catch (err) {
                if (active) setError(err.message);
            }
        };

        loadPullRequests();

        return () => {
            active = false;
        };
    }, [selectedRepository, statusFilter, reloadToken]);

    const handleCreate = async (event) => {
        event.preventDefault();

        if (!form.title.trim() || !form.sourceBranch || !form.targetBranch) {
            setError("A title, source branch and target branch are required.");
            return;
        }

        if (form.sourceBranch === form.targetBranch) {
            setError("Source and target branches must be different.");
            return;
        }

        try {
            setSaving(true);
            setError("");
            setMessage("");

            await createPullRequest({
                repositoryId: selectedRepository,
                title: form.title.trim(),
                description: form.description.trim(),
                sourceBranch: form.sourceBranch,
                targetBranch: form.targetBranch
            });

            setMessage("Pull request created successfully.");
            setForm(current => ({
                ...current,
                title: "",
                description: ""
            }));
            setShowCreateForm(false);
            setStatusFilter("open");
            setReloadToken(token => token + 1);
        } catch (err) {
            setError(err.message);
        } finally {
            setSaving(false);
        }
    };

    const handleSelect = (pullRequestId) => {
        setSelectedPullRequest(pullRequestId);
        setMessage("");
        setError("");
    };

    if (selectedPullRequest) {
        return (
            <PullRequestDetail
                pullRequestId={selectedPullRequest}
                onClose={() => {
                    setSelectedPullRequest("");
                    setReloadToken(token => token + 1);
                }}
                onChanged={() => setReloadToken(token => token + 1)}
            />
        );
    }

    return (
        <div className="pr-page">
            <div className="pr-page-header">
                <div>
                    <p className="eyebrow">COLLABORATION</p>
                    <h1>Pull Requests</h1>
                    <p>
                        Propose branch changes, collect reviews and merge
                        approved work into your target branch.
                    </p>
                </div>

                <button
                    className="primary-button"
                    onClick={() => setShowCreateForm(value => !value)}
                    disabled={!selectedRepository}
                >
                    {showCreateForm ? "Cancel" : "+ New Pull Request"}
                </button>
            </div>

            {loading ? (
                <div className="panel">Loading your repositories...</div>
            ) : repositories.length === 0 ? (
                <div className="panel">
                    <h3>No repositories found</h3>
                    <p>Create a repository before opening pull requests.</p>
                </div>
            ) : (
                <>
                    <div className="pr-toolbar panel">
                        <label htmlFor="pr-repository">Repository</label>

                        <select
                            id="pr-repository"
                            value={selectedRepository}
                            onChange={event => {
                                setSelectedRepository(event.target.value);
                                setSelectedPullRequest("");
                            }}
                        >
                            {repositories.map(repo => {
                                const id = String(repo._id || repo.id);

                                return (
                                    <option key={id} value={id}>
                                        {repo.name || "Untitled repository"}
                                    </option>
                                );
                            })}
                        </select>

                        <button
                            type="button"
                            onClick={() => setReloadToken(token => token + 1)}
                        >
                            Refresh
                        </button>
                    </div>

                    {showCreateForm && (
                        <form className="pr-create panel" onSubmit={handleCreate}>
                            <h3>Open a pull request</h3>

                            <label htmlFor="pr-title">Title</label>
                            <input
                                id="pr-title"
                                type="text"
                                maxLength={150}
                                value={form.title}
                                onChange={event =>
                                    setForm(current => ({
                                        ...current,
                                        title: event.target.value
                                    }))
                                }
                                placeholder="Add merge engine support"
                            />

                            <label htmlFor="pr-description">Description</label>
                            <textarea
                                id="pr-description"
                                rows={4}
                                maxLength={5000}
                                value={form.description}
                                onChange={event =>
                                    setForm(current => ({
                                        ...current,
                                        description: event.target.value
                                    }))
                                }
                                placeholder="What does this change and why?"
                            />

                            <div className="pr-create-branches">
                                <div>
                                    <label htmlFor="pr-source">Source branch</label>
                                    <select
                                        id="pr-source"
                                        value={form.sourceBranch}
                                        onChange={event =>
                                            setForm(current => ({
                                                ...current,
                                                sourceBranch: event.target.value
                                            }))
                                        }
                                    >
                                        {branches.map(branch => (
                                            <option key={branch} value={branch}>
                                                {branch}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <span className="pr-arrow">{"\u2192"}</span>

                                <div>
                                    <label htmlFor="pr-target">Target branch</label>
                                    <select
                                        id="pr-target"
                                        value={form.targetBranch}
                                        onChange={event =>
                                            setForm(current => ({
                                                ...current,
                                                targetBranch: event.target.value
                                            }))
                                        }
                                    >
                                        {branches.map(branch => (
                                            <option key={branch} value={branch}>
                                                {branch}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            <button
                                className="primary-button"
                                type="submit"
                                disabled={saving || branches.length < 2}
                            >
                                {saving ? "Creating..." : "Create pull request"}
                            </button>
                        </form>
                    )}

                    {error && (
                        <div className="pr-alert error" role="alert">
                            {error}
                        </div>
                    )}

                    {message && <div className="pr-alert success">{message}</div>}

                    <div className="pr-filters">
                        {FILTERS.map(filter => (
                            <button
                                key={filter}
                                className={
                                    statusFilter === filter
                                        ? "pr-filter active"
                                        : "pr-filter"
                                }
                                onClick={() => setStatusFilter(filter)}
                            >
                                {filter.charAt(0).toUpperCase() + filter.slice(1)}
                            </button>
                        ))}
                    </div>

                    {pullRequests.length === 0 ? (
                        <div className="panel pr-empty">
                            <div className="empty-icon">{"\u{1F500}"}</div>
                            <h3>
                                No {statusFilter === "all" ? "" : statusFilter} pull
                                requests
                            </h3>
                            <p>
                                Open a pull request to propose changes from a
                                branch and request a review.
                            </p>
                        </div>
                    ) : (
                        <div className="pr-list">
                            {pullRequests.map(pullRequest => (
                                <button
                                    key={pullRequest._id}
                                    className="pr-row"
                                    onClick={() => handleSelect(pullRequest._id)}
                                >
                                    <div className="pr-row-main">
                                        <div className="pr-row-title">
                                            <span
                                                className={`pr-status ${pullRequest.status}`}
                                            >
                                                {pullRequest.status}
                                            </span>
                                            <strong>{pullRequest.title}</strong>
                                        </div>

                                        <div className="pr-row-branches">
                                            <code>{pullRequest.sourceBranch}</code>
                                            <span>{"\u2192"}</span>
                                            <code>{pullRequest.targetBranch}</code>
                                        </div>
                                    </div>

                                    <div className="pr-row-meta">
                                        <span>
                                            {pullRequest.author?.name ||
                                                pullRequest.author?.username ||
                                                "Unknown author"}
                                        </span>
                                        <span>
                                            {(pullRequest.reviews || []).length} review(s)
                                        </span>
                                        <span>
                                            {new Date(
                                                pullRequest.createdAt
                                            ).toLocaleDateString()}
                                        </span>
                                    </div>
                                </button>
                            ))}
                        </div>
                    )}
                </>
            )}
        </div>
    );
}

export default PullRequests;
