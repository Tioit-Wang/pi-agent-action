# Usage

## Two modes

The action picks a mode from the event; you do not set it.

**Tag mode** handles mentions in issue bodies, issue comments and PR reviews,
plus assignee and label triggers. It posts a tracking comment and can implement
an explicit change request when the workflow grants editing tools.

**Agent mode** runs an explicit workflow prompt on the checkout provided by
the workflow. It returns action outputs.

`track_progress: true` forces tag mode with a live checklist comment on
`pull_request` and `issues` events.

### Publishing mention changes

For trusted commenters, grant `contents: write`, `issues: write` and
`pull-requests: write`. Set `allowed_tools: read,grep,find,ls,bash,edit,write`
and `create_pull_request: "true"`. Keep the default actor and untrusted PR
restrictions. Only use these tools with trusted checkouts and reviewers.
Use a unique `branch_name_template` per run for concurrent issue requests.

On an issue the agent commits and pushes to its assigned branch. The action
checks the remote diff, requires an up-to-date base, and opens or reuses a PR.
It publishes the URL in the comment and `pull_request_url`. No push or an
empty diff produces no PR. An API error fails the run. An open same-repository
PR receives commits on its own topic branch. Forks and the default branch
stay read-only. The option defaults to false, preserving the compare link.

When using `GITHUB_TOKEN`, enable **Allow GitHub Actions to create and approve
pull requests** in the repository Actions settings. GitHub limits workflows
triggered by this token. To run downstream CI automatically for bot pushes,
pass a narrowly scoped GitHub App installation token as `github_token`.

## Triggers

| Trigger | Input | Default |
| --- | --- | --- |
| Mention | `trigger_phrase` | `@pi` |
| Assignee | `assignee_trigger` | – (set `pi` to enable) |
| Label | `label_trigger` | `pi` |
| Automation | `prompt` on any event | – |

Mentions are matched in issue bodies, issue comments and review comments.
Assignments apply to `issues: [assigned]`; labels to `issues: [labeled]` and
`pull_request: [labeled]`.

## Inputs

See the [README](../README.md#inputs) for the full table. The ones that change
behaviour most:

| Input | Effect |
| --- | --- |
| `no_tools` | No tools at all. Use for classification and Q&A on untrusted text. |
| `allowed_tools` / `disallowed_tools` | Comma-separated Pi tool names: `read`, `grep`, `find`, `ls`, `bash`, `edit`, `write`. |
| `max_turns` | Hard cap on assistant turns. Empty, `0` or a negative value means no limit. |
| `json_schema` | Schema appended to the prompt; the object is extracted from the final reply. |
| `pi_args` | Extra CLI flags, e.g. `--thinking high`. Plain words only; shell operators are rejected. |
| `trust_project_files` | Load project `.pi/` configuration. Leave false for untrusted content. |
| `restrict_untrusted_prs` | Default `true`. Removes `bash`, `edit`, `write` on untrusted PR checkouts. |
| `progress_updates` | Default `true`. Rewrites the tracking comment with the turn count, elapsed time and last tool while Pi runs. |
| `usage_footer` | Default `true`. Appends a collapsed run summary (model, duration, turns, tokens, estimated cost) to the final comment. |
| Built-in prices | DeepSeek `flash` (`deepseek-v4.1-flash`, `deepseek-flash`) and `v4-pro` are priced automatically, at peak and off-peak rates, with cached input at the cache-hit rate. |
| `price_input_per_million` / `price_output_per_million` | USD per million tokens, used to estimate cost when the provider reports none. |

For follow-up comments on PRs created by the workflow token, set
`trusted_mention_workflow: .github/workflows/pi.yml` to the actual workflow
path and grant `actions: read`. Use the branch template
`pi/{{entityType}}-{{entityNumber}}-${{ github.run_id }}-${{ github.run_attempt }}`.
This opt-in checks the originating successful issue-comment run and its human
actor's current write permission. Fork and default branches remain read-only.

## Outputs

Both actions expose `usage` as JSON. It includes `input`, `output`, `cacheRead`,
`cacheWrite`, `totalTokens`, reported `cost` and the count of assistant messages
with missing usage (`missing`). The total already includes caches. When the
provider omits the total, Pi sums the four disjoint counts. An empty output or
a positive missing count means accounting is incomplete. Triage includes retries.

```yaml
- id: pi
  uses: Tioit-Wang/pi-agent-action@v1
  with: { provider: deepseek, model: deepseek-chat, api_key: "${{ secrets.DEEPSEEK_API_KEY }}" }

- run: echo "conclusion=${{ steps.pi.outputs.conclusion }}"
- run: echo "$STRUCTURED_OUTPUT" | jq .
  env:
    STRUCTURED_OUTPUT: ${{ steps.pi.outputs.structured_output }}
- run: echo "session=${{ steps.pi.outputs.session_id }}"
```

`execution_file` holds the raw JSONL event array. `branch_name` is set when agent
mode created or checked out a branch.

## Continuing a session

`session_id` identifies the Pi session. To continue it, reuse the agent
directory across runs, because Pi stores sessions inside it:

```yaml
- uses: actions/cache@v4
  with:
    path: ~/.pi/agent/sessions
    key: pi-sessions-${{ github.ref }}-${{ github.run_id }}
    restore-keys: pi-sessions-${{ github.ref }}-

- uses: Tioit-Wang/pi-agent-action@v1
  with:
    provider: deepseek
    model: deepseek-chat
    api_key: ${{ secrets.DEEPSEEK_API_KEY }}
    pi_args: --session-id ${{ steps.prev.outputs.session_id }}
```

`--session-id` opens that session or creates it; `--continue` picks the most
recent one for the working directory.

## Prompt files

Instead of an inline prompt, point at a file so the instructions live in the
repository:

```yaml
- uses: Tioit-Wang/pi-agent-action@v1
  with:
    provider: deepseek
    model: deepseek-chat
    api_key: ${{ secrets.DEEPSEEK_API_KEY }}
    prompt: |
      Read .github/prompts/review.md and follow it for PR #${{ github.event.pull_request.number }}.
```

The agent has `read`, so it can load the file itself — no template engine needed.
