---
name: commit
description: Create a scoped local Git commit. Use whenever the user asks to commit changes, including "make a commit", "faz um commit", or /commit.
---

# Commit changes

1. Read [AGENTS.md](../../../AGENTS.md) for the repository's commit format and verification guidance.
2. Inspect the current branch, `git status --short`, and the staged and unstaged diffs. Identify the changes that belong to the requested commit.
3. Run the relevant checks and report any failures or checks that could not run.
4. Stage explicit paths and run `git diff --cached --check`. Review the full staged diff. If it includes unrelated staged changes, preserve them and resolve the commit scope before proceeding.
5. Commit with a subject that describes the outcome. Keep this operation local.
6. Report the commit hash, what was committed, and any remaining working tree changes.
