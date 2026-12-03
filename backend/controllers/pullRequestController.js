const PullRequest = require("../models/PullRequest");
const Repository = require("../models/Repository");
const RepositoryFile = require("../models/RepositoryFile");
const User = require("../models/User");
const { runPythonEngine } = require("../services/pythonEngineService");

async function findOwnedRepository(repositoryId, userId) {
    return Repository.findOne({
        _id: repositoryId,
        owner: userId
    });
}

function extractBranches(result) {
    if (Array.isArray(result)) return result;

    if (Array.isArray(result?.branches)) return result.branches;
    if (Array.isArray(result?.data?.branches)) return result.data.branches;

    throw new Error("Unexpected branch list returned by the version-control engine");
}

async function getRepositoryBranches(repositoryId) {
    const result = await runPythonEngine({
        action: "list_branches",
        repository_id: repositoryId.toString()
    });

    return extractBranches(result).map(branch =>
        typeof branch === "string" ? branch : branch.name
    ).filter(Boolean);
}

// Read the working tree and report files that differ from the last commit.
async function getWorkingTreeState(repositoryId) {
    const snapshot = await runPythonEngine({
        action: "get_snapshot",
        repository_id: repositoryId.toString()
    });

    const documents = await RepositoryFile.find({
        repository: repositoryId,
        type: "file"
    }).lean();

    const committedFiles = snapshot.files || {};
    const workingFiles = new Map(
        documents.map(file => [file.path, file.content || ""])
    );

    const allPaths = new Set([
        ...Object.keys(committedFiles),
        ...workingFiles.keys()
    ]);

    const dirtyFiles = [...allPaths].filter(filePath =>
        !Object.prototype.hasOwnProperty.call(committedFiles, filePath) ||
        !workingFiles.has(filePath) ||
        committedFiles[filePath] !== workingFiles.get(filePath)
    );

    return { committedFiles, dirtyFiles };
}

// Mirror a committed snapshot into the MongoDB working tree.
async function syncWorkingTree(repositoryId, files) {
    const repository = repositoryId;
    const desiredDocuments = new Map();

    for (const [filePath, content] of Object.entries(files || {})) {
        const parts = filePath.split("/");

        for (let i = 1; i < parts.length; i++) {
            const folderPath = parts.slice(0, i).join("/");

            desiredDocuments.set(folderPath, {
                repository,
                path: folderPath,
                name: parts[i - 1],
                type: "folder",
                content: "",
                size: 0
            });
        }

        desiredDocuments.set(filePath, {
            repository,
            path: filePath,
            name: parts[parts.length - 1],
            type: "file",
            content,
            size: Buffer.byteLength(content, "utf8")
        });
    }

    const desiredPaths = [...desiredDocuments.keys()];

    if (desiredDocuments.size > 0) {
        await RepositoryFile.bulkWrite(
            [...desiredDocuments.values()].map(document => ({
                updateOne: {
                    filter: { repository, path: document.path },
                    update: { $set: document },
                    upsert: true
                }
            }))
        );
    }

    await RepositoryFile.deleteMany({
        repository,
        path: { $nin: desiredPaths }
    });
}

async function getCurrentBranch(repositoryId) {
    const result = await runPythonEngine({
        action: "list_branches",
        repository_id: repositoryId.toString()
    });

    const current = extractBranches(result).find(
        branch => typeof branch === "object" && branch && branch.current
    );

    return current?.name || null;
}

// The newest review per reviewer decides whether merging is blocked.
function findBlockingReview(pullRequest) {
    const latestByReviewer = new Map();

    for (const review of pullRequest.reviews || []) {
        const reviewer = review.reviewer?._id ?? review.reviewer;
        latestByReviewer.set(String(reviewer), review);
    }

    for (const review of latestByReviewer.values()) {
        if (review.state === "changes_requested") {
            return review;
        }
    }

    return null;
}

