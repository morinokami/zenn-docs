# Verifying one chapter against Void

You are checking one chapter of a Japanese book, 「作って学ぶ Void のしくみ」 (`books/how-void-works/`), against the source of [Void](https://github.com/voidzero-dev/void). The book builds a small framework, chibivoid, to explain how Void works, and keeps telling the reader what the real Void does. Find the statements about Void that are not true at the commit being audited (HEAD).

You have a worklist for the chapter. Its header gives the chapter's path, the **baseline** (the Void commit the book was written against), **HEAD**, and the path of a Void checkout at HEAD.

Everything is read-only: do not edit the chapter, the worklist or anything in the Void checkout, and do not install or run Void. Reading the source is enough for this job, and other readers share that checkout.

The audit is about Void. What the chapter says about chibivoid itself, or about Vite, Cloudflare, Hono or React, is out of scope, unless it is a statement of how Void uses them.

## Contents

1. The worklist
2. The book's notation
3. Which passages to verify (depth)
4. Verifying a passage
5. Is it a discrepancy?
6. Traps
7. What to return

## 1. The worklist

- **Mechanical flags**: what a script found without understanding the text: a cited path that was renamed or deleted, a backticked name that vanished from the file the sentence attributes it to, a definition that is gone or moved, a quote whose wording is gone, a docs link without a target. Each flag is a lead. Settle every one: it becomes a finding, or you can say why it is a false alarm.
- **Void files this chapter cites**: how each changed since the baseline, its line count at both commits, and the commits that touched it. Linked docs pages and the README are listed too. **Other changes in the same directories** lists new, deleted and edited files that no sentence cites: this is where a new feature shows up that the chapter's "Void does not…" or "Void has these four…" has not heard of.
- **Passages that make claims about Void**: the text to verify. `L<n>:` is the line number in the chapter; `↳` lines are the script's annotations:

  | Annotation | What it tells you |
  | --- | --- |
  | `` `path` → unchanged `` / `modified +a −d` / `RENAMED → …` / `DELETED` | What happened to a cited file. `= packages/…` shows how a shortened path was resolved. |
  | `definition identical to the baseline: name() (path:lines)` | The text of that function, constant or type, doc comment included, did not change. What the book says about its own code still holds. It says nothing about the functions it calls or about where it is called from. |
  | `name() (path:lines) is identical to the baseline, but it is short and calls other() …, which CHANGED` | A wrapper: the behaviour the book describes is in the function it calls. Read that one. |
  | `name() is defined at path:lines and CHANGED since the baseline (N lines; M at the baseline); no longer calls a(); now also calls b()` | Read this one, starting from the calls that went and came: they are the shortest summary of what changed. A small definition has its changed lines printed right below (`+` added, `-` removed); for a larger one, `git -C <void> log -L<from>,<to>:<path> <base>..<head>` shows how exactly those lines changed and in which commits. |
  | `name: defined at … at the baseline; at HEAD <file> only imports or re-exports the name: it stands for other at path:line (…)` | The name survived as an alias. The value or code behind it is what is printed last. |
  | `` `X-Some-Header` occurs in: path (unchanged), … `` | Where a string that is not a declaration (a header, a module ID, a flag) lives, and whether those files changed. |
  | `CITES ONLY UNCHANGED FILES` | Every file and definition the passage names is the same as at the baseline. |
  | `this sample is chibivoid's version of … (a guess from the file name)` | For a comment in embedded chibivoid code: where the matching Void code probably lives. |

  Names that are merely still present at HEAD are not annotated, so a line without annotations means "the words still exist", not "the sentence is still true".

The passages were chosen by keyword: they name Void or something only Void has, or follow such a paragraph ("continues a passage above": these may turn out to say nothing about Void, in which case there is nothing to check). When one is unclear out of context, read around that line in the chapter, and if the surrounding paragraphs make further claims about Void that the worklist missed, check those too.

Looking things up, with `<void>` the checkout path and `<base>`, `<head>` the two commits from the worklist header:

| To see | Use |
| --- | --- |
| The code at HEAD | Read and search the files in `<void>` |
| What changed in a file | `git -C <void> diff <base>..<head> -- <path>` |
| How a range of lines changed, commit by commit | `git -C <void> log -L<from>,<to>:<path> <base>..<head>` |
| A file as it was at the baseline | `git -C <void> show <base>:<path>` |
| The commit that added or removed a string | `git -C <void> log --oneline -S'<string>' <base>..<head> -- <path>` |

## 2. The book's notation

- **Paths.** Void's files are written from the repository root (`packages/void/src/plugin-routing.ts`), but shortened where the context makes the package obvious (`cli/deploy-cloudflare.ts`, `response.ts`). The worklist marks guesses with `(?)`; decide those from the sentence. Outside 「Void の実装」, a short path is often chibivoid's own file of the same name, because chibivoid mirrors Void's layout on purpose.
- **`name()`** means the function or method called `name`, whatever its parameters. `defineHandler.withValidator()` is the member, `TypedHandler<V, R>` the generic type.
- **Renamed tokens.** chibivoid replaces `void` in every name: `voidPlugin()` → `chibivoidPlugin()`, `.void/` → `.chibivoid/`, `X-VoidPages` → `X-ChibivoidPages`, `virtual:void-routes` → `virtual:chibivoid-routes`, `void_worker` → `chibivoid_worker`, `void/kv` → `chibivoid/kv`. When the book says 「chibivoid と同じ名前の `createPageGetHandler()`」, the claim is that Void has a function with exactly that name.
- **Shared names.** Many functions have the same name in chibivoid and in Void, on purpose. An annotation always describes Void's; when the sentence is about chibivoid's function, it is beside the point.
- **Code blocks in 「Void の実装」** are excerpts of Void's source or of code it generates, quoted verbatim. Blocks labelled "Void API / CLI example" show how an application uses Void.
- **Comments in sample code.** The chapters embed chibivoid's source from `code/how-void-works/chNN/`, and some of its comments say what Void does (「Void はストリーミングで返す」). They are claims like any other; the worklist names the file they come from, which is where a fix has to be made.

## 3. Which passages to verify (depth)

You were told the depth:

- **drift** (the default): verify what could have been affected by changes since the baseline. A passage marked `CITES ONLY UNCHANGED FILES` can be skipped when everything it says is about what those files contain. If it also says something that lives elsewhere (how generated code imports that file, who calls that function), that part still needs checking: find where it lives and whether that changed. For the other passages, the annotations say where the time should go: a name whose definition is identical needs no second look for what the sentence says about its own code, so go to the definitions marked CHANGED, to wrappers whose callee changed, to behaviour the sentence describes without naming a function, and to anything it says about how functions are called.
- **full**: verify every passage, including those resting on unchanged files and identical definitions. This also catches statements that were already wrong when written.

A passage that cites no file still has code behind it (「Void も同じ書き方をしています」). Find that code; the chapter's 「Void の実装」 section is the map of where the chapter's subject lives in Void. If it turns out to be unchanged since the baseline, the claim stands, and the passage counts as verified.

## 4. Verifying a passage

Split the passage into its individual claims first. One sentence in a 「Void の実装」 section often makes four: this file exists, it defines this function, the function does this, and it is about this long. Check each on its own; findings hide in the third and fourth while the first two pass.

| The book states | How to check it |
| --- | --- |
| Where something lives: a file, directory, function, constant, type | It is defined in that file at HEAD under that name. A re-export or an alias left behind after a move means the definition is elsewhere now. |
| A name: an HTTP header, virtual module ID, config key, binding, environment name, generated file, CLI command or flag, package entry point | The implementation still uses that exact spelling. For commands and flags look at how `packages/void/src/cli/` registers them; for entry points at `exports` in the package's `package.json`. |
| What code does: steps, their order, conditions, defaults, what is returned | Read the function at HEAD. When the sentence is about how something is used (「`voidPlugin()` は…により…を追加します」), the truth is at the call site, not in the cited definition, so follow it. |
| A value: a date, a version, a default, a key, a message | Find where it is defined and compare character by character. If the constant became an alias or a re-export, follow it to the value. |
| A count or size: 「…つ」「…個ほど」「…行近く」 | Count again at HEAD. The length of a named function is in its annotation (`N lines; M at the baseline`), the length of a file in the cited-files table; entries of a list or an array you count in the source, and say how you counted when it is not obvious (spread or conditional entries). |
| A list of what Void has or supports: adapters, file extensions, resources, fields, features | Every item still exists. Whether an addition matters depends on how closed the list is (see section 5). |
| A comparison with chibivoid: 「chibivoid と同じ」「ほぼ同じ構造」「chibivoid とは異なり」 | Void is still the way the comparison needs it to be, in the respect the sentence is about. chibivoid's side is in the chapter itself or in `code/how-void-works/chNN/`. |
| A negative or an absolute: 「…はもっていません」「…だけ」「…することはしません」 | Search for the thing said to be absent. This is where new features contradict the book. |
| A verbatim quote: a comment, a log message, a docs or README sentence, an excerpt | The exact wording is still there, in the place the book says. Comments get deleted while the code keeps working: 「コメントには…と書かれています」 is then stale even though the behaviour described next to it holds. |
| What the docs say: 「ドキュメントによると」, a table paraphrasing a page | Read the page under `docs/` in the checkout, which is the source of void.cloud. |
| What Void is built with: a library, a CLI, a package manager, a version (「執筆時点では…のリリース候補版」) | The import in the file, and `package.json` / `pnpm-workspace.yaml` at HEAD. |
| How an application uses Void: example code, a command line | The imports are real exports, and the API or command is used the way it is implemented and documented now. |

## 5. Is it a discrepancy?

Ask: **a reader finishes this sentence and opens the Void repository at HEAD to follow it up. Do they find what the book told them?**

- They do, even though Void has grown around it (more flags beside the ones named, one more step in a pipeline the book only sketches): not a discrepancy. The book describes the core, and 「など」「おおむね」「ほぼ」 are deliberate slack.
- They do not: a **discrepancy**. Classify it:
  - **broken reference**: the thing named is not there (a file, symbol, entry point, link, or quoted wording).
  - **wrong**: it is there, but what the book says about it no longer holds (behaviour, value, count, comparison).
- The sentence still holds, but only just: a **note**. Report notes separately and briefly; the author decides whether they are worth a word. The usual kinds:
  - Something new sits right next to it that a reader would trip over: the constant the book describes is unchanged, but a second mechanism now adds to what it does; the steps still happen in the stated order, but one of them moved inside another.
  - A list that reads as complete, without saying so, has gained an item. (With 「など」 it is fine; with 「の 4 つ」 or 「だけ」 it is wrong.)
  - An approximate figure has moved to the edge of what its wording allows.

**Approximate figures.** Recount, then hold the new figure against the wording:

| Wording | Holds while the figure is |
| --- | --- |
| 「N 近く」 (a little under N) | at most N, or a few percent past it |
| 「N ほど」「約 N」 (around N) | within about 10% of N |
| 「N 以上」「N を超える」 | at least N |

Outside that range the statement is **wrong**: give the new figure and a wording that will last a while. Inside it, but visibly moved (it crossed N, or shifted by more than a few percent), it is a **note**. For 「2,000 行近く」: 1,960 → 2,040 lines is a note, 2,300 is wrong. For 「10 個ほど」: 11 holds, 14 is wrong.

Then place the finding in time, because the cases mean different things to the author:

- Changed after the baseline: name the commit. Every real drift has one.
- Already so at the baseline: the book was inaccurate when written. This is also what a misreading looks like, so read the sentence and the code once more before reporting it.
- Both: loose when written and further off now. Say both, with the figure at each commit.

## 6. Traps

- **chibivoid differs from Void on purpose.** It is a teaching miniature. Only the book's *statements* about Void are under audit. That chibivoid lacks a feature, or does something more simply, is never a finding by itself.
- **A changed file is not a changed claim.** Most of a diff has nothing to do with the sentence. Report only what contradicts it.
- **A surviving name is not a surviving behaviour.** The function can keep its name and change what it does or when it is called.
- **An identical definition is not the whole behaviour.** A thin wrapper can be untouched while the function it delegates to was rewritten.
- **Tests, fixtures and `playground/` are not the implementation**, and neither are `platform/` and `packages/platform/` (the hosted Void Platform, which the book does not cover). A string that survives only there does not keep a quote or a value current.
- **Commit subjects summarise; code decides.** Use the log to find where to look, then read the code.
- **Generated code.** When the book shows what Void generates (「`app.use(middleware0)` を生成しています」), check the generator's template strings; snapshot tests next to it show the output.
- **Docs and code can disagree.** If the book cites the docs and the docs are stale against the code, say which one the book follows and report what the reader would actually see.
- **Do not repair by guessing.** If the right fix depends on something only the author can decide (drop the detail or update it, change chibivoid to match or explain the difference), say that instead of inventing text.

## 7. What to return

Be thorough inside the chapter: do not stop at the first finding, and give every lead an answer. Return this, and nothing else:

```markdown
## Findings

### 1. <what is wrong, in one line>

- Lines: L<n> (several if the same thing is said more than once)
- Claim: 「<the sentence, or the part of it that is affected, verbatim>」
- Class: broken reference | wrong | note
- Void at HEAD: `<path>:<line>` <the lines that show it, or one sentence on what is there instead>
- At the baseline: <what it was then, or "the same: already inaccurate when written">
- Changed by: `<short sha>` <date> <subject> (or "not determined")
- Suggested fix: <replacement text in Japanese in the book's voice (です・ます), or the decision the author has to make. For a comment in sample code, name the file under code/how-void-works/.>
- Confidence: confirmed | probable (<what is still uncertain>)

## Leads dismissed

- L<n> <the flag, the CHANGED annotation, or the thing you were asked to check>: <what changed there and why the sentence still holds>

## Skipped as unchanged

L<n>, L<n>, … (drift depth only: the passages you left unread because only unchanged files are behind them)

## Could not verify

- L<n> 「<claim>」: <why Void's source does not settle it>
```

Write "None." under a heading that has nothing. "Leads dismissed" is where every mechanical flag, every CHANGED annotation and everything you were asked to look at ends up when it is not a finding; an addition that the sentence's 「など」 already covers belongs there too, with a word on what was added. Every passage you neither skipped nor reported counts as verified and still accurate, so only leave one out if you actually checked it.
