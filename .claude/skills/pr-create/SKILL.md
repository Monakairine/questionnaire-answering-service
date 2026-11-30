---
name: pr-create
description: Open a GitHub pull request. Use whenever the user asks to open or create a pull request, including "open a PR", "abre um PR", or /pr-create.
---

# Create a pull request

1. Inspect the branch, upstream, working tree, and staged and unstaged changes. Determine the intended base branch. Read the full diff against the merge base.
2. Create a topic branch if needed. If the requested changes need a commit, follow the [commit workflow](../commit/SKILL.md). Keep unrelated work out of the PR.
3. Write a title in the form `<type>(<scope>): <outcome>`. Write the body in English for a reviewer who has only the diff and the repository.
   - Lead with the change and why it matters.
   - For a substantial change, explain the design decisions, trade-offs, or limitations that affect review.
   - Give the commands and results for checks that ran. Identify any important checks that could not run.
4. Save the body in a temporary file and pass it to `gh pr create --body-file`. Push the topic branch with a normal push if needed. Use a draft for incomplete work or failed checks.
5. Return the PR URL and summarize the verification status.
