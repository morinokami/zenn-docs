---
name: update-how-void-works-code
description: Update the sample code of the Zenn book in books/how-void-works (作って学ぶ Void のしくみ), the chibivoid snapshots under code/how-void-works/chNN, and bring the chapters back in line with it: dependency updates to npm's latest releases (vite, @cloudflare/vite-plugin, cf, hono, react, typescript ...) in every package.json of every snapshot at once, and changes to the code itself, carried into every later chapter's snapshot. It then re-embeds the code, runs the checks, re-captures the terminal output pasted in the chapters, and fixes the version table and the sentences that describe what changed. Use this whenever the user wants to update, upgrade or bump the dependencies of the book's code, asks whether the samples still work with the latest releases, says the weekly how-void-works CI check failed, or wants to change, fix or refactor chibivoid or anything under code/how-void-works. Applies in any language, even to requests like 「依存を上げて」「ch05 の実装を直して」. For what the book says about Void, use audit-how-void-works.
---

# Update the code of how-void-works

`code/how-void-works/` is the sample code of the book in `books/how-void-works/` (作って学ぶ Void のしくみ): the reader's project as it stands at the end of each chapter, eleven snapshots of it. Two things make it move. Its dependencies publish releases every week, and the code itself gets fixed and improved. Neither kind of change stops at one file:

- the same file is in up to nine snapshots, and all of them have to change;
- the chapters embed the code, so the embeds have to be regenerated;
- the chapters also say things that nothing regenerates: a table of versions, terminal output pasted by hand, and sentences that explain what the code and the tools do.

This skill takes a change through all of that. How the book and its code are laid out, and the rules for embedded code, are in `CLAUDE.md` at the repository root: read it first if it is not in your context.

Three scripts do the mechanical parts. They are in `.claude/skills/update-how-void-works-code/scripts/`, work on the repository that the current directory is in, and print their options with `--help`:

| Script | What it is for |
| --- | --- |
| `deps.mjs` | What every `package.json` asks for and what npm has; `--write` puts the same new range into all of them |
| `snapshots.mjs` | `chain <file>`: where a file lives and changes. `propagate`: carry a change into the later snapshots. `check`: find changes that reached only some snapshots |
| `pasted-output.mjs` | Run the commands whose output the chapters paste, compare, and with `--write` put the fresh output into the chapters |

`scripts/sync-code.mjs` and `scripts/check-code.mjs` are the repository's own.

## The shape of the work

1. Make the change in the snapshots. Dependencies first (**A1** and **A2**, every time), then whatever else was asked for: a new major (**A3**), a change to the code (**B**).
2. Re-embed the code into the chapters.
3. Verify from a clean install.
4. Re-capture the pasted output.
5. Review what the chapters say about what changed.
6. Run the final checks and report. Do not commit unless asked.

Steps 2 to 6 are the same for both kinds of change; they follow A and B below. A dependency update that breaks code turns into A and B together.

**Every update starts with A1 and A2, also when the request is only about code.** Step 3 installs the newest releases that the ranges admit, and step 4 captures the logs from that install. If the ranges are behind, the fresh logs name versions that the ranges and the version table do not. Raising the ranges first keeps the three saying the same thing; say in the report that the update includes it. If the user wants the ranges left where they are, leave the pasted logs alone as well, and say that too.

When the user only asks whether the code still works with the latest releases, A1 and step 3 answer that without changing a tracked file. Report what they show and offer the update.

## A. Dependencies

Two decisions of the author shape this:

- **Follow npm's latest release, new majors included.** Not the versions that Void itself pins.
- **A range starts at the version the code was verified with.** The snapshots have no lockfile, so a reader installs the newest release each range admits, and the weekly CI run notices when such a release breaks something. What the book can vouch for is the version it was checked with. The lower bound of each range, the version table in chapter 1 and the pasted logs all state that version, which is why they move together, and why a range is raised even when it already admits the newer release.

**A1. Look.**

```bash
node .claude/skills/update-how-void-works-code/scripts/deps.mjs
```

It lists each dependency with the range in use, the number of `package.json` files that have it, npm's latest release, and one of: up to date, a newer release within the range, or `NEW MAJOR` (or `OUTSIDE THE RANGE`). It also says whether the version table in `01-introduction.md` agrees with the ranges. If the user asked for less than everything (one package, no majors), this is where the scope gets settled.

