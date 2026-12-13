// Shared by the scripts of this skill: where the book and its sample code live, and how to read them.
// Requires Node 20.11+ and git. No dependencies.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The snapshots: one directory per chapter, chNN. */
export const CODE_DIR = 'code/how-void-works';
/** The chapters: NN-name.md. */
export const BOOK_DIR = 'books/how-void-works';

export function fail(message) {
  console.error(`error: ${message}`);
  process.exit(2);
}

/**
 * The repository to work on: the nearest directory above the current one that holds the book and
 * its code, so that a copy of the repository (a worktree, a clone) is served by the same script.
 * Falls back to the repository this script is in.
 */
export function findRoot() {
  for (const start of [process.cwd(), import.meta.dirname]) {
    let dir = start;
    for (;;) {
      if (existsSync(join(dir, BOOK_DIR, 'config.yaml')) && existsSync(join(dir, CODE_DIR))) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return fail(`could not find ${BOOK_DIR} and ${CODE_DIR} above the current directory; run this inside the repository`);
}

export function git(root, args, options = {}) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, ...options });
}

/** ['ch02', 'ch03', …] in chapter order. */
export function listSnapshots(root) {
  return readdirSync(join(root, CODE_DIR), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^ch\d+$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
}

/**
 * The snapshots that are one project growing chapter by chapter (the chibivoid monorepo: they have
 * packages/). The ones before it are small projects of their own.
 */
export function listChain(root) {
  return listSnapshots(root).filter((snapshot) => existsSync(join(root, CODE_DIR, snapshot, 'packages')));
}

/** The files of a snapshot that git tracks or would track, relative to the snapshot. */
export function snapshotFiles(root, snapshot) {
  const prefix = `${CODE_DIR}/${snapshot}/`;
  return git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', prefix])
    .split('\0')
    .filter((file) => file && existsSync(join(root, file)))
    .map((file) => file.slice(prefix.length))
    .sort();
}

/** ['01-introduction.md', …]. */
export function listChapters(root) {
  return readdirSync(join(root, BOOK_DIR))
    .filter((file) => file.endsWith('.md'))
    .sort();
}

/** 'ch05' → '05-server-routing.md', or undefined. */
export function chapterOf(root, snapshot) {
  const number = snapshot.slice(2);
  return listChapters(root).find((file) => file.startsWith(`${number}-`));
}

export function readChapter(root, chapter) {
  return readFileSync(join(root, BOOK_DIR, chapter), 'utf8');
}

const MARKER_OPEN_RE = /^<!-- (file|diff): (.+?) -->$/;
const MARKER_CLOSE_RE = /^<!-- \/(file|diff) -->$/;

/**
 * The embed markers of every chapter: text between <!-- file: path --> / <!-- diff: old new --> and the
 * closing marker is generated from the files under code/ by scripts/sync-code.mjs.
 */
export function readMarkers(root) {
  const markers = [];
  for (const chapter of listChapters(root)) {
    readChapter(root, chapter)
      .split('\n')
      .forEach((line, index) => {
        const match = MARKER_OPEN_RE.exec(line);
        if (match) {
          // A file marker can end in #L10-L20.
          const paths = match[2].trim().split(/\s+/).map((path) => path.split('#')[0]);
          markers.push({ chapter, line: index + 1, kind: match[1], paths });
        }
      });
  }
  return markers;
}

/**
 * The fenced code blocks of a chapter. `embedded` blocks sit between embed markers (generated); the others
 * were written by hand. Lines are 1-based; `start` and `end` are the lines of the fences.
 */
export function fencedBlocks(text) {
  const blocks = [];
  let embedded = false;
  let open = null;
  text.split('\n').forEach((line, index) => {
    if (open) {
      const close = /^\s*(`{3,})\s*$/.exec(line);
      if (close && close[1].length >= open.fence) {
        blocks.push({ start: open.start, end: index + 1, info: open.info, body: open.body, embedded: open.embedded });
        open = null;
      } else {
        open.body.push(line);
      }
      return;
    }
    if (MARKER_OPEN_RE.test(line)) embedded = true;
    if (MARKER_CLOSE_RE.test(line)) embedded = false;
    const fence = /^\s*(`{3,})(.*)$/.exec(line);
    if (fence) open = { start: index + 1, fence: fence[1].length, info: fence[2].trim(), body: [], embedded };
  });
  return blocks;
}

/** For each line of a chapter (0-based index), whether it is generated: inside an embed marker pair. */
export function embeddedLines(text) {
  let embedded = false;
  return text.split('\n').map((line) => {
    if (MARKER_OPEN_RE.test(line)) embedded = true;
    const result = embedded;
    if (MARKER_CLOSE_RE.test(line)) embedded = false;
    return result;
  });
}
