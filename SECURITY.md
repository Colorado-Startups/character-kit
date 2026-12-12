# Security

## Report a vulnerability

| Way | Use it for |
|---|---|
| [Report a vulnerability](https://github.com/Colorado-Startups/character-kit/security/advisories/new) (GitHub private reporting) | Anything in this repo |

Please do not open a public issue. A maintainer replies.

```mermaid
flowchart LR
  R[you] -->|private advisory| M[maintainer] --> F[fix in a private fork] --> P[release + advisory published]
```

## How outside code is kept safe

| Control | Where |
|---|---|
| Every fork run waits for approval and gets no secrets | Repo settings; `pull_request`, never `pull_request_target` with a fork checkout |
| Secret scanning and push protection on | Repo settings |
| No key value, client ID or account id lives in this repo. Each app holds its own in its app config | [`AGENTS.md`](AGENTS.md) |
