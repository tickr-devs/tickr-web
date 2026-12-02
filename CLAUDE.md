# tickr-web: rules for agents

The tickr.bot web app: Django + Postgres behind the public site, on its own server (never beside
the trading bot). Docs: `web/README.md`. Split out of tickr-devs/Tickr on 2026-11-27 (history kept).

Sibling repositories: `tickr-bot` (bot, API, model), `tickr-infra` (Terraform of the servers,
including this app's server in `ops/aws/web`), `tickr-ios` (Apple apps).

## Hard rules

1. **Secrets are never read, printed, logged or committed.** Code handles credential variable
   NAMES and presence only. `.env`, tokens, passwords and personal data never enter the repo or logs.
2. **Never print the process environment.** Never run `env`, `printenv`, `export -p`, a bare `set`,
   never trace a shell that sees a secret (`set -x`), never print or iterate `os.environ` whole.
3. **Refuse, never guess.** Unknown input or a failed check is a typed refusal with one cause.
4. **Privacy promise.** The waitlist stores only email, language and the signed-up/confirmed
   times (the privacy page says so); a new stored field needs the owner's yes and a privacy page edit.
5. **The image user's uid equals `service_uid` in tickr-infra `ops/aws/web/variables.tf`.**
   tickr-infra's CI checks it against this repo's `web/Dockerfile`; change both together.
6. **No chat in the repository.** Code, config, comments, tests, scripts and docs never quote a chat or a person (in any language), never attribute a choice to someone with a date ("owner 2026-11-20", "the owner asked", "owner-approved"), and never name a thread, message id or reviewer letter (cmsg_…, claude-NNN, codex-NNN, "Codex said", "Fable on #N"). A comment says what the code does and why in technical terms; a decision log states the decision itself in neutral words. `.github/scripts/check_no_chat.py` enforces this in CI.

## How we work

- Work on a branch, open a pull request, keep it small (one reviewable idea). The
  `claude-review` workflow reviews every head of a non-draft pull request from a branch of this
  repository and, when it approves, approves and queues that head; agent sessions never merge or
  queue their own pull requests.
- CI must be green (`ci`: web-tests, web-image). Never weaken a test or add a retry to pass CI.
- Deploy: `web/deploy/ship.sh` from the owner's Mac, only commits on origin/main; it reads the
  server's terraform outputs from a tickr-infra clone next to this one (or `TICKR_INFRA_DIR`).
- Releases: Actions > release (semver tag + GitHub Release); ship tagged commits.
- Write code, comments, commits and docs in English. The owner reads Russian in chat.
