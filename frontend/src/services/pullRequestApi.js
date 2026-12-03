const API_URL = "http://localhost:5000/api/pull-requests";

const getHeaders = () => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${localStorage.getItem("forgex_token")}`
});

const request = async (path, options = {}) => {
    const response = await fetch(`${API_URL}${path}`, {
        ...options,
        headers: getHeaders()
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        const error = new Error(data.message || "Pull request request failed");

        error.status = response.status;
        error.details = data;
        error.conflicts = data.conflicts;
        error.dirtyFiles = data.dirtyFiles;
        error.blockingReview = data.blockingReview;

        throw error;
    }

    return data;
};

// List pull requests for one repository
export const fetchPullRequests = async (repositoryId, status) => {
    const query = status && status !== "all" ? `?status=${status}` : "";

    return request(`/repository/${repositoryId}${query}`);
};

// List pull requests across every repository the user owns
export const fetchAllPullRequests = async (status) => {
    const query = status ? `?status=${status}` : "";

    return request(`/${query}`);
};

export const fetchPullRequest = async (pullRequestId) =>
    request(`/${pullRequestId}`);

export const fetchPullRequestComparison = async (pullRequestId) =>
    request(`/${pullRequestId}/compare`);

export const createPullRequest = async (pullRequest) =>
    request("", {
        method: "POST",
        body: JSON.stringify(pullRequest)
    });

export const closePullRequest = async (pullRequestId) =>
    request(`/${pullRequestId}/close`, { method: "PATCH" });

export const mergePullRequest = async (pullRequestId, options = {}) =>
    request(`/${pullRequestId}/merge`, {
        method: "POST",
        body: JSON.stringify(options)
    });

export const submitPullRequestReview = async (pullRequestId, review) =>
    request(`/${pullRequestId}/reviews`, {
        method: "POST",
        body: JSON.stringify(review)
    });

export const assignPullRequestReviewers = async (pullRequestId, reviewers) =>
    request(`/${pullRequestId}/reviewers`, {
        method: "PATCH",
        body: JSON.stringify(reviewers)
    });
