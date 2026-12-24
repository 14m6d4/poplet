# Poplet

`docs/PRD.md` is the source of truth for behaviour. Read it before changing the extension, and refer to its requirement IDs in tickets, tests and commits. The owner approves every change to it: put a missing or wrong rule in the pull request as a proposal.

## End-to-end tests

Read `docs/agents/e2e-tests.md` before you write, change or debug one, and before any script that starts a browser.

## Language

Write everything in the repo (docs, tickets, code, comments, UI strings) in English. Talk with the user in Vietnamese.

## Agent skills

### Issue tracker

Issues live in GitHub Issues on `14m6d4/poplet` (via `gh`). See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.
