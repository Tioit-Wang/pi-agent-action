import { expect, test } from "bun:test";
import { Octokit } from "@octokit/rest";
import { openMentionPullRequest } from "../src/github/operations/pull-request";
import { getUntrustedPrDisallowedTools } from "../src/github/validation/untrusted-pr";
import { updateCommentBody } from "../src/github/operations/comment-logic";
import {
  createMockContext,
  mockPullRequestCommentContext,
} from "./mockContext";

const context = createMockContext({
  inputs: { createPullRequest: true },
  entityNumber: 73,
});
const branch = "pi/issue-73-run";
const url = "https://github.com/test-owner/test-repo/pull/74";
const found = {
  head: { repo: { full_name: context.repository.full_name } },
  html_url: url,
};
const comparison = {
  ahead_by: 1,
  behind_by: 0,
  files: [{}],
  commits: [{ commit: { message: "fix: save edits\n\nPreserve user data." } }],
};

// Use real Octokit endpoint selection and serialization with a local transport.
function fixture(...responses: (object | number)[]) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  const github = new Octokit({
    request: {
      fetch: async (url: string, init: RequestInit) => {
        calls.push({
          method: init.method!,
          url: decodeURIComponent(url),
          body: init.body ? JSON.parse(String(init.body)) : undefined,
        });
        const next = responses.shift();
        if (next === undefined) throw new Error("Unexpected GitHub request");
        return Response.json(
          typeof next === "number" ? { message: "API rejected request" } : next,
          { status: typeof next === "number" ? next : 200 },
        );
      },
    },
  });
  return { github, calls };
}

test("a pushed issue change opens a linked PR and the tracking comment links to that PR", async () => {
  const { github, calls } = fixture({}, comparison, [], found);
  const pullRequestUrl = await openMentionPullRequest(
    github,
    context,
    "main",
    branch,
    true,
  );
  expect(pullRequestUrl).toBe(url);
  expect(calls[1]?.url).toContain("/compare/main...pi/issue-73-run");
  expect(calls[2]?.url).toContain("head=test-owner:pi/issue-73-run");
  expect(calls[3]).toMatchObject({
    method: "POST",
    body: {
      base: "main",
      head: branch,
      title: "fix: save edits",
      body: expect.stringContaining("Refs #73"),
    },
  });
  const comment = updateCommentBody({
    currentBody: "Done",
    pullRequestUrl,
    jobUrl: "https://github.com/test-owner/test-repo/actions/runs/1",
    actionFailed: false,
    executionDetails: null,
  });
  expect(comment).toContain("[View PR](" + url + ")");
  expect(comment).not.toContain("Create PR");
});

test("disabled, failed, existing PR and default branch runs cannot create another PR", async () => {
  const { github, calls } = fixture();
  expect(
    await openMentionPullRequest(
      github,
      createMockContext(),
      "main",
      branch,
      true,
    ),
  ).toBeUndefined();
  expect(
    await openMentionPullRequest(github, context, "main", branch, false),
  ).toBeUndefined();
  expect(
    await openMentionPullRequest(github, context, "main", undefined, true),
  ).toBeUndefined();
  expect(
    await openMentionPullRequest(
      github,
      { ...context, isPR: true },
      "main",
      branch,
      true,
    ),
  ).toBeUndefined();
  await expect(
    openMentionPullRequest(github, context, "release", "main", true),
  ).rejects.toThrow("base branch");
  expect(calls).toHaveLength(0);
});

test("no remote branch or no diff means no PR, permission errors and a stale base fail", async () => {
  for (const responses of [
    [404],
    [{}, { ...comparison, files: [] }],
    [{}, { ...comparison, ahead_by: 0 }],
  ]) {
    const { github, calls } = fixture(...responses);
    expect(
      await openMentionPullRequest(github, context, "main", branch, true),
    ).toBeUndefined();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  }
  for (const responses of [
    [403],
    [{}, { ...comparison, behind_by: 1 }],
    [{}, comparison, [], 403],
    [{}, comparison, [], 422, []],
  ]) {
    await expect(
      openMentionPullRequest(
        fixture(...responses).github,
        context,
        "main",
        branch,
        true,
      ),
    ).rejects.toThrow();
  }
});

test("reuse an open PR, including when a concurrent create wins", async () => {
  for (const responses of [
    [{}, comparison, [found]],
    [{}, comparison, [], 422, [found]],
  ]) {
    const { github, calls } = fixture(...responses);
    expect(
      await openMentionPullRequest(github, context, "main", branch, true),
    ).toBe(url);
    expect(calls.at(-1)?.method).toBe("GET");
  }
});

test("a PR comment can edit only a trusted same-repository topic branch", async () => {
  const pr = { ...mockPullRequestCommentContext, inputs: context.inputs };
  for (const [full_name, ref, permission, writable] of [
    [pr.repository.full_name, "topic", "write", true],
    [pr.repository.full_name, "main", "admin", false],
    ["fork/repo", "topic", "write", false],
    [pr.repository.full_name, "topic", "read", false],
  ] as const) {
    const { github } = fixture(
      { state: "open", head: { ref, repo: { full_name } } },
      { permission },
    );
    const denied = await getUntrustedPrDisallowedTools(github, pr);
    expect(denied.length === 0).toBe(writable);
  }
});

test("a closed PR cannot redirect an edit to a fresh branch", async () => {
  const pr = { ...mockPullRequestCommentContext, inputs: context.inputs };
  const { github } = fixture({
    state: "closed",
    head: { ref: "topic", repo: { full_name: pr.repository.full_name } },
  });
  expect(
    (await getUntrustedPrDisallowedTools(github, pr)).length,
  ).toBeGreaterThan(0);
});

test("only a verified Pi workflow can authorize follow-up on a bot-owned PR", async () => {
  const original = process.env.TRUSTED_MENTION_WORKFLOW;
  const path = ".github/workflows/pi.yml";
  process.env.TRUSTED_MENTION_WORKFLOW = path;
  try {
    const user = { id: 41898282, login: "github-actions[bot]" };
    const pr = {
      ...structuredClone(mockPullRequestCommentContext),
      inputs: context.inputs,
    };
    if (!("issue" in pr.payload))
      throw new Error("Expected a PR issue comment");
    Object.assign(pr.payload.issue.user, user);
    const head = {
      ref: "pi/issue-123-456-1",
      repo: { full_name: pr.repository.full_name },
    };
    const run = {
      path,
      event: "issue_comment",
      conclusion: "success",
      head_branch: "main",
      head_repository: head.repo,
      actor: { type: "User", login: "maintainer" },
    };
    for (const [origin, permission, writable] of [
      [run, "write", true],
      [{ ...run, path: ".github/workflows/other.yml" }, "write", false],
      [run, "read", false],
      [{ ...run, conclusion: "failure" }, "write", false],
      [404, "write", false],
    ] as const) {
      const { github } = fixture({ head, user, state: "open" }, origin, {
        permission,
      });
      expect(
        (await getUntrustedPrDisallowedTools(github, pr)).length === 0,
      ).toBe(writable);
    }
  } finally {
    if (original === undefined) delete process.env.TRUSTED_MENTION_WORKFLOW;
    else process.env.TRUSTED_MENTION_WORKFLOW = original;
  }
});
