# Contributing

Thank you for helping. Every contribution takes the same path.

```mermaid
flowchart LR
  I[Idea in Discussions] --> A[Issue] --> F[Fork and branch] --> PR[Pull request] --> C[Checks after an approved run] --> M[Maintainer squash merge]
```

## 1. Start

| You have | Do |
|---|---|
| An idea | Open a [Discussion in Ideas](https://github.com/Colorado-Startups/character-kit/discussions/categories/ideas) |
| A bug | Open an issue with the bug form |
| A security problem | [`SECURITY.md`](SECURITY.md); never a public issue |
| Time now | Pick a [`good first issue`](https://github.com/Colorado-Startups/character-kit/labels/good%20first%20issue) |

## 2. Run it

```bash
git clone https://github.com/<you>/character-kit
cd character-kit
node --test "tools/*.test.mjs"
```

Node 26 runs the tools as they are. Nothing needs installing.

## 3. Change it

| Rule | Why |
|---|---|
| One change per pull request, with a test for code | Small PRs review fast |
| The tests pass before you push | CI runs the same |
| A part enters the kit when two or more apps need it | [README.md](README.md#what-enters-the-kit) |
| Sign off each commit: `git commit -s` | The DCO check requires it |
| No secrets, personal data, contact data or app values | The repo is public |
| Say so when an AI tool wrote part of the change | Reviewers read it with that in mind |

## 4. Review and merge

A maintainer reviews every PR and squash-merges it once CI and DCO pass. A fork's run waits for approval and gets no secrets.

Coding agents follow [AGENTS.md](AGENTS.md).
