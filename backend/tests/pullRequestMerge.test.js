const test = require("node:test");
const assert = require("node:assert");

const engineService = require("../services/pythonEngineService");

let engineHandler = null;
let engineCalls = [];

// The controller captures runPythonEngine at require time, so the stub is
// installed before the controller module is loaded.
engineService.runPythonEngine = async request => {
    engineCalls.push(request);
    return engineHandler(request);
};

const PullRequest = require("../models/PullRequest");
const Repository = require("../models/Repository");
const RepositoryFile = require("../models/RepositoryFile");
const { mergePullRequest } = require("../controllers/pullRequestController");

const originalFindById = PullRequest.findById;
const originalRepositoryFindOne = Repository.findOne;
const originalFileFind = RepositoryFile.find;
const originalBulkWrite = RepositoryFile.bulkWrite;
const originalDeleteMany = RepositoryFile.deleteMany;

function createRes() {
    return {
        statusCode: 200,
        payload: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.payload = body;
            return this;
        }
    };
}

function createRequest(overrides = {}) {
    return {
        params: { id: "60f000000000000000000001" },
        body: {},
        user: { _id: "60f000000000000000000002" },
        ...overrides
    };
}

function createPullRequest(overrides = {}) {
    return {
        _id: "pr-1",
        repository: "repo-1",
        title: "Add merge engine",
        sourceBranch: "feature/merge-engine",
        targetBranch: "main",
        status: "open",
        reviewers: [],
        reviews: [],
        mergedBy: null,
        mergedAt: null,
        mergeCommitId: null,
        saveCalls: 0,
        async save() {
            this.saveCalls += 1;
        },
        async populate() {
            return this;
        },
        ...overrides
    };
}

function installMocks({ pullRequest, branches, handler }) {
    engineCalls = [];
    engineHandler = handler;

    PullRequest.findById = async () => pullRequest;
    Repository.findOne = async () => ({ _id: "repo-1", name: "demo" });
    RepositoryFile.find = () => ({ lean: async () => [] });
    RepositoryFile.bulkWrite = async () => ({ ok: 1 });
    RepositoryFile.deleteMany = async () => ({ ok: 1 });

    return { pullRequest, branches };
}

function defaultHandler(branchState = "feature/merge-engine") {
    return async request => {
        switch (request.action) {
            case "get_snapshot":
                return { files: {} };
            case "list_branches":
                return {
                    branches: [
                        { name: "main", current: branchState === "main" },
                        {
                            name: "feature/merge-engine",
                            current: branchState === "feature/merge-engine"
                        }
                    ]
                };
            case "switch_branch":
                return { branch: request.branch_name, files: { "README.md": "hi" } };
            case "merge":
                return {
                    status: "merged",
                    branch: "main",
                    source_branch: "feature/merge-engine",
                    commit_id: "abc123",
                    files: { "README.md": "hi" }
                };
            default:
                throw new Error(`Unexpected engine action: ${request.action}`);
        }
    };
}

test.afterEach(() => {
    PullRequest.findById = originalFindById;
    Repository.findOne = originalRepositoryFindOne;
    RepositoryFile.find = originalFileFind;
    RepositoryFile.bulkWrite = originalBulkWrite;
    RepositoryFile.deleteMany = originalDeleteMany;
});

test("merges an open pull request into its target branch", async () => {
    const pullRequest = createPullRequest();

    installMocks({ pullRequest, handler: defaultHandler() });

    const res = createRes();
    await mergePullRequest(createRequest(), res);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(pullRequest.status, "merged");
    assert.strictEqual(pullRequest.mergeCommitId, "abc123");
    assert.strictEqual(pullRequest.mergedBy, "60f000000000000000000002");
    assert.ok(pullRequest.mergedAt instanceof Date);
    assert.strictEqual(pullRequest.saveCalls, 1);
    assert.deepStrictEqual(
        engineCalls.map(call => call.action),
        ["list_branches", "get_snapshot", "list_branches", "switch_branch", "merge"]
    );
    assert.strictEqual(engineCalls[3].branch_name, "main");
    assert.strictEqual(res.payload.message, "Pull request merged successfully");
});

test("does not switch branches when the target branch is already checked out", async () => {
    const pullRequest = createPullRequest();

    installMocks({ pullRequest, handler: defaultHandler("main") });

    const res = createRes();
    await mergePullRequest(createRequest(), res);

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(
        engineCalls.map(call => call.action),
        ["list_branches", "get_snapshot", "list_branches", "merge"]
    );
});

test("fast-forwards and records the source commit", async () => {
    const pullRequest = createPullRequest();

    installMocks({
        pullRequest,
        handler: async request => {
            if (request.action === "merge") {
                return {
                    status: "fast_forward",
                    commit_id: "ff999",
                    branch: "main",
                    files: {}
                };
            }

            return defaultHandler("main")(request);
        }
    });

    const res = createRes();
    await mergePullRequest(createRequest(), res);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(pullRequest.status, "merged");
    assert.strictEqual(pullRequest.mergeCommitId, "ff999");
});

test("blocks the merge when the latest review requests changes", async () => {
    const pullRequest = createPullRequest({
        reviews: [
            { reviewer: "user-3", state: "approved" },
            { reviewer: "user-3", state: "changes_requested", body: "Fix it" }
        ]
    });

    installMocks({ pullRequest, handler: defaultHandler() });

    const res = createRes();
    await mergePullRequest(createRequest(), res);

    assert.strictEqual(res.statusCode, 409);
    assert.strictEqual(res.payload.blockingReview.state, "changes_requested");
    assert.strictEqual(pullRequest.status, "open");
    assert.strictEqual(engineCalls.length, 0);
});

test("force merge overrides a change request", async () => {
    const pullRequest = createPullRequest({
        reviews: [{ reviewer: "user-3", state: "changes_requested", body: "Fix it" }]
    });

    installMocks({ pullRequest, handler: defaultHandler() });

    const res = createRes();
    await mergePullRequest(createRequest({ body: { force: true } }), res);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(pullRequest.status, "merged");
});

test("restores the original branch and reports conflicts", async () => {
    const pullRequest = createPullRequest();

    installMocks({
        pullRequest,
        handler: async request => {
            if (request.action === "merge") {
                return {
                    status: "conflict",
                    source_branch: "feature/merge-engine",
                    target_branch: "main",
                    conflicts: [{ path: "engine/core/merge_engine.py" }]
                };
            }

            return defaultHandler()(request);
        }
    });

    const res = createRes();
    await mergePullRequest(createRequest(), res);

    assert.strictEqual(res.statusCode, 409);
    assert.strictEqual(res.payload.conflicts.length, 1);
    assert.strictEqual(pullRequest.status, "open");
    assert.strictEqual(pullRequest.saveCalls, 0);

    const switchBack = engineCalls.filter(call => call.action === "switch_branch");
    assert.strictEqual(switchBack.length, 2);
    assert.strictEqual(switchBack[1].branch_name, "feature/merge-engine");
});

test("refuses to merge a pull request that is not open", async () => {
    const pullRequest = createPullRequest({ status: "merged" });

    installMocks({ pullRequest, handler: defaultHandler() });

    const res = createRes();
    await mergePullRequest(createRequest(), res);

    assert.strictEqual(res.statusCode, 409);
    assert.match(res.payload.message, /Only open pull requests/);
    assert.strictEqual(engineCalls.length, 0);
});

test("returns 404 when the pull request does not exist", async () => {
    installMocks({ pullRequest: null, handler: defaultHandler() });

    const res = createRes();
    await mergePullRequest(createRequest(), res);

    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(engineCalls.length, 0);
});
