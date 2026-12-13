---
name: audit-how-void-works
description: Audit the Zenn book in books/how-void-works (作って学ぶ Void のしくみ) against the latest Void source (voidzero-dev/void) and report every statement about Void that no longer matches the implementation - renamed, moved or deleted files and functions, changed behaviour, defaults and counts, stale quotes of comments or docs, dead docs links. Use this whenever the user asks whether the book is still accurate, up to date or in sync with Void, wants the book, a chapter or its "Void の実装" sections checked because Void's main branch moved or a new version was released, asks what changed in Void that affects the book, or wants to refresh the baseline commit the book cites. Applies in any language and even when the word "audit" is never used. It investigates and reports; it edits the book only when asked.
---

# Audit how-void-works against the latest Void

`books/how-void-works/` teaches how Void works by building a miniature of it, chibivoid. Along the way it tells the reader where things live in the real Void and how they behave: every chapter ends with a 「Void の実装」 section, and the body is dotted with remarks such as 「Void もまったく同じ値を入れています」. Void changes daily, so these statements rot.

The book pins the commit it describes in `01-introduction.md` (**the baseline**). This skill finds what stopped being true between the baseline and Void's latest `main` (**HEAD**), and reports it with evidence from both sides so that each fix takes the author minutes.

It is an investigation. Leave the book untouched unless the user asks for fixes (Step 6).

## How the audit works

Two passes that catch different things:

1. **Mechanical pass (a script).** Finds every passage that talks about Void and checks what needs no understanding: do the cited paths exist, is each backticked name still in the file the sentence attributes it to, did the definition of each named function, constant or type change (and what does it call now that it did not before), do verbatim quotes still match, are `void/...` entry points still exported, do docs links and anchors resolve. Each is checked at the baseline and at HEAD.
2. **Reading pass (you).** Decides whether what each passage *says* is still true, by reading Void's code at HEAD. The script tells you which files and definitions behind a passage changed, which is where drift comes from.

Neither replaces the other. A name can survive while the behaviour under it changes, and a careful reader will still skim past a constant whose value changed by one digit.

## Step 1: Prepare

From the repository root:

```bash
node .claude/skills/audit-how-void-works/scripts/prepare-audit.mjs --out <scratch dir>/void-audit
```

Give `--out` a new directory in a session scratch or temporary location, not a path inside this repository. The first run clones Void (allow a few minutes); later runs take seconds. Run it for the whole book even when the request is about one chapter: it costs nothing, and the summary shows whether the rest of the book has leads worth a mention.

When the user asks about a specific release (「1.13.1 が出たので…」), add `--head <tag>` to audit that release instead of `main`. The summary lists the release tags since the baseline and says how far `main` is past the audited commit; say in the report which one you audited and that `main` has moved on if it has.

The script reads the baseline from the book, fetches Void, and writes into `--out`:

| Path | What it is |
| --- | --- |
| `summary.md` (also printed) | Baseline and HEAD, whether the fetch worked, release tags in between, per-chapter counts, all mechanical flags, what changed in Void at a glance |
| `chapters/<chapter>.md` | One worklist per chapter: the passages about Void with line numbers, the Void files and definitions they cite and how each changed, flags |
| `void/` | Void's source checked out at HEAD: read and search it like any directory, run `git -C` there for diffs and history |
| `commits.txt` | One line per Void commit between baseline and HEAD |
| `audit.json` | The same data, for scripting |