**A2. Raise what the ranges already admit.**

```bash
node .claude/skills/update-how-void-works-code/scripts/deps.mjs --write
```

This rewrites every `package.json` in one go, so that all snapshots ask for the same range, and updates the version table. Take this through steps 2 to 4 before touching a new major: if something fails afterwards, it is the major.

**A3. Take each new major on its own.** `deps.mjs --write <name>` moves the named package to npm's latest whatever the jump (and widens a `peerDependencies` range that the release leaves).

- *Before*, read what the release changed: its release notes or migration guide (`npm view <name> homepage repository.url` says where the project lives; the installed package often ships a `CHANGELOG.md`). Read it for two things: what the snapshots use, and what the chapters teach about the tool.
- *After*, install cleanly and run the checks (step 3). What breaks is fixed in the code: that is a code change (B), made in the first snapshot that has the code and carried forward. `ch02` and `ch03` are projects of their own and get their own fix.
- A new major also changes what is *true* about the tool, and the chapters explain these tools: Vite in chapters 2, 6 and 12; the Cloudflare plugin and the `cf` CLI in 3, 4, 7 and 12; Hono in 4 to 6; React in 8 to 10; TypeScript in 4 and 11. Take those as starting points and let `grep -n` decide: search the chapters for the package and for the options, files and messages that the release notes mention, then re-read each passage against what the new version does in the snapshot. Run it; a release note is not evidence of what the reader will see. For example, chapter 3 says which files a build writes under `.cloudflare/output/` and what the generated `worker.config.json` contains; after a major of the Cloudflare plugin, that is exactly the kind of statement to check. `audit-how-void-works` does not cover statements about these tools, so this is the only place they get checked.
- How far to go with the text: rewrite sentences and paragraphs that the release made wrong. When a whole section would have to teach something different (the API the section explains has another shape, its example no longer makes sense), work out the facts, propose the new outline and ask the author before rewriting. If nobody is there to answer, take the major back out, keep the rest of the update, and report what you found. A half-adopted major is worse than none.
- If a major cannot be adopted yet (an upstream bug, a peer that is not ready), leave its range and say why in the report.

**A4. Old versions in the text.** `deps.mjs --write` ends with the lines of the chapters, outside embedded code, that still show a version it replaced. Pasted logs among them are rewritten in step 4. The rest is prose for you to fix: for a new major it also finds mentions such as 「Vite 8」.

Two things look like dependencies and are not part of a routine update; raise them with the author instead of changing them. The minimum Node.js version (stated in `01-introduction.md` and the glossary, and pinned in the CI workflow) is a promise to readers. The `compatibilityDate` in the snapshots carries an argument in chapters 3 and 7 about which flags are on by default.

## B. Code

**B1. Find where the code lives.**

```bash
node .claude/skills/update-how-void-works-code/scripts/snapshots.mjs chain packages/chibivoid/src/router/compile.ts
```

```
packages/chibivoid/src/router/compile.ts
  ch04  29 lines   shown in 04-skeleton.md:202 (file)
  ch05  53 lines, +32 −8 against ch04   shown in 05-server-routing.md:458 (file)
  ch06  61 lines, +9 −1 against ch05   shown in 06-dev-server.md:269 (diff)
  ch07  = ch06
  ...
```

Each line is one snapshot: where the file first appears, where a chapter changes it, where it is just carried along, and where the book shows it. To find a line rather than a file, `git grep -n -F '<text>' -- code/how-void-works` searches all snapshots (tracked files only, so no `node_modules`).

**B2. Change the first snapshot that has the code**, even when the request names a later chapter. That is the chapter in which the reader writes it; if a line differed between `ch05` and `ch08` without chapters 6 to 8 telling the reader to change it, the reader's project would stop matching the book. The exception is a change that a later chapter is meant to *teach* (the reader should first write the old form and change it in chapter 8). That adds a step to that chapter, with a `diff` marker and text around it, which is writing the book: confirm it with the author.

**B3. Carry it forward.**

