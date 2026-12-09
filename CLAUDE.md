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
  in Cowork, follow the playbook below (merge `origin/main` into the branch, then push `HEAD:main`).

---

## ⚙️ Environment & Git Playbook — READ FIRST (durable; not a session note)

**This section applies to the Cowork desktop sandbox, where the repo sits on a mounted
folder that blocks file deletion.** Committing and pushing still work there with the
recipe below. In any other environment (a cloud session, a normal checkout), use ordinary
git and that environment's branch and push rules instead.

### The one quirk that causes all the trouble
The repo lives on a mounted filesystem that **blocks file _deletion_ (`unlink`) everywhere**
— in both `.git/` and the working tree. `rm` fails with `Operation not permitted`.
What **is** allowed: **create** a new file, **overwrite in place** (`>` redirect, `cp` over an
existing file, `printf >`), and **rename / move** (`mv`), including renaming _over_ an existing file.

Because of this:
- Git leaves behind lock files it can't delete (`.git/index.lock`, other `*.lock`,
  `objects/**/tmp_obj_*`). A stale `index.lock` then blocks the **next** git command with
  `Unable to create '.git/index.lock': File exists`. The desktop app's background git also
  creates these, so they can reappear between turns.
- `git merge` / `git pull` that must replace a working-tree file **fail** with
  `unable to unlink old '<file>'`, because checkout deletes-then-writes.

### Always sweep locks first (move them — you can't delete them)
Keep a junk drawer and clear locks **before** running git, in the **same** shell call:
```bash
mkdir -p .git/.trash
for f in $(find .git -maxdepth 2 -name '*.lock' | grep -v '/.trash/'); do
  mv "$f" ".git/.trash/$(basename "$f").$RANDOM"; done
# ...then your git command immediately after...
```
Sweep again afterward so the repo is clean for Cris's next action. `.git/.trash/` is inert
(git ignores non-ref/object files there).

### Commit — works normally
`git add -A && git commit -m "..."` uses create+rename and succeeds. Ignore the
`unable to unlink ... .lock` warnings, then sweep the leftover locks.

### Merge — don't use `git merge` (it unlinks working files). Use plumbing.
For a conflict-free merge of `origin/main` into your HEAD, keep the index in `/tmp` (so its
lock lands where deletes work) and touch files only via create / overwrite-in-place / rename:
```bash
export GIT_INDEX_FILE=/tmp/idx
git read-tree <yourHEADsha>
# re-stage each file the other side changed (example: the daily streaming file):
blob=$(git rev-parse origin/main:data/streaming-us.json)
git update-index --cacheinfo 100644,$blob,data/streaming-us.json
tree=$(git write-tree)
commit=$(git commit-tree $tree -p <yourHEADsha> -p origin/main -m "Merge origin/main")
git cat-file -p $blob > data/streaming-us.json     # update working file IN PLACE (no unlink)
printf '%s\n' "$commit" > ".git/$(git symbolic-ref HEAD)"  # move YOUR branch's ref IN PLACE
cp /tmp/idx .git/index                               # sync the real index
unset GIT_INDEX_FILE
```
Verify: `git cat-file -p HEAD` shows two parents; `git log --graph --oneline -4`.

### Push — works, using the stored token
The remote is HTTPS and the push token is in the gitignored `.github_token`. Hand it to git
through a one-off credential helper, never inside the URL or the command line, so the token
can't land in shell history, logs, or `.git/config`. Cris never types or pastes it.
```bash
GH_AUTH=(-c credential.helper= -c 'credential.helper=!f() { echo username=x-access-token; echo "password=$(tr -d "[:space:]" < "$(git rev-parse --show-toplevel)/.github_token")"; }; f')
git "${GH_AUTH[@]}" push https://github.com/cristelo-sirc/movie-challenge.git HEAD       # your branch, any time
git "${GH_AUTH[@]}" push https://github.com/cristelo-sirc/movie-challenge.git HEAD:main  # ONLY after Cris's "ship it"
```
Before the `HEAD:main` push, merge `origin/main` into the branch (recipe above), since the daily
streaming bot commits to `main`.
(The empty `credential.helper=` first stops any other configured helper from saving the token.)
After a successful push the **local** remote-tracking pointer may not update (same delete
restriction), so `git status` can falsely say "diverged/ahead". Fix it in place and confirm
the truth directly from GitHub:
```bash
printf '%s\n' "$(git rev-parse HEAD)" > .git/refs/remotes/origin/main
git "${GH_AUTH[@]}" ls-remote https://github.com/cristelo-sirc/movie-challenge.git refs/heads/main  # ground truth
```

### Bottom line
Commit normally; push with the token; route merges and locked-index situations around the
no-delete rule with rename + in-place overwrite + a `/tmp` index; sweep `*.lock` into
`.git/.trash/` before and after. Then tell Cris it's done — because it is.

### Versioning
A release sets the version in two places, the on-screen label in `index.html`
(`<p class="pj-version">Poster Journal · v3.x.x</p>`) and `package.json` `"version"`, and bumps the `?v=`
cache-buster on the asset links in `index.html` (a separate counter). Every other `v3.x` string in the
codebase is a historical code comment — leave those alone.
(No bump script exists; grep for the old version string after bumping.)

---

## Development log

Session history lives in [`docs/dev-log.md`](docs/dev-log.md). Add each new session there, newest first.