Other options: `--no-fetch` (stay offline), `--baseline <sha>` (see below), `--void-dir <dir>` (keep the script's clone somewhere other than `~/.cache/how-void-works/void`), `--chapters 07,12` (write only those worklists).

Things to know:

- **Use only the checkout the script made** (`<out>/void`), and treat it as read-only: no edits, no installs. The script works from its own clone and touches no other repository. Do the same: the author's own Void working copy (often `../void`) is a fork with work in progress, so do not fetch, check out or run anything there.
- **If fetching failed**, the summary says so and the audit runs against the last commit the clone has. Put that at the top of the report, because "latest" is then not true.
- **If the baseline cannot be determined** (the sentence in `01-introduction.md` was reworded, or several commits are linked), ask the user which commit the book describes and pass `--baseline`.
- `<out>` can be deleted when the audit is over; the script forgets deleted checkouts on its next run.

## Step 2: Decide scope and depth

**Scope**: the chapters the user named, otherwise all of them.

**Depth**: by default this is a *drift audit*: verify what could have been affected by changes since the baseline. A passage that only says things about files untouched since then cannot have drifted. The worklists mark the passages that cite only unchanged files, and the summary counts them per chapter; whether such a passage can really be skipped depends on whether it says anything beyond those files, which the brief explains. Switch to a *full audit*, where every passage is re-verified, when the user asks for one or the baseline is not trustworthy (for example the book was edited against a different commit than it states).

Before reading chapters, skim `commits.txt` and the "at a glance" list in the summary for changes that no worklist will point at: a new CLI command, a renamed convention, a new adapter, package or import path. These are what falsify the book's negative statements (「`void dev` のような独自の開発サーバーはもっていません」) and its lists of what Void supports. Note any that touch a chapter's topic and check them in Step 3.

## Step 3: Verify the passages

Follow `references/verify-chapter.md` for each chapter in scope. It explains how to read a worklist, what the book's notation means, how to judge each kind of claim, and what to bring back.

The chapters are independent, and the brief is written so that it can be handed over as is. When more than a few chapters need reading and subagents are available, give each chapter (or a group of short ones; the summary table shows the load) to its own subagent, all launched together:

```
Verify one chapter of a book against the Void source. Read and follow this brief first:
<absolute path>/.claude/skills/audit-how-void-works/references/verify-chapter.md

- Worklist: <out>/chapters/<chapter>.md
- Depth: drift (or: full)
- Also check: <anything from commits.txt that touches this chapter's topic, or "nothing extra">

Return the result in the format the brief ends with. Do not edit any file.
```

For one to three chapters, or when little changed, do the reading yourself; a handoff costs more than it saves. The brief's return format exists for handing results back, so when you are the reader, skip it and go on to Step 4.

## Step 4: Confirm every candidate finding yourself

Subagents (and first impressions) report wrong findings in the same confident tone as right ones, and a false finding costs the author more than a missed one: they go looking for a problem that is not there, then trust the rest of the report less. So before anything goes into the report, for each candidate:

1. Open the book line and re-read the sentence. Is that really what it claims?
2. Open the cited Void lines at HEAD. Do they really contradict it?
3. Look at the baseline (`git -C <out>/void show <baseline>:<path>`). If the code was the same then, the book was already inaccurate when written. Report it as such, and double-check, because this is also the usual signature of a misreading.
4. Find the commit that changed it: `git -C <out>/void log -S'<string>' <baseline>..<head> -- <path>` for a string that appeared or vanished, `git -C <out>/void log -L<from>,<to>:<path> <baseline>..<head>` for a function that changed or grew. Drift always has one.

Drop what does not survive, and merge findings with one cause (a renamed file cited in three chapters is one finding with three locations).

## Step 5: Report

Reply in the conversation, in the language the user is using. Quote the book verbatim, and write proposed replacement text in Japanese in the book's own voice (です・ます, its terms as in `glossary.md`), because that text is meant to be pasted. Write a report file only if the user asks for one.

Use this structure (translate the headings):

```markdown
# how-void-works × Void: audit of <date>

- Audited against: Void `<head short sha>` (<date>, void@<version>, <latest main | the vX.Y.Z tag>); baseline `<baseline short sha>` (<date>, void@<version>); <n> commits apart
- Scope and depth: <all chapters | which>, <drift | full>
- Result: <n> discrepancies (<n> broken references, <n> wrong statements), <n> notes

## Discrepancies

### <chapter file>

#### 1. <what is wrong, in one line> (broken reference | wrong)

- Book: `books/how-void-works/<file>:<line>`
  > <the sentence or the part of it that is affected>
- Void now: `<path>:<line>`
  <a few lines of code, or one sentence stating what is there instead>
- Changed by: `<short sha>` (<date>) <subject>   (or: already inaccurate at the baseline; or both, when it was loose then and is further off now)
- Suggested fix: <replacement text, or the decision the author has to make>

## Notes

<Sentences that still hold but have reached the edge: something new sits right next to them, or an approximate
figure has moved. A few lines each, with the book location, what changed and the commit. Replacement text is optional.>

## Coverage

| Chapter | Passages about Void | Skipped (only unchanged files behind them) | Discrepancies | Notes |
| --- | --- | --- | --- | --- |

Could not verify: <claims about Void that reading its source cannot settle, each with the reason>

## Next steps

<Offer to apply the fixes. Say whether the baseline can move (Step 6). Mention leads the script raised in chapters
outside the scope (flags, or many changed definitions), as leads that were not followed up.>
```

- Write "None." under Discrepancies when there are none; leave out Notes and "Could not verify" when they are empty.
- Order findings by chapter, then by line. Keep each one short: the author knows the book and Void well and needs the location, the evidence and the fix, not an explanation of the mechanism.
- The first two columns of the coverage table come from the summary; adjust the second to what you actually skipped.
- "No discrepancies" is only worth as much as what was checked. When the audit covers a few chapters, follow the table with a line per passage you re-verified, or per group of passages resting on the same code: what changed behind it and why the sentence still holds. For a whole-book audit the table is enough.
- How to tell a discrepancy from a note, including approximate figures such as 「…行近く」, is in section 5 of `references/verify-chapter.md`.

## Step 6: Applying fixes (only when asked)

- **Prose**: edit the chapter directly, changing as little as the fix needs.
- **Text inside `<!-- file: ... -->` or `<!-- diff: ... -->` markers** is generated from `code/how-void-works/`; `CLAUDE.md` at the repository root has the rules. Never edit it in the chapter. To fix a comment in sample code, change the source file in the first snapshot that has the line, carry the change into the later snapshots with `node .claude/skills/update-how-void-works-code/scripts/snapshots.mjs propagate`, then run `node scripts/sync-code.mjs` and confirm with `node scripts/sync-code.mjs --check`. A fix that changes what the code does (the author decided that chibivoid should follow Void) belongs to the `update-how-void-works-code` skill, which also runs the checks and reviews the chapters that describe the code.
- **The baseline sentence** (`01-introduction.md`; the summary gives the line) may move to the audited HEAD only after a whole-book audit whose discrepancies are all fixed or deliberately left as they are by the author. Update the month, the `void@x.y.z` version (the summary shows the one at HEAD), and both the short SHA and the full SHA in the link. The next audit trusts everything before the baseline, so moving it after auditing only some chapters hides drift in the others for good. After a partial audit, say that it has to stay; fixes from a partial audit can still be applied, since they describe a Void at or past the baseline.
- Re-run the script afterwards: flags that were fixed should be gone.
- Do not commit unless asked.

## Maintaining this skill

The script recognises the book by three conventions: the `## Void の実装` heading, the `github.com/voidzero-dev/void/tree/<sha>` link that states the baseline, and the `<!-- file: -->` / `<!-- diff: -->` embed markers. If one of them changes, update the constants and regular expressions near the top of `scripts/prepare-audit.mjs`.