// Create a pull request
exports.createPullRequest = async (req, res) => {
    try {
        const { repositoryId, title, description, sourceBranch, targetBranch } = req.body;

        if (
            !repositoryId ||
            typeof title !== "string" ||
            title.trim().length < 3 ||
            typeof sourceBranch !== "string" ||
            typeof targetBranch !== "string"
        ) {
            return res.status(400).json({
                message: "Repository, title, source branch and target branch are required"
            });
        }

        if (title.trim().length > 150) {
            return res.status(400).json({
                message: "Pull request title cannot exceed 150 characters"
            });
        }

        if (typeof description !== "undefined" &&
            (typeof description !== "string" || description.length > 5000)) {
            return res.status(400).json({
                message: "Description must be text with at most 5000 characters"
            });
        }

        const source = sourceBranch.trim();
        const target = targetBranch.trim();

        if (source === target) {
            return res.status(400).json({
                message: "Source and target branches must be different"
            });
        }

        const repository = await findOwnedRepository(
            repositoryId,
            req.user._id
        );

        if (!repository) {
            return res.status(404).json({
                message: "Repository not found"
            });
        }

        const branches = await getRepositoryBranches(repository._id);

        if (!branches.includes(source) || !branches.includes(target)) {
            return res.status(400).json({
                message: "Source or target branch does not exist",
                availableBranches: branches
            });
        }

        const existing = await PullRequest.findOne({
            repository: repository._id,
            sourceBranch: source,
            targetBranch: target,
            status: "open"
        });

        if (existing) {
            return res.status(409).json({
                message: "An open pull request already exists for these branches",
                pullRequest: existing
            });
        }

        const pullRequest = await PullRequest.create({
            repository: repository._id,
            author: req.user._id,
            title: title.trim(),
            description: description?.trim() || "",
            sourceBranch: source,
            targetBranch: target
        });

        return res.status(201).json({
            message: "Pull request created successfully",
            pullRequest
        });
    } catch (error) {
        console.error("Pull request creation failed:", error);

        return res.status(500).json({
            message: "Failed to create pull request"
        });
    }
};

// List pull requests belonging to an owned repository
exports.getPullRequests = async (req, res) => {
    try {
        const repository = await findOwnedRepository(
            req.params.repositoryId,
            req.user._id
        );

        if (!repository) {
            return res.status(404).json({
                message: "Repository not found"
            });
        }

        const filter = {
            repository: repository._id
        };

        const status = req.query.status;

        if (status) {
            if (!["open", "closed", "merged"].includes(status)) {
                return res.status(400).json({
                    message: "Invalid pull request status"
                });
            }

            filter.status = status;
        }

        const pullRequests = await PullRequest.find(filter)
            .populate("author", "name username")
            .populate("reviewers", "name username")
            .sort({ createdAt: -1 });

        return res.json({
            count: pullRequests.length,
            pullRequests
        });
    } catch (error) {
        console.error("Pull request listing failed:", error);

        return res.status(500).json({
            message: "Failed to retrieve pull requests"
        });
    }
};

// View one pull request
exports.getPullRequest = async (req, res) => {
    try {
        const pullRequest = await PullRequest.findById(req.params.id)
            .populate("author", "name username")
            .populate("reviewers", "name username")
            .populate("mergedBy", "name username");

        if (!pullRequest) {
            return res.status(404).json({
                message: "Pull request not found"
            });
        }

        const repository = await findOwnedRepository(
            pullRequest.repository,
            req.user._id
        );

        if (!repository) {
            return res.status(404).json({
                message: "Pull request not found"
            });
        }

        return res.json({ pullRequest });
    } catch (error) {
        console.error("Pull request retrieval failed:", error);

        return res.status(500).json({
            message: "Failed to retrieve pull request"
        });
    }
};