```bash
node .claude/skills/update-how-void-works-code/scripts/snapshots.mjs propagate
```

It takes what differs from `HEAD` in the first changed snapshot and brings it into the next one, then from there into the one after, the way a reader's project grows. New and deleted files travel too. (For a change that is already committed, `--base <rev>` names the commit before it.) For each step it reports:

| It says | Meaning | What you do |
| --- | --- | --- |
| `carried over`, `already in step` | The later snapshot had the same file, and now has the new one | Nothing |
| `merged` | That chapter changes the file as well; both sets of changes were combined | Read the result in that snapshot |
| `CONFLICT` | That chapter changes the very lines you changed | Open the file in the snapshot it names and resolve the `<<<<<<<` markers: keep what that chapter does to those lines, with your change applied to it. Then run `propagate <that snapshot>` to carry the result on |
| `kept` | The later snapshot already has uncommitted edits to the same lines, taken as a conflict you resolved | Make sure that is what it is |
| `left alone`, `skipped` | A file exists on only one side, or in two versions | Decide by hand |

`--dry-run` shows all of this without writing. Running it again is safe.

**B4. `ch02` and `ch03`** share no files with the others, so nothing carries into or out of them. If they contain the same code or pattern (for instance the `cloudflare()` call, which chapter 3 writes in `vite.config.ts` and chibivoid in `index.ts`), change them by hand.

**B5. Check the snapshots.**

```bash
node .claude/skills/update-how-void-works-code/scripts/snapshots.mjs check
```

From `ch04` on, whatever is new or different in a snapshot has to be something its chapter shows the reader. A difference that the chapter does not show is a change that reached only some snapshots; a new file that no chapter embeds needs a `<!-- file: ... -->` marker (and text) in the chapter that introduces it. It also finds conflict markers left behind. It has to pass before step 2.

## Steps 2 to 6

### 2. Re-embed the code

```bash
node scripts/sync-code.mjs
```

`git diff --stat books/how-void-works` now shows which chapters display the code that changed. If the script stops with 「差分がありません」, a `diff` marker compares two files that have become identical, so that chapter no longer changes the file: usually the change went into the wrong snapshot or was carried one too far. If the chapter's step has really become empty, its text has to change, and that is the author's call.

### 3. Verify from a clean install

```bash
git clean -fdX code/how-void-works    # only what the snapshots' .gitignore lists: node_modules, dist, .chibivoid, .cloudflare
node scripts/check-code.mjs           # about two minutes for all chapters
```

Start clean because, without a lockfile, `npm install` keeps whatever is already in `node_modules`: an old install hides what a reader gets today. While iterating you can name chapters (`node scripts/check-code.mjs ch05 ch06`); finish with one full run.

When a check fails, read its output before changing anything. Normally the code needs fixing (B). The expectations in `CHAPTERS` are the same strings the chapters show in their 「動かしてみる」 sections, so when the change is *meant* to alter what the reader sees, change the expectation and the chapter together (`grep -rn -F '<old string>' scripts/check-code.mjs books/how-void-works` finds both). Never loosen an expectation only to get a green run.

CI runs these checks on Node 24, the oldest version the book supports. Say in the report which Node you ran them with.

### 4. Re-capture the pasted output

The author's decision: pasted logs are captured again on every update, not patched by hand. After step 3 has passed and the snapshots are installed:

```bash
node .claude/skills/update-how-void-works-code/scripts/pasted-output.mjs --write
```

It builds the snapshots, starts a dev server and runs the dry-run deploy, then compares what they print with the blocks in the chapters (build logs, the dev server's banner, the dry-run deploy, excerpts of generated files, two responses of Vite's dev server). Elapsed times are ignored, so a block that differs only in its 「built in 93ms」 stays as it is and repeated runs make no noise. For each block:

- `UNCHANGED`: nothing to do.
- `CHANGED`: with `--write`, each line of the block is replaced by its fresh counterpart; the block keeps the lines the book chose to show. Hashed file names that changed (`pages-client-CPbe9WZg.js`) are replaced everywhere in the chapters, prose included.
- `BY HAND`: a line of the block has no counterpart any more, or an excerpt shows a value that the file no longer has. Rewrite the block from the fresh output it prints. Keep the book's conventions: a first line `$ command`; no `> script` lines from npm and none of the progress lines a terminal overwrites (`transforming...`); `...` where lines are left out, with the sentence after the block saying what was left out; paths shortened to `.../`; ports 5173 (dev) and 4173 (preview).
- `error: no block for …`: a chapter gained, lost or reworded a pasted block. Update `RECIPES` at the top of the script.

