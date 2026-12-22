# Claude Development Notes

Standing instructions for AI assistants on this project. Session history is in `docs/dev-log.md`.

---

## Working agreement (Cris, 2026-12-09)

Cris wants to be involved for decisions, not for every step.

- **Go ahead, then report:** routine work that is clearly scoped, has one obvious right answer
  and is easy to undo: stale docs, typos, version and cache-buster bumps, test fixes, bug fixes
  with a single clear fix. Do it on a branch, run the test harness, then tell Cris in plain
  English what changed and how it was checked.
- **Ask first:** anything with trade-offs or product choices (features, design, copy), anything
  that costs money or touches credentials or user data, and anything hard to undo. Propose in
  plain English with a recommendation and wait for approval. When unsure which kind, ask.
- **Going live:** pushing to `main` deploys the site, so it waits for Cris's explicit "ship it"
  (or "deploy to production") for the exact tested change, whichever kind of work it was. Work
  happens on a branch until then. Where GitHub access allows, open a pull request and merge it;
  otherwise follow [`docs/git-on-mounted-folders.md`](docs/git-on-mounted-folders.md) (merge `origin/main` into the
  branch, then push `HEAD:main`).

---

## Git

Use ordinary git: work on a branch and open a pull request. If deleting a file in the project folder fails with
`Operation not permitted`, read [`docs/git-on-mounted-folders.md`](docs/git-on-mounted-folders.md) before you commit,
merge or push; it also has the push steps for a folder without GitHub access.

## Testing

Run `npm install` once, then `npm test`. Run it once before you report.

## Versioning
A release sets the version in two places, the on-screen label in `index.html`
(`<p class="pj-version">Poster Journal · v3.x.x</p>`) and `package.json` `"version"`, and bumps the `?v=`
cache-buster on the asset links in `index.html` (a separate counter). Every other `v3.x` string in the
codebase is a historical code comment — leave those alone.
(No bump script exists; grep for the old version string after bumping.)

---

## Development log

Session history lives in [`docs/dev-log.md`](docs/dev-log.md). Add each new session there, newest first.