// Close an open pull request
exports.closePullRequest = async (req, res) => {
    try {
        const pullRequest = await PullRequest.findById(req.params.id);

        if (!pullRequest) {
            return res.status(404).json({
                message: "Pull request not found"
            });
        }

        const repository = await findOwnedRepository(
            pullRequest.repository,
            req.user._id
        );

        if (!repository) {
            return res.status(404).json({
                message: "Pull request not found"
            });
        }

        if (pullRequest.status !== "open") {
            return res.status(409).json({
                message: "Only open pull requests can be closed"
            });
        }

        pullRequest.status = "closed";
        pullRequest.closedAt = new Date();

        await pullRequest.save();

        return res.json({
            message: "Pull request closed successfully",
            pullRequest
        });
    } catch (error) {
        console.error("Pull request closure failed:", error);

        return res.status(500).json({
            message: "Failed to close pull request"
        });
    }
};

// Compare the source and target branches of a pull request
exports.getPullRequestComparison = async (req, res) => {
    try {
        const pullRequest = await PullRequest.findById(req.params.id);

        if (!pullRequest) {
            return res.status(404).json({
                message: "Pull request not found"
            });
        }

        const repository = await findOwnedRepository(
            pullRequest.repository,
            req.user._id
        );

        if (!repository) {
            return res.status(404).json({
                message: "Pull request not found"
            });
        }

        const comparison = await runPythonEngine({
            action: "compare_branches",
            repository_id: repository._id.toString(),
            source_branch: pullRequest.sourceBranch,
            target_branch: pullRequest.targetBranch
        });

        return res.status(200).json({
            pullRequestId: pullRequest._id,
            title: pullRequest.title,
            status: pullRequest.status,
            comparison
        });

    } catch (error) {
        console.error("Pull request comparison failed:", error);

        return res.status(400).json({
            message: "Failed to compare pull request branches",
            error: error.message
        });
    }
};

// Assign reviewers to a pull request (repository owner only)
exports.assignPullRequestReviewers = async (req, res) => {
    try {
        let { reviewerIds } = req.body;
        const { reviewerUsernames } = req.body;

        // Reviewers can be supplied by username, which the UI uses.
        if (Array.isArray(reviewerUsernames)) {
            if (typeof reviewerIds !== "undefined") {
                return res.status(400).json({
                    message: "Provide either reviewer IDs or reviewer usernames, not both"
                });
            }

            if (
                reviewerUsernames.length < 1 ||
                reviewerUsernames.length > 10 ||
                reviewerUsernames.some(username =>
                    typeof username !== "string" || !username.trim()
                )
            ) {
                return res.status(400).json({
                    message: "Provide between 1 and 10 reviewer usernames"
                });
            }

            const usernames = [
                ...new Set(
                    reviewerUsernames.map(username =>
                        username.trim().toLowerCase()
                    )
                )
            ];

            const accounts = await User.find({
                username: { $in: usernames }
            }).select("_id username");

            if (accounts.length !== usernames.length) {
                return res.status(400).json({
                    message: "One or more reviewer usernames do not exist"
                });
            }

            reviewerIds = accounts.map(account => account._id.toString());
        }

        if (
            !Array.isArray(reviewerIds) ||
            reviewerIds.length < 1 ||
            reviewerIds.length > 10 ||
            reviewerIds.some(id => typeof id !== "string")
        ) {
            return res.status(400).json({
                message: "Provide between 1 and 10 reviewer IDs"
            });
        }

        const uniqueIds = [...new Set(reviewerIds)];

        if (uniqueIds.length !== reviewerIds.length) {
            return res.status(400).json({
                message: "Duplicate reviewers are not allowed"
            });
        }

        const pullRequest = await PullRequest.findById(req.params.id);

        if (!pullRequest) {
            return res.status(404).json({
                message: "Pull request not found"
            });
        }

        const repository = await findOwnedRepository(
            pullRequest.repository,
            req.user._id
        );

        if (!repository) {
            return res.status(404).json({
                message: "Pull request not found"
            });
        }

        if (pullRequest.status !== "open") {
            return res.status(409).json({
                message: "Reviewers can only be assigned to open pull requests"
            });
        }

        if (uniqueIds.some(id => id === req.user._id.toString())) {
            return res.status(400).json({
                message: "Repository owners cannot assign themselves as reviewers"
            });
        }

        const users = await User.find({
            _id: { $in: uniqueIds }
        }).select("_id");

        if (users.length !== uniqueIds.length) {
            return res.status(400).json({
                message: "One or more reviewer accounts do not exist"
            });
        }

        pullRequest.reviewers = users.map(user => user._id);
        await pullRequest.save();

        await pullRequest.populate("reviewers", "name username");

        return res.json({
            message: "Pull Request reviewers assigned successfully",
            reviewers: pullRequest.reviewers
        });

    } catch (error) {
        console.error("Reviewer assignment failed:", error);

        return res.status(400).json({
            message: "Failed to assign reviewers",
            error: error.message
        });
    }
};


