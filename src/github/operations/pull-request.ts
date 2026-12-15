import type { Octokit } from "@octokit/rest";
import type { ParsedGitHubContext } from "../context";
import { redactSecrets } from "../utils/sanitizer";

/** Only a successful tag session on a new branch can publish a PR. */
export async function openMentionPullRequest(
  github: Octokit,
  context: ParsedGitHubContext,
  base: string,
  branch: string | undefined,
  success: boolean,
) {
  if (!context.inputs.createPullRequest || context.isPR || !success || !branch)
    return;
  const { owner, repo } = context.repository;
  if (branch === base || branch === context.repository.default_branch) {
    throw new Error("Refusing to publish a base branch as a Pi change");
  }

  // Questions leave a local branch only. Only a pushed, nonempty diff counts.
  try {
    await github.repos.getBranch({ owner, repo, branch });
  } catch (error) {
    if ((error as { status?: number }).status === 404) return;
    throw error;
  }
  const { data: comparison } = await github.repos.compareCommitsWithBasehead({
    owner,
    repo,
    basehead: `${base}...${branch}`,
  });
  if (!comparison.ahead_by || !comparison.files?.length) return;
  if (comparison.behind_by) {
    throw new Error(
      "The Pi branch is behind its base. Refresh it before opening a PR.",
    );
  }
  const head = `${owner}:${branch}`;
  const findOpen = async () => {
    const { data } = await github.pulls.list({
      owner,
      repo,
      head,
      base,
      state: "open",
    });
    return data.find(
      (pr) => pr.head.repo?.full_name === context.repository.full_name,
    );
  };
  const existing = await findOpen();
  if (existing) return existing.html_url;

  const subject = comparison.commits
    .at(-1)
    ?.commit.message.split(/\r?\n/)[0]
    ?.trim();
  const reference = `#${context.entityNumber}`;
  try {
    const { data } = await github.pulls.create({
      owner,
      repo,
      base,
      head: branch,
      title: redactSecrets(
        subject?.slice(0, 180) || `Pi changes for ${reference}`,
      ),
      body: `Refs ${reference}\n\nRequested by @${context.actor} in ${reference}. See the tracking comment for the changes and validation.`,
    });
    return data.html_url;
  } catch (error) {
    // A second run can win the race between list and create.
    if ((error as { status?: number }).status === 422) {
      const concurrent = await findOpen();
      if (concurrent) return concurrent.html_url;
    }
    throw error;
  }
}