Then read `git diff books/how-void-works`: the paragraph after a log often cites a number or a name from it, and only hashed file names are replaced for you.

The script ends with the hand-written output it does *not* capture. Most of those blocks are responses (`curl`) whose essential strings `check-code.mjs` asserts, so a passing step 3 covers them. The rest show the state in the middle of a chapter, which no snapshot has, or details that the checks do not assert. Re-run one by hand when the change could have altered it: a React major and the HTML in chapters 8 to 10, a Vite major and the dev server's log lines in chapter 6, a `cf` release and the bindings table in chapter 12, a code change and the output of the code it touched. To do that, start the server in the snapshot (`npm run dev` in `code/how-void-works/chNN`), run the command the block shows, compare, and stop the server.

### 5. Review the chapters

`git diff books/how-void-works` is the worklist. For every hunk (embedded code that changed, a rewritten log) open the chapter and read the text around it, not only the diff. What goes wrong:

- **Text that describes the changed code**: what it does and in what order, how many of something there are (「主な変更点は、次の 4 つです」), the names it uses, the chapter's 「まとめ」.
- **Comparisons with Void**: remarks in the body (「Void も同じ…」) and the 「Void の実装」 section at the end of each chapter say where chibivoid matches Void and where it differs. A code change can make either kind false: when chibivoid adopts something the section lists as a difference, the sentence has to go or change. What Void itself does is the audit's subject: if you are not sure about that side, say so in the report instead of guessing.
- **Later chapters that return to the code.** A `diff` embed whose context lines changed is fine; a sentence that quotes the old code is not.
- **`glossary.md`** rows that describe what chibivoid does.
- For dependencies: the passages that explain the tool (A3) and the version mentions (A4).

Fix what is wrong in the book's own voice, changing as little as the fix needs, and keep a list of every sentence you change by hand: the author will want to read exactly those.

### 6. Final checks and report

```bash
node scripts/sync-code.mjs --check
node .claude/skills/update-how-void-works-code/scripts/snapshots.mjs check
node scripts/check-code.mjs    # once more, if any code changed after the last full run
```

Report in the language the user is using:

```markdown
# how-void-works のコード: <what was done>

## 変更
<Dependencies: a table of package, before → after, and which were new majors; also when they were only raised along with a code change. Code: what changed, in which snapshots (first to last).>

## 確認
<check-code: all chapters or which, passed or what failed, Node version, clean install. sync-code --check and snapshots check.>

## 本文
- 自動で更新: <embeds, the version table, the pasted logs that were re-captured>
- 手で直した文: <each one as file:line, before → after>

## 残っていること
<New majors that were not adopted and why. Blocks that could not be re-captured. Questions for the author. Leave the section out when there is nothing.>
```

End by saying that nothing was committed. Once the changes are pushed, CI runs the same checks on Node 24.

## When the weekly CI check fails

A release inside a range broke something. Reproduce it with step 3 (the clean install is what makes it reproducible), then find which release did it: `npm ls --depth=0` in the failing snapshot shows what was installed, next to the lower bounds that were last verified. Fix forward: adapt the code (B), or take the update through properly (A). If the release itself is broken, tell the author; holding a range back until it is fixed goes against "follow the latest", so it is theirs to decide.

## Maintaining this skill

The scripts know the book by a few conventions; when one of them changes, change the script:

- `pasted-output.mjs`: `RECIPES` ties each captured block to its chapter, its snapshot and its command.
- `deps.mjs`: `TABLE_CHAPTER` and `TABLE_INTRO_RE` find the version table by the sentence that introduces it.
- `snapshots.mjs`: the growing project is every snapshot that has a `packages/` directory; `check` expects a `diff` marker to compare one file in two consecutive snapshots.
- `lib.mjs`: the directories of the book and the code, and the embed markers that `scripts/sync-code.mjs` defines.