// Submit a Pull Request review (assigned reviewers only)
exports.submitPullRequestReview = async (req, res) => {
    try {
        const { state, body = "" } = req.body;

        const allowedStates = [
            "approved",
            "changes_requested",
            "commented"
        ];

        if (!allowedStates.includes(state)) {
            return res.status(400).json({
                message: "Review state must be approved, changes_requested or commented"
            });
        }

        if (typeof body !== "string" || body.length > 5000) {
            return res.status(400).json({
                message: "Review comment must be text with at most 5000 characters"
            });
        }

        if (state === "changes_requested" && !body.trim()) {
            return res.status(400).json({
                message: "A comment is required when requesting changes"
            });
        }

        const pullRequest = await PullRequest.findById(req.params.id);

        if (!pullRequest) {
            return res.status(404).json({
                message: "Pull request not found"
            });
        }

        const assignedReviewer = pullRequest.reviewers.some(
            reviewer => reviewer.toString() === req.user._id.toString()
        );

        if (!assignedReviewer) {
            return res.status(403).json({
                message: "Only assigned reviewers can submit reviews"
            });
        }

        if (pullRequest.status !== "open") {
            return res.status(409).json({
                message: "Reviews can only be submitted for open pull requests"
            });
        }

        const review = {
            reviewer: req.user._id,
            state,
            body: body.trim(),
            submittedAt: new Date()
        };

        pullRequest.reviews.push(review);
        await pullRequest.save();

        return res.status(201).json({
            message: "Pull Request review submitted successfully",
            review: pullRequest.reviews[pullRequest.reviews.length - 1]
        });

    } catch (error) {
        console.error("Review submission failed:", error);

        return res.status(400).json({
            message: "Failed to submit Pull Request review",
            error: error.message
        });
    }
};

// List pull requests across every repository owned by the signed-in user
exports.getAllPullRequests = async (req, res) => {
    try {
        const repositories = await Repository.find({
            owner: req.user._id
        }).select("_id");

        const filter = {
            repository: { $in: repositories.map(repository => repository._id) }
        };

        const status = req.query.status;

        if (status) {
            if (!["open", "closed", "merged"].includes(status)) {
                return res.status(400).json({
                    message: "Invalid pull request status"
                });
            }

            filter.status = status;
        }

        const pullRequests = await PullRequest.find(filter)
            .populate("author", "name username")
            .populate("repository", "name")
            .sort({ updatedAt: -1 });

        return res.json({
            count: pullRequests.length,
            pullRequests
        });
    } catch (error) {
        console.error("Pull request listing failed:", error);

        return res.status(500).json({
            message: "Failed to retrieve pull requests"
        });
    }
};

