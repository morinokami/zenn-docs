# zenn-docs

Articles (`articles/`) and books (`books/`) published on Zenn. `npm run dev` previews them.

## how-void-works (「作って学ぶ Void のしくみ」)

A book that teaches how Void works by building a miniature of it, chibivoid. It comes with its own code and tooling:

- **Chapters**: `books/how-void-works/NN-*.md`, listed in `config.yaml`. Written in Japanese (です・ます); `glossary.md` fixes the terms.
- **Snapshots**: `code/how-void-works/chNN/` is the reader's project as it stands at the end of chapter NN. `ch02` and `ch03` are small projects of their own. From `ch04` on it is one project, the chibivoid monorepo, growing chapter by chapter: each snapshot is the previous one plus what its chapter tells the reader to do. So the same file exists in many snapshots, and a line written in chapter 5 is in `ch05` … `ch12`.
- **Embedded code**: in a chapter, the text between `<!-- file: <path> -->` and `<!-- /file -->`, or between `<!-- diff: <old> <new> -->` and `<!-- /diff -->`, is generated from the files under `code/` by `node scripts/sync-code.mjs`. Never edit it in the chapter: change the file under `code/`, in every snapshot that has the line, and run the script. `node scripts/sync-code.mjs --check` fails when an embed is stale.
- **Checks**: `node scripts/check-code.mjs [chNN ...]` installs each snapshot (no lockfile: the latest releases its ranges admit, which is what a reader gets), builds, type-checks, starts the servers and checks the responses that the chapters show. Its `CHAPTERS` table is the executable form of the chapters' 「動かしてみる」 sections, so the two change together.
- **CI**: `.github/workflows/how-void-works.yml` runs both scripts on every push and once a week, on Node 24, the oldest version the book supports.
- Every other code block in a chapter is written by hand, pasted terminal output included. Nothing regenerates those.

Skills in `.claude/skills/`:

- `audit-how-void-works`: what the book says about Void, checked against Void's source.
- `update-how-void-works-code`: the dependencies and the code of the snapshots, and everything in the chapters that depends on them.