// Merge an open pull request into its target branch
exports.mergePullRequest = async (req, res) => {
    try {
        const pullRequest = await PullRequest.findById(req.params.id);

        if (!pullRequest) {
            return res.status(404).json({
                message: "Pull request not found"
            });
        }

        const repository = await findOwnedRepository(
            pullRequest.repository,
            req.user._id
        );

        if (!repository) {
            return res.status(404).json({
                message: "Pull request not found"
            });
        }

        if (pullRequest.status !== "open") {
            return res.status(409).json({
                message: `Only open pull requests can be merged (current status: ${pullRequest.status})`
            });
        }

        const { message, force } = req.body || {};

        if (
            typeof message !== "undefined" &&
            (typeof message !== "string" || message.length > 200)
        ) {
            return res.status(400).json({
                message: "Merge message must be text with at most 200 characters"
            });
        }

        const blockingReview = findBlockingReview(pullRequest);

        if (blockingReview && force !== true) {
            return res.status(409).json({
                message: "A reviewer requested changes. Address the feedback or confirm a force merge.",
                blockingReview
            });
        }

        const branches = await getRepositoryBranches(repository._id);

        if (
            !branches.includes(pullRequest.sourceBranch) ||
            !branches.includes(pullRequest.targetBranch)
        ) {
            return res.status(409).json({
                message: "The source or target branch no longer exists",
                availableBranches: branches
            });
        }

        const { dirtyFiles } = await getWorkingTreeState(repository._id);

        if (dirtyFiles.length > 0) {
            return res.status(409).json({
                message: "Commit or discard working-tree changes before merging.",
                dirtyFiles
            });
        }

        const originalBranch = await getCurrentBranch(repository._id);
        const switchedToTarget = originalBranch !== pullRequest.targetBranch;

        if (switchedToTarget) {
            const switchResult = await runPythonEngine({
                action: "switch_branch",
                repository_id: repository._id.toString(),
                branch_name: pullRequest.targetBranch
            });

            await syncWorkingTree(repository._id, switchResult.files || {});
        }

        let mergeResult;

        try {
            mergeResult = await runPythonEngine({
                action: "merge",
                repository_id: repository._id.toString(),
                source_branch: pullRequest.sourceBranch,
                message: message?.trim() ||
                    `Merge pull request "${pullRequest.title}" (${pullRequest.sourceBranch} into ${pullRequest.targetBranch})`
            });
        } catch (error) {
            if (switchedToTarget && originalBranch) {
                const restore = await runPythonEngine({
                    action: "switch_branch",
                    repository_id: repository._id.toString(),
                    branch_name: originalBranch
                });

                await syncWorkingTree(repository._id, restore.files || {});
            }

            throw error;
        }

        if (mergeResult.status === "conflict") {
            // Leave the target branch exactly as it was before the attempt.
            if (switchedToTarget && originalBranch) {
                const restore = await runPythonEngine({
                    action: "switch_branch",
                    repository_id: repository._id.toString(),
                    branch_name: originalBranch
                });

                await syncWorkingTree(repository._id, restore.files || {});
            }

            return res.status(409).json({
                message: "Merge conflicts detected. Resolve them in Branch Management and retry the merge.",
                conflicts: mergeResult.conflicts || [],
                merge: mergeResult
            });
        }

        if (mergeResult.status === "merged" || mergeResult.status === "fast_forward") {
            await syncWorkingTree(repository._id, mergeResult.files || {});
        }

        pullRequest.status = "merged";
        pullRequest.mergedBy = req.user._id;
        pullRequest.mergedAt = new Date();
        pullRequest.mergeCommitId = mergeResult.commit_id || null;

        await pullRequest.save();

        await pullRequest.populate("author", "name username");
        await pullRequest.populate("reviewers", "name username");
        await pullRequest.populate("mergedBy", "name username");

        return res.json({
            message: mergeResult.status === "up_to_date"
                ? "The target branch already contains these changes. Pull request marked as merged."
                : "Pull request merged successfully",
            merge: mergeResult,
            pullRequest
        });
    } catch (error) {
        console.error("Pull request merge failed:", error);

        return res.status(400).json({
            message: "Failed to merge pull request",
            error: error.message
        });
    }
};
