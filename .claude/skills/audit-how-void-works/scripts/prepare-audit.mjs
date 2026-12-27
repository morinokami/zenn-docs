#!/usr/bin/env node
// Prepares an audit of books/how-void-works against the Void source.
//
// What it does (nothing here edits the book):
//   1. Reads the baseline commit the book says it was written against (01-introduction.md).
//   2. Clones/fetches https://github.com/voidzero-dev/void into a cache directory that only this
//      script uses, and checks out the commit to audit against (default: latest origin/main) as a
//      git worktree inside the output directory, so that every audit reads a tree that matches its
//      own worklists.
//   3. Extracts every passage of the book that says something about Void, and mechanically checks
//      what can be checked without understanding the text: cited paths, backticked identifiers and
//      the definitions behind them, verbatim quotes, package entry points, and docs links, each at
//      the baseline and at HEAD.
//   4. Writes one worklist per chapter plus a summary. The semantic verification is left to the
//      reader of those worklists.
//
// Usage:
//   node prepare-audit.mjs [--out <dir>] [--head <ref>] [--chapters 07,12] [--no-fetch]
//                          [--void-dir <dir>] [--baseline <sha>] [--book <dir>]
//
// Requires Node 20.11+ and git. No dependencies.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const VOID_URL = 'https://github.com/voidzero-dev/void.git';
const MANAGED_KEY = 'how-void-works.managed';
/** Marks a directory as this script's output, which is what makes it safe to overwrite. */
const OUT_MARKER = '.how-void-works-audit';
/** The h2 that closes each chapter with "how the real Void does it". */
const VOID_SECTION_RE = /Void\s*の実装/;

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------

const HELP = `Prepare an audit of books/how-void-works against the Void source.

Options:
  --out <dir>        Where to write the worklists and the Void checkout: a new or empty
                     directory, or one from an earlier run (default: <tmp>/how-void-works-audit)
  --head <ref>       What to audit against: branch, tag or SHA (default: origin/main, freshly fetched)
  --chapters <list>  Only write worklists for these chapters, e.g. "07,12" or "glossary"
  --void-dir <dir>   Where this script keeps its own clone of Void (default: ~/.cache/how-void-works/void)
  --baseline <sha>   Override the baseline commit that is read from the book
  --book <dir>       Path to books/how-void-works (default: found from the current directory)
  --no-fetch         Stay offline and use the managed clone as it is
  -h, --help         Show this help
`;

const { values: opts } = parseArgs({
  options: {
    out: { type: 'string' },
    head: { type: 'string' },
    chapters: { type: 'string' },
    'void-dir': { type: 'string' },
    baseline: { type: 'string' },
    book: { type: 'string' },
    'no-fetch': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (opts.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

const warnings = [];
function warn(message) {
  warnings.push(message);
  console.error(`warning: ${message}`);
}
function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------------------------
// git helpers
// ---------------------------------------------------------------------------------------------

function git(cwd, args, extra = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1 << 30,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...extra,
  });
}

function tryGit(cwd, args) {
  try {
    return git(cwd, args).trim();
  } catch {
    return null;
  }
}

function errorText(error) {
  return String(error?.stderr || error?.message || error).trim().split('\n').slice(-3).join(' / ');
}

// ---------------------------------------------------------------------------------------------
// Locating the book
// ---------------------------------------------------------------------------------------------

function findBookDir(explicit) {
  if (explicit) {
    const dir = resolve(explicit);
    if (!existsSync(dir)) fail(`--book ${explicit} does not exist`);
    return dir;
  }
  for (const start of [process.cwd(), import.meta.dirname]) {
    let dir = start;
    for (;;) {
      const candidate = join(dir, 'books', 'how-void-works');
      if (existsSync(join(candidate, 'config.yaml'))) return candidate;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return fail('could not find books/how-void-works above the current directory; pass --book <dir>');
}

function listChapters(bookDir) {
  const all = readdirSync(bookDir)
    .filter((file) => file.endsWith('.md'))
    .map((file) => file.slice(0, -3))
    .sort();
  const config = readFileSync(join(bookDir, 'config.yaml'), 'utf8');
  const ordered = [...config.matchAll(/^\s+-\s+([\w-]+)\s*$/gm)].map((m) => m[1]).filter((name) => all.includes(name));
  // Chapters that exist on disk but are not listed in config.yaml are still part of the repository.
  return [...ordered, ...all.filter((name) => !ordered.includes(name))];
}

function selectChapters(names, filter) {
  if (!filter) return names;
  const wanted = filter
    .split(',')
    .map((part) => part.trim().toLowerCase().replace(/^ch(apter)?/, ''))
    .filter(Boolean);
  const selected = names.filter((name) =>
    wanted.some((w) => name === w || name.startsWith(`${w.padStart(2, '0')}-`) || name.startsWith(`${w}-`) || name.includes(w)),
  );
  if (selected.length === 0) fail(`--chapters ${filter} matched none of: ${names.join(', ')}`);
  return selected;
}

// ---------------------------------------------------------------------------------------------
// Parsing a chapter into blocks
// ---------------------------------------------------------------------------------------------

/**
 * Splits a chapter into headings, prose runs (a paragraph, list or table: consecutive non-blank
 * lines) and fenced code blocks, remembering 1-based line numbers, the enclosing h2, and whether a
 * code block is embedded from code/ by scripts/sync-code.mjs.
 */
function parseChapter(path) {
  const lines = readFileSync(path, 'utf8').split('\n');
  const blocks = [];
  let title = basename(path);
  let i = 0;
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) {
      const m = /^title:\s*"?(.*?)"?\s*$/m.exec(lines.slice(1, end).join('\n'));
      if (m) title = m[1];
      i = end + 1;
    }
  }
  let section = null;
  let heading = null;
  let level = 0;
  let embed = null;
  const isBoundary = (line) =>
    line.trim() === '' || /^\s*`{3,}/.test(line) || /^#{1,6}\s/.test(line) || /^<!-- \/?(file|diff)\b/.test(line);
  while (i < lines.length) {
    const line = lines[i];
    const open = /^<!-- (file|diff): (.+?) -->\s*$/.exec(line);
    if (open) {
      embed = { kind: open[1], spec: open[2].trim() };
      i++;
      continue;
    }
    if (/^<!-- \/(file|diff) -->\s*$/.test(line)) {
      embed = null;
      i++;
      continue;
    }
    const fence = /^\s*(`{3,})(.*)$/.exec(line);
    if (fence) {
      const close = new RegExp(`^\\s*\`{${fence[1].length},}\\s*$`);
      let j = i + 1;
      while (j < lines.length && !close.test(lines[j])) j++;
      blocks.push({
        kind: 'code',
        start: i + 1,
        end: Math.min(j + 1, lines.length),
        info: fence[2].trim(),
        embed,
        section,
        heading,
        lines: lines.slice(i + 1, j),
      });
      i = j + 1;
      continue;
    }
    if (line.trim() === '') {
      i++;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      heading = h[2].trim();
      level = h[1].length;
      if (level <= 2) section = level === 2 ? heading : null;
      blocks.push({ kind: 'heading', start: i + 1, end: i + 1, section, heading, level, lines: [line] });
      i++;
      continue;
    }
    let j = i + 1;
    while (j < lines.length && !isBoundary(lines[j])) j++;
    blocks.push({ kind: 'prose', start: i + 1, end: j, section, heading, level, lines: lines.slice(i, j) });
    i = j;
  }
  return { title, lines, blocks };
}

// "Void" as a word, but neither "VoidZero" (the company) nor part of an identifier such as X-VoidPages.
const VOID_WORD_RE = /(?<![A-Za-z0-9_-])Void(?!Zero)(?![A-Za-z0-9_])/;
// Tokens that only exist in Void (chibivoid renames every one of them, so "chibi" must not precede).
const VOID_TOKEN_RE =
  /(?<![A-Za-z0-9_-])void\/[a-z]|(?<![A-Za-z0-9_])\.void\/|(?<![A-Za-z0-9_-])void\.(?:config|lock|cloud)|X-Void|__void|@void\/|\bvoid(?:Plugin|React)\b|virtual:void-|\bvoid_worker\b|voidzero-dev\/void|`(?:npx )?void [a-z]/;
const VOID_IMPORT_RE = /from\s+["'](void(?:\/[\w./-]+)?|@void\/[\w./-]+)["']/;
const VOID_CLI_RE = /(?:^|[\s$>])(?:npx |pnpm (?:exec )?|vp exec )?void (?:deploy|prepare|init|dev|db|gen|secret|migrate|info|build|preview)\b/;

const CONTINUATION_RE = /^(?:この|これ|その|それ|ここで|また、|なお、|ただし、|さらに、|つまり|そのため|よって、|一方、)/;

function mentionsVoid(text) {
  return VOID_WORD_RE.test(text) || VOID_TOKEN_RE.test(text);
}

/**
 * Picks the passages that make claims about Void:
 *   - everything in the chapter's "Void の実装" section,
 *   - any other prose that names Void (or a Void-only token), plus what it introduces: the block
 *     after a trailing colon, the subsections after "次の…", and the paragraphs that carry on with
 *     "この…" or "なお、…",
 *   - hand-written code blocks that use the Void API or CLI,
 *   - comment lines mentioning Void inside any other code block (usually embedded chibivoid code).
 */
function selectPassages(chapter) {
  const passages = [];
  const { blocks } = chapter;
  const taken = new Set();
  const numbered = (block) => block.lines.map((text, offset) => ({ n: block.start + (block.kind === 'code' ? 1 : 0) + offset, text }));
  const take = (block, kind, lines = numbered(block)) => {
    if (taken.has(block)) return;
    taken.add(block);
    passages.push({ block, kind, lines });
  };
  blocks.forEach((block, index) => {
    const inVoidSection = block.section !== null && VOID_SECTION_RE.test(block.section);
    if (inVoidSection) {
      if (block.kind !== 'heading') take(block, 'void-section');
      return;
    }
    if (block.kind === 'prose') {
      if (!mentionsVoid(block.lines.join('\n'))) return;
      const lines = numbered(block);
      const isTable = block.lines.every((line) => line.trimStart().startsWith('|'));
      // A long table (the glossary) is mostly about other things: keep its header and the rows that name Void.
      take(block, 'body', isTable && lines.length > 8 ? lines.filter((line, i) => i < 2 || mentionsVoid(line.text)) : lines);
      const next = blocks[index + 1];
      const last = block.lines[block.lines.length - 1].trimEnd();
      const nextText = next ? next.lines.join('\n') : '';
      // A block introduced with a colon belongs to the claim, unless it is plainly chibivoid's own.
      const chibivoidOnly = /chibivoid/i.test(nextText) && !mentionsVoid(nextText);
      if (next && /[:：]$/.test(last) && next.kind !== 'heading' && next.lines.length <= 60 && !next.embed && !chibivoidOnly) {
        take(next, next.kind === 'code' ? 'introduced-code' : 'body');
      }
      // 「Void の Pages は、次の 3 つの考え方により設計されています。」 announces the subsections that follow:
      // their paragraphs describe Void too, whether or not they repeat its name.
      if (block.level >= 2 && /次の[^。]*。\s*$/.test(last)) {
        let added = 0;
        for (let j = index + 1; j < blocks.length && added < 12; j++) {
          const follow = blocks[j];
          if (follow.kind === 'heading') {
            if (follow.level <= block.level) break;
            continue;
          }
          if (follow.kind !== 'prose' || taken.has(follow) || mentionsVoid(follow.lines.join('\n'))) continue;
          take(follow, 'continuation');
          added++;
        }
      }
      // A paragraph that opens with "この…", "なお、…" and the like carries the previous one's subject on.
      for (let j = index + 1; j < blocks.length; j++) {
        const follow = blocks[j];
        if (taken.has(follow)) continue;
        if (follow.kind !== 'prose' || follow.heading !== block.heading || !CONTINUATION_RE.test(follow.lines[0])) break;
        if (mentionsVoid(follow.lines.join('\n'))) break; // a passage in its own right
        take(follow, 'continuation');
      }
      return;
    }
    if (block.kind === 'code') {
      const text = block.lines.join('\n');
      if (!block.embed && !/chibivoid/i.test(text) && (VOID_IMPORT_RE.test(text) || VOID_CLI_RE.test(text))) {
        take(block, 'api-example');
        return;
      }
      const comments = numbered(block).filter((line) => VOID_WORD_RE.test(line.text) && /\/\/|\/\*|^\s*[-+ ]?\s*\*|#/.test(line.text));
      if (comments.length > 0) take(block, 'code-comment', comments);
    }
  });
  return passages.sort((a, b) => a.lines[0].n - b.lines[0].n);
}

// ---------------------------------------------------------------------------------------------
// The Void repository at two commits
// ---------------------------------------------------------------------------------------------

/** Runs fn while holding a lock next to the clone, so that parallel audits do not trip over each other. */
function withLock(cloneDir, fn) {
  const lock = `${cloneDir}.lock`;
  const deadline = Date.now() + 5 * 60_000;
  mkdirSync(dirname(lock), { recursive: true });
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let age = 0;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        continue; // released in the meantime
      }
      if (age > 15 * 60_000) {
        rmSync(lock, { recursive: true, force: true }); // left behind by a run that was killed
        continue;
      }
      if (Date.now() > deadline) fail(`another run seems to be preparing an audit (${lock}); remove that directory if none is`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    }
  }
  // fail() ends the process, which skips finally blocks, so the lock is also released on exit.
  const release = () => rmSync(lock, { recursive: true, force: true });
  process.once('exit', release);
  try {
    return fn();
  } finally {
    release();
    process.off('exit', release);
  }
}

function ensureClone(dir, { fetch }) {
  if (!existsSync(join(dir, '.git'))) {
    if (!fetch) fail(`there is no Void clone at ${dir} yet, and --no-fetch forbids creating one`);
    if (existsSync(dir) && readdirSync(dir).length > 0) fail(`${dir} exists and is not a clone made by this script; pass another --void-dir`);
    const args = ['clone', '--quiet', '--no-checkout', '--single-branch', '--branch', 'main', VOID_URL, dir];
    console.error(`cloning ${VOID_URL} into ${dir} (first run only; this can take a few minutes)...`);
    try {
      execFileSync('git', args, { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      fail(`git clone failed: ${errorText(error)}`);
    }
    git(dir, ['config', MANAGED_KEY, 'true']);
    return { fetched: true };
  }
  if (tryGit(dir, ['config', '--get', MANAGED_KEY]) !== 'true') {
    fail(
      `${dir} is a git repository that this script did not create. It keeps its own clone so that it never ` +
        'has to touch a working copy that may hold your work. Pass --void-dir <a new path>.',
    );
  }
  if (!fetch) return { fetched: false };
  try {
    git(dir, ['fetch', '--quiet', '--tags', '--prune', 'origin']);
    return { fetched: true };
  } catch (error) {
    warn(`git fetch failed (${errorText(error)}). Auditing against what the clone already has, which may be stale.`);
    return { fetched: false };
  }
}

/** Checks the commit out as a worktree of the clone. Only a directory this script made is ever replaced. */
function prepareCheckout(cloneDir, checkoutDir, sha) {
  tryGit(cloneDir, ['worktree', 'prune']);
  if (existsSync(checkoutDir)) {
    const common = tryGit(checkoutDir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    if (!common || resolve(common) !== resolve(cloneDir, '.git')) {
      fail(`${checkoutDir} exists and is not a checkout made by this script; pass another --out`);
    }
    git(checkoutDir, ['checkout', '--quiet', '--detach', '--force', sha]);
    return;
  }
  git(cloneDir, ['worktree', 'add', '--quiet', '--detach', checkoutDir, sha]);
}

function commitInfo(dir, sha) {
  const [full, date, subject] = git(dir, ['log', '-1', '--format=%H%x09%ad%x09%s', '--date=short', sha]).trim().split('\t');
  const pkg = tryGit(dir, ['show', `${full}:packages/void/package.json`]);
  let version = null;
  try {
    version = pkg ? JSON.parse(pkg).version : null;
  } catch {
    // An unparsable package.json only costs us the version label.
  }
  return { sha: full, short: full.slice(0, 7), date, subject, version };
}

/** Release tags that HEAD contains and the baseline does not, oldest first, and how far HEAD is past the last one. */
function releaseTags(dir, baseSha, headSha) {
  const tags = (tryGit(dir, ['tag', '--merged', headSha, '--no-merged', baseSha, '--sort=creatordate']) ?? '').split('\n').filter(Boolean);
  const described = /^(.+)-(\d+)-g[0-9a-f]+$/.exec(tryGit(dir, ['describe', '--tags', '--long', headSha]) ?? '');
  return { tags, nearest: described ? { tag: described[1], ahead: Number(described[2]) } : null };
}

function listTree(dir, sha) {
  const files = new Map();
  const dirs = new Set();
  for (const entry of git(dir, ['ls-tree', '-r', '-l', '-z', sha]).split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const [, type, oid, size] = entry.slice(0, tab).trim().split(/\s+/);
    if (type !== 'blob') continue;
    const path = entry.slice(tab + 1);
    files.set(path, { oid, size: Number(size) });
    for (let slash = path.lastIndexOf('/'); slash > 0; slash = path.lastIndexOf('/', slash - 1)) {
      const parent = path.slice(0, slash);
      if (dirs.has(parent)) break;
      dirs.add(parent);
    }
  }
  return { sha, files, dirs };
}

const TEXT_EXT_RE = /\.(?:tsx?|mts|cts|jsx?|mjs|cjs|json|jsonc|md|vue|svelte|ya?ml|toml|css|html|sql|sh|txt)$/;
const TEST_PATH_RE = /(?:^|\/)(?:tests?|__tests__|__snapshots__|fixtures|e2e)\/|\.(?:test|spec|bench)\.[cm]?[jt]sx?$|CHANGELOG/i;

/** Files we search for identifiers and quotes: Void's packages and docs, not the platform or playgrounds. */
function inCorpus(path, size) {
  if (size > 1_500_000 || !TEXT_EXT_RE.test(path)) return false;
  if (/(?:^|\/)(?:node_modules|dist)\//.test(path) || /(?:^|\/)pnpm-lock\.yaml$/.test(path)) return false;
  return path.startsWith('packages/') || path.startsWith('docs/') || !path.includes('/');
}

/** Lower is searched first, so that the example location reported for a hit is the most useful one. */
function corpusRank(path) {
  const test = TEST_PATH_RE.test(path) ? 10 : 0;
  if (path.startsWith('packages/void/src/')) return test;
  if (/^packages\/[^/]+\/src\//.test(path)) return 1 + test;
  if (path.startsWith('packages/')) return 2 + test;
  if (path.startsWith('docs/')) return 3 + test;
  return 4 + test;
}

function readBlobs(dir, oids) {
  const result = spawnSync('git', ['cat-file', '--batch'], { cwd: dir, input: `${oids.join('\n')}\n`, maxBuffer: 1 << 30 });
  if (result.status !== 0) fail(`git cat-file failed: ${String(result.stderr).trim()}`);
  const buffer = result.stdout;
  const blobs = new Map();
  let pos = 0;
  while (pos < buffer.length) {
    const newline = buffer.indexOf(10, pos);
    if (newline < 0) break;
    const [oid, type, size] = buffer.toString('utf8', pos, newline).split(' ');
    if (type === 'missing') {
      pos = newline + 1;
      continue;
    }
    const start = newline + 1;
    blobs.set(oid, buffer.toString('utf8', start, start + Number(size)));
    pos = start + Number(size) + 1;
  }
  return blobs;
}

/**
 * Both commits share most blobs, so each distinct blob is loaded once and laid out in one haystack.
 * A search then answers "is this string anywhere at the baseline?" and "anywhere at HEAD?" in a
 * single pass, visiting each blob at most once.
 */
function buildCorpus(dir, base, head) {
  const byOid = new Map();
  for (const [which, tree] of [
    ['base', base],
    ['head', head],
  ]) {
    for (const [path, { oid, size }] of tree.files) {
      if (!inCorpus(path, size)) continue;
      let entry = byOid.get(oid);
      if (!entry) byOid.set(oid, (entry = { oid, base: [], head: [], rank: 99 }));
      entry[which].push(path);
      entry.rank = Math.min(entry.rank, corpusRank(path));
    }
  }
  const entries = [...byOid.values()].sort((a, b) => a.rank - b.rank || (a.head[0] ?? a.base[0]).localeCompare(b.head[0] ?? b.base[0]));
  const blobs = readBlobs(
    dir,
    entries.map((entry) => entry.oid),
  );
  const starts = [];
  const parts = [];
  let offset = 0;
  for (const entry of entries) {
    const text = blobs.get(entry.oid) ?? '';
    entry.text = text;
    starts.push(offset);
    parts.push(text, '\n\u0000\n');
    offset += text.length + 3;
  }
  const haystack = parts.join('');
  const textOf = (tree, path) => {
    const file = tree.files.get(path);
    return file ? byOid.get(file.oid)?.text : undefined;
  };
  /** Calls visit(entry) for every blob that contains needle, until visit returns true. */
  const scan = (needle, visit) => {
    let pos = 0;
    for (;;) {
      const hit = haystack.indexOf(needle, pos);
      if (hit < 0) return;
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= hit) lo = mid;
        else hi = mid - 1;
      }
      if (visit(entries[lo])) return;
      if (lo + 1 >= starts.length) return;
      pos = starts[lo + 1];
    }
  };
  const cache = new Map();
  /** Where a string occurs: up to three example paths at each commit (empty when absent). */
  const locate = (needle) => {
    let found = cache.get(needle);
    if (found) return found;
    found = { base: [], head: [] };
    scan(needle, (entry) => {
      if (found.base.length < 3 && entry.base.length > 0) found.base.push(entry.base[0]);
      if (found.head.length < 3 && entry.head.length > 0) found.head.push(entry.head[0]);
      return found.base.length >= 3 && found.head.length >= 3;
    });
    cache.set(needle, found);
    return found;
  };
  return { textOf, scan, locate, size: haystack.length, blobCount: entries.length };
}

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

const PATH_EXT_RE = /\.(?:tsx?|mts|cts|jsx?|mjs|cjs|json|jsonc|md|vue|svelte|ya?ml|toml)$/;

const DEFINITION_HEAD = String.raw`(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*\*?|const|let|var|class|type|interface|enum)\s+`;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const indentOf = (line) => line.length - line.trimStart().length;

const REGEX_PRECEDERS = new Set([...'(,=:[!&|?{};+-*%<>~^']);
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'void', 'delete', 'throw', 'new', 'do', 'else', 'yield', 'await', 'instanceof']);
const nestingCache = new Map();

/**
 * For every line of a source file: how many brackets and template literals are open where the line
 * starts, and whether that position is inside template text. Indentation alone cannot tell where a
 * function ends, because Void generates code from multi-line template literals whose content starts
 * in column 0. Returns null when the scan loses track, so that callers decline to answer rather
 * than answer wrongly.
 */
function scanNesting(text) {
  if (nestingCache.has(text)) return nestingCache.get(text);
  const depth = [0];
  const inTemplate = [false];
  const stack = [];
  const n = text.length;
  let last = ''; // the last significant character of code, to tell a regex from a division
  let wordStart = -1;
  let lost = false;
  const newline = () => {
    depth.push(stack.length);
    inTemplate.push(stack[stack.length - 1] === '`');
  };
  for (let i = 0; i < n && !lost; ) {
    const c = text[i];
    if (stack[stack.length - 1] === '`') {
      if (c === '\\') {
        if (text[i + 1] === '\n') newline();
        i += 2;
      } else if (c === '`') {
        stack.pop();
        last = '`';
        i++;
      } else if (c === '$' && text[i + 1] === '{') {
        stack.push('${');
        last = '{';
        i += 2;
      } else {
        if (c === '\n') newline();
        i++;
      }
      continue;
    }
    if (c === '\n') {
      newline();
      i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      const stop = text.indexOf('\n', i);
      i = stop < 0 ? n : stop;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      const stop = close < 0 ? n : close + 2;
      for (let k = i; k < stop; k++) if (text[k] === '\n') newline();
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < n && text[k] !== c && text[k] !== '\n') {
        if (text[k] === '\\' && text[k + 1] === '\n') newline(); // a line continuation inside a string
        k += text[k] === '\\' ? 2 : 1;
      }
      i = text[k] === c ? k + 1 : Math.min(k, n);
      last = c;
      continue;
    }
    if (c === '`') {
      stack.push('`');
      i++;
      continue;
    }
    if (c === '/') {
      let regexAllowed = last === '' || REGEX_PRECEDERS.has(last);
      if (!regexAllowed && /[\w$]/.test(last) && wordStart >= 0) regexAllowed = REGEX_KEYWORDS.has(text.slice(wordStart, i).trim());
      if (regexAllowed) {
        let k = i + 1;
        let inClass = false;
        while (k < n && text[k] !== '\n') {
          const d = text[k];
          if (d === '\\') {
            k += 2;
            continue;
          }
          if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) break;
          k++;
        }
        if (text[k] === '/') {
          i = k + 1;
          last = '/';
          continue;
        }
      }
    }
    if (c === '{' || c === '(' || c === '[') stack.push(c);
    else if (c === '}' || c === ')' || c === ']') {
      const open = stack.pop();
      lost = !((c === '}' && (open === '{' || open === '${')) || (c === ')' && open === '(') || (c === ']' && open === '['));
    }
    if (!/\s/.test(c)) {
      if (/[\w$]/.test(c)) {
        if (wordStart < 0 || !/[\w$]/.test(text[i - 1])) wordStart = i;
      } else wordStart = -1;
      last = c;
    }
    i++;
  }
  // Every bracket closed, and one entry per line: otherwise the answers would be about the wrong lines.
  const result = lost || stack.length !== 0 || depth.length !== text.split('\n').length ? null : { depth, inTemplate };
  nestingCache.set(text, result);
  return result;
}

/** The lines of the definition that starts at lines[at]: until its brackets close, plus the comment above. */
function definitionBlock(lines, nesting, at) {
  const base = nesting.depth[at];
  const indent = indentOf(lines[at]);
  let end = at;
  for (let j = at + 1; j < lines.length; j++) {
    if (nesting.depth[j] > base) {
      end = j; // still inside its brackets or a template literal
      continue;
    }
    if (lines[j].trim() === '') continue;
    if (indentOf(lines[j]) > indent) {
      end = j; // a continuation without brackets: "? a : b", ".then(...)", "| Member"
      continue;
    }
    break;
  }
  let start = at;
  while (start > 0 && nesting.depth[start - 1] === base && /^(?:\/\/|\/\*|\*|@)/.test(lines[start - 1].trimStart())) start--;
  return { start, end };
}

/** Finds the definition of a function, constant, class or type by name in one file's text. */
function findDefinition(text, name) {
  if (text === undefined) return null;
  const nesting = scanNesting(text);
  if (!nesting) return null;
  const lines = text.split('\n');
  const declared = new RegExp(`^\\s*${DEFINITION_HEAD}${escapeRegExp(name)}(?![\\w$])`);
  // A method: "name(a, b) {" or "name(a): Type {". A call such as "name(() => {" is not one.
  const member = new RegExp(`^\\s+(?:(?:public|private|protected|static|readonly|override|async|get|set)\\s+)*${escapeRegExp(name)}\\s*(?:<[^>]*>)?\\([^()]*\\)\\s*(?::\\s*[^=]+)?\\{\\s*$`);
  let best = null;
  const consider = (at) => {
    const block = definitionBlock(lines, nesting, at);
    // Overload signatures are one line each; the implementation is the longest candidate.
    if (!best || block.end - at > best.end - best.at) best = { ...block, at };
  };
  lines.forEach((line, at) => {
    if (!nesting.inTemplate[at] && declared.test(line)) consider(at);
  });
  if (!best) {
    const at = lines.findIndex((line, i) => !nesting.inTemplate[i] && member.test(line));
    if (at >= 0) consider(at);
  }
  if (!best) return null;
  const body = lines.slice(best.at, best.end + 1).join('\n');
  return {
    start: best.start + 1,
    end: best.end + 1,
    length: best.end - best.at + 1,
    oneLine: best.end === best.at ? lines[best.at].trim() : null,
    text: lines.slice(best.start, best.end + 1).join('\n'),
    body,
  };
}

/** The lines removed from and added to a small block of code (longest common subsequence on lines). */
function lineDiff(beforeText, afterText) {
  const a = beforeText.split('\n');
  const b = afterText.split('\n');
  const lcs = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (j < b.length && (i === a.length || lcs[i][j + 1] >= lcs[i + 1][j])) out.push(`+ ${b[j++].trim()}`);
    else out.push(`- ${a[i++].trim()}`);
  }
  return out.filter((line) => line.length > 2);
}

const NOT_CALLEES = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'await', 'super', 'import', 'constructor', 'async']);
/** Names a definition calls directly (not methods: "x.map(" is skipped). */
function calleesOf(definition, own) {
  const names = new Set();
  for (const m of definition.body.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\(/g)) {
    if (!NOT_CALLEES.has(m[1]) && m[1] !== own) names.add(m[1]);
  }
  return names;
}

function isPathLike(token) {
  if (!/^[\w@.\-[\]/]+$/.test(token)) return false;
  if (token.startsWith('/') || token.startsWith('.') || /chibivoid/i.test(token)) return false;
  return token.endsWith('/') || PATH_EXT_RE.test(token);
}

function createAuditor({ dir, base, head, corpus, citedPackages }) {
  const renames = new Map();
  const changed = new Map();
  for (const line of git(dir, ['diff', '-M', '--name-status', '--no-color', base.sha, head.sha]).split('\n')) {
    const [status, a, b] = line.split('\t');
    if (!status) continue;
    if (status.startsWith('R')) {
      renames.set(a, b);
      changed.set(a, { status: 'renamed', to: b });
    } else if (status === 'D') changed.set(a, { status: 'deleted' });
    else if (status === 'A') changed.set(a, { status: 'added' });
    else changed.set(a, { status: 'modified' });
  }
  const numstat = new Map();
  for (const line of git(dir, ['diff', '--numstat', '--no-renames', '--no-color', base.sha, head.sha]).split('\n')) {
    const [added, deleted, path] = line.split('\t');
    if (path) numstat.set(path, { added, deleted });
  }
  const lineCount = (tree, path) => {
    const text = corpus.textOf(tree, path);
    if (text === undefined) return null;
    return text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  };
  // A short path ("cli/deploy.ts") can only mean a file in a package the book cites somewhere in full.
  const inCitedPackage = (path) => {
    const m = /^packages\/([^/]+)\/src\//.exec(path);
    return m !== null && (citedPackages.size === 0 || citedPackages.has(m[1]));
  };
  const srcFiles = (tree) => [...tree.files.keys()].filter((path) => inCitedPackage(path) && !TEST_PATH_RE.test(path));
  const suffixPool = [...new Set([...srcFiles(base), ...srcFiles(head)])];
  const commitCache = new Map();
  const commitsFor = (path) => {
    if (!commitCache.has(path)) {
      const out = git(dir, ['log', '--format=%h %ad %s', '--date=short', `${base.sha}..${head.sha}`, '--', path]).trim();
      commitCache.set(path, out ? out.split('\n') : []);
    }
    return commitCache.get(path);
  };

  function describeFile(path) {
    const atBase = base.files.has(path);
    const atHead = head.files.has(path);
    const info = { path, kind: 'file', atBase, atHead, linesBase: lineCount(base, path), linesHead: lineCount(head, path) };
    if (atBase && !atHead) {
      const to = renames.get(path);
      info.status = to ? 'renamed' : 'deleted';
      if (to) {
        info.to = to;
        info.linesHead = lineCount(head, to);
      }
    } else if (!atBase && atHead) info.status = 'added-after-baseline';
    else if (changed.get(path)?.status === 'modified') {
      info.status = 'modified';
      info.numstat = numstat.get(path) ?? null;
    } else info.status = 'unchanged';
    info.commits = commitsFor(path);
    return info;
  }

  function describeDir(path) {
    const prefix = `${path}/`;
    const children = (tree) => {
      const names = new Set();
      for (const file of tree.files.keys()) {
        if (file.startsWith(prefix)) names.add(file.slice(prefix.length).split('/')[0]);
      }
      return names;
    };
    const before = children(base);
    const after = children(head);
    const touched = [...changed.keys()].filter((file) => file.startsWith(prefix));
    return {
      path,
      kind: 'dir',
      atBase: base.dirs.has(path),
      atHead: head.dirs.has(path),
      status: !head.dirs.has(path) ? 'deleted' : touched.length > 0 ? 'modified' : 'unchanged',
      changedFiles: touched.length,
      addedEntries: [...after].filter((name) => !before.has(name)).sort(),
      removedEntries: [...before].filter((name) => !after.has(name)).sort(),
    };
  }

  /**
   * Resolves a backticked path. The book writes Void paths from the repository root, but shortens
   * them ("cli/deploy.ts", "response.ts") when the surrounding text makes the package obvious.
   */
  function resolvePath(token, { allowSuffix, recent }) {
    const clean = token.replace(/\/$/, '');
    // Every full path the book cites starts with packages/. Anything else that happens to exist in
    // the Void repository ("playground/", "vite.config.ts", "docs/...") is the reader's own project.
    if (/^packages\//.test(clean)) {
      if (base.dirs.has(clean) || head.dirs.has(clean)) return { token, ...describeDir(clean), exact: true };
      if (base.files.has(clean) || head.files.has(clean)) return { token, ...describeFile(clean), exact: true };
      return { token, path: clean, kind: token.endsWith('/') ? 'dir' : 'file', status: 'not-found', atBase: false, atHead: false, exact: true };
    }
    if (token.endsWith('/')) return null;
    const candidates = suffixPool.filter((path) => path.endsWith(`/${clean}`));
    if (candidates.length === 0) return null;
    if (!allowSuffix) {
      // Outside the "Void の実装" sections a short path may just as well be chibivoid's own file,
      // so only report it when a file by that name existed at the baseline and is gone now.
      const stillThere = candidates.some((path) => head.files.has(path));
      return stillThere ? null : { token, path: candidates[0], kind: 'file', status: 'suffix-gone', atBase: true, atHead: false, exact: false, candidates };
    }
    const score = (path) => {
      let best = 0;
      recent.forEach((other, age) => {
        const a = path.split('/');
        const b = other.split('/');
        let common = 0;
        while (common < a.length - 1 && common < b.length && a[common] === b[common]) common++;
        best = Math.max(best, common * 10 - age);
      });
      return best + (path.startsWith('packages/void/src/') ? 5 : 0);
    };
    const ranked = candidates.map((path) => ({ path, score: score(path) })).sort((a, b) => b.score - a.score || a.path.length - b.path.length);
    const ambiguous = ranked.length > 1 && ranked[0].score === ranked[1].score;
    return { token, ...describeFile(ranked[0].path), exact: false, ambiguous, candidates: ambiguous ? ranked.slice(0, 6).map((c) => c.path) : undefined };
  }

  /** camelCase, snake_case, kebab-case, dotted or namespaced names, dates, phrases: text that is specific to one place. */
  const isDistinctive = (text) => text.length >= 5 && (/[a-z][A-Z]/.test(text) || /[_\-.:/ ]/.test(text) || /\d{2,}/.test(text));

  /** Spellings of a backticked token worth searching for, most specific first. */
  function variants(token) {
    const list = [token];
    const push = (value) => {
      if (value && value.length >= 3 && !list.includes(value)) list.push(value);
    };
    push(token.replace(/\(\)$/, ''));
    const callee = token.split(/[(<]/)[0].trim();
    push(callee);
    if (/^[\w$.]+$/.test(callee) && callee.includes('.')) {
      const last = callee.split('.').pop();
      if (last.length >= 4) push(last);
    }
    for (const value of [...list]) {
      if (value.includes('"')) push(value.replaceAll('"', "'"));
      else if (value.includes("'")) push(value.replaceAll("'", '"'));
    }
    return list;
  }

  /**
   * Looks a backticked literal up at both commits. Only a literal that existed at the baseline can
   * tell us anything: "gone" when it is nowhere at HEAD, "moved" when it left the file the same
   * line of the book attributes it to.
   */
  function checkLiteral(token, files) {
    if (token.length < 3 || /[^\x20-\x7e]/.test(token) || /chibivoid/i.test(token)) return null;
    for (const needle of variants(token)) {
      // Everyday words (`GET`, `params`, `<form>`) occur all over any codebase; where they occur says nothing.
      if (!isDistinctive(needle)) continue;
      const where = corpus.locate(needle);
      if (where.base.length === 0) continue;
      const result = { token, needle, status: 'ok', baseExamples: where.base, headExamples: where.head };
      if (where.head.length === 0) {
        result.status = 'gone';
        return result;
      }
      const cited = files.filter((file) => file.kind === 'file' && corpus.textOf(base, file.path)?.includes(needle));
      if (cited.length > 0) {
        const still = cited.some((file) => corpus.textOf(head, file.to ?? file.path)?.includes(needle));
        if (!still) {
          result.status = 'moved';
          result.citedFiles = cited.map((file) => file.path);
        }
      }
      return result;
    }
    return { token, status: 'not-in-void' };
  }

  const normalizeQuote = (text) => text.replaceAll('`', '').replace(/\s+/g, ' ').trim();

  /** Checks text the book quotes verbatim from Void (a comment, a log message, the docs, the README). */
  function checkQuote(quote) {
    const wanted = normalizeQuote(quote);
    const fragments = quote
      .split('`')
      .map((part) => part.trim())
      .filter((part) => part.length >= 8)
      .sort((a, b) => b.length - a.length);
    const anchor = fragments[0] ?? wanted;
    const found = { base: [], head: [] };
    corpus.scan(anchor, (entry) => {
      if (!normalizeQuote(entry.text).includes(wanted)) return false;
      if (found.base.length < 3 && entry.base.length > 0) found.base.push(entry.base[0]);
      if (found.head.length < 3 && entry.head.length > 0) found.head.push(entry.head[0]);
      return found.base.length >= 3 && found.head.length >= 3;
    });
    const status = found.base.length === 0 ? (found.head.length === 0 ? 'not-in-void' : 'ok') : found.head.length === 0 ? 'gone' : 'ok';
    return { quote, status, baseExamples: found.base, headExamples: found.head };
  }

  /** Checks a code block inside a "Void の実装" section line by line: is it still an excerpt of Void? */
  function checkExcerpt(lines) {
    const meaningful = lines.map((line) => line.trim()).filter((line) => line.length >= 8 && /[A-Za-z]{3}/.test(line));
    let atBase = 0;
    const missing = [];
    for (const line of meaningful) {
      const where = corpus.locate(line);
      if (where.base.length === 0) continue;
      atBase++;
      if (where.head.length === 0) missing.push({ line, wasIn: where.base[0] });
    }
    return { lines: meaningful.length, atBase, missing };
  }

  const definedNames = new Map();
  const moduleNames = new Map();
  /** The names a source file declares at module level (not inside a function or a template literal). */
  function namesDeclaredIn(tree, path) {
    const { oid } = tree.files.get(path);
    let names = definedNames.get(oid);
    if (!names) {
      names = new Set();
      const text = corpus.textOf(tree, path) ?? '';
      const nesting = scanNesting(text);
      const declared = new RegExp(`^${DEFINITION_HEAD}([A-Za-z_$][\\w$]*)`);
      text.split('\n').forEach((line, at) => {
        if (nesting && (nesting.depth[at] !== 0 || nesting.inTemplate[at])) return;
        const m = declared.exec(line);
        if (m) names.add(m[1]);
      });
      definedNames.set(oid, names);
    }
    return names;
  }
  const isSourceFile = (path) => /^packages\/[^/]+\/src\//.test(path) && !TEST_PATH_RE.test(path) && /\.[cm]?[jt]sx?$/.test(path);
  /** name → the source files that declare it at module level, at one commit (tests excluded). */
  function moduleIndex(tree) {
    let index = moduleNames.get(tree.sha);
    if (!index) {
      index = new Map();
      for (const path of tree.files.keys()) {
        if (!isSourceFile(path)) continue;
        for (const name of namesDeclaredIn(tree, path)) {
          if (!index.has(name)) index.set(name, []);
          index.get(name).push(path);
        }
      }
      moduleNames.set(tree.sha, index);
    }
    return index;
  }
  const definingFiles = (tree, name) => moduleIndex(tree).get(name) ?? [];

  /** When a file only imports or re-exports a name, finds what it stands for: `import { A as NAME } from './x'`. */
  function followAlias(tree, path, name) {
    const text = corpus.textOf(tree, path);
    if (!text) return null;
    const m = new RegExp(`(?:import|export)\\s+(?:type\\s+)?\\{[^}]*?(?:\\b([A-Za-z_$][\\w$]*)\\s+as\\s+)?\\b${escapeRegExp(name)}\\b[^}]*\\}\\s*from\\s*['"](\\.[^'"]+)['"]`).exec(text);
    if (!m) return null;
    const original = m[1] ?? name;
    const target = join(dirname(path), m[2]);
    for (const candidate of [target, target.replace(/\.[cm]?js$/, '.ts'), `${target}.ts`, `${target}.tsx`, `${target}/index.ts`]) {
      const definition = findDefinition(corpus.textOf(tree, candidate), original);
      if (definition) return { name: original, path: candidate, definition };
    }
    return null;
  }

  /**
   * Compares the definition of a name at both commits: in a file the same line cites, or else (when
   * `anywhere` is set) in the only source file that declares it at module level. Returns null when
   * there is nothing to compare.
   */
  function describeDefinition(name, files, anywhere) {
    let before = null;
    let after = null;
    let basePath = null;
    let headPath = null;
    for (const file of files.filter((f) => f.kind === 'file')) {
      const b = findDefinition(corpus.textOf(base, file.path), name);
      const h = findDefinition(corpus.textOf(head, file.to ?? file.path), name);
      if (!b && !h) continue;
      before = b;
      after = h;
      basePath = file.path;
      headPath = file.to ?? file.path;
      break;
    }
    const cited = before !== null || after !== null;
    if (!cited && !anywhere) return null;
    // The sentence ties the name to a file that mentions it without declaring it (generated code, a call):
    // a declaration of the same name somewhere else in the repository is then a different thing.
    const mentions = (file) => corpus.textOf(base, file.path)?.includes(name) || corpus.textOf(head, file.to ?? file.path)?.includes(name);
    if (!cited && files.some((file) => file.kind === 'file' && file.onLine && mentions(file))) return null;
    let alias = null;
    if (!before) {
      const candidates = definingFiles(base, name);
      if (!cited && candidates.length !== 1) return null;
      if (candidates.length === 1) {
        basePath = candidates[0];
        before = findDefinition(corpus.textOf(base, basePath), name);
      }
    }
    if (!after) {
      if (cited) alias = followAlias(head, headPath, name);
      const candidates = definingFiles(head, name);
      if (candidates.length === 1) {
        headPath = candidates[0];
        after = findDefinition(corpus.textOf(head, headPath), name);
      } else if (!cited && candidates.length > 1) return null;
    }
    if (!before && !after) return null;
    const same = before !== null && after !== null && before.text === after.text;
    const result = { name, before, after, basePath, headPath, cited, same, alias };
    const known = (tree) => moduleIndex(tree);
    if (before && after && !same) {
      // Which project functions it stopped calling and started calling: the shortest summary of a behaviour change.
      const was = calleesOf(before, name);
      const now = calleesOf(after, name);
      result.dropped = [...was].filter((callee) => !now.has(callee) && known(base).has(callee));
      result.added = [...now].filter((callee) => !was.has(callee) && known(head).has(callee));
      // A small definition can simply be shown: that is quicker to read than any summary.
      if (before.length <= 40 && after.length <= 40 && !(before.oneLine && after.oneLine)) {
        const diff = lineDiff(before.text, after.text);
        if (diff.length <= 14) result.diff = diff;
      }
    } else if (same && after.length <= 40) {
      // A short function that did not change may only delegate: say what happened to what it calls.
      result.delegates = [...calleesOf(after, name)]
        .map((callee) => {
          const b = findDefinition(corpus.textOf(base, basePath), callee);
          const h = findDefinition(corpus.textOf(head, headPath), callee);
          if (!b || !h || h.length <= after.length) return null;
          const was = calleesOf(b, callee);
          const now = calleesOf(h, callee);
          return {
            name: callee,
            same: b.text === h.text,
            definition: h,
            lengthBefore: b.length,
            dropped: [...was].filter((x) => !now.has(x) && known(base).has(x)),
            added: [...now].filter((x) => !was.has(x) && known(head).has(x)),
          };
        })
        .filter(Boolean);
    }
    return result;
  }

  /** Where a string that is not a declared name occurs in the source at HEAD, when that is only a few files. */
  function occurrencesOf(needle, citedFiles) {
    if (citedFiles.some((file) => file.kind === 'file' && corpus.textOf(head, file.to ?? file.path)?.includes(needle))) return null;
    const paths = [];
    corpus.scan(needle, (entry) => {
      for (const path of entry.head) if (isSourceFile(path) && !paths.includes(path)) paths.push(path);
      return paths.length > 4;
    });
    return paths.length > 0 && paths.length <= 4 ? paths.map((path) => describeFile(path)) : null;
  }

  const exportsCache = new Map();
  function packageExports(tree, pkgDir) {
    const key = `${tree.sha}:${pkgDir}`;
    if (!exportsCache.has(key)) {
      let value = null;
      try {
        const json = JSON.parse(git(dir, ['show', `${tree.sha}:${pkgDir}/package.json`]));
        value = { name: json.name, keys: Object.keys(json.exports ?? {}) };
      } catch {
        // No such package at this commit.
      }
      exportsCache.set(key, value);
    }
    return exportsCache.get(key);
  }

  /** `void/kv`, `@void/react/plugin`, ...: is that entry point still exported by the package? */
  function checkSpecifier(specifier) {
    const m = /^(void|@void\/[a-z0-9-]+)(\/[\w./-]+)?$/.exec(specifier);
    if (!m) return null;
    const pkgDir = m[1] === 'void' ? 'packages/void' : `packages/${m[1].slice('@void/'.length)}`;
    const key = m[2] ? `.${m[2]}` : '.';
    // An exports key may be a pattern such as "./client/*".
    const matches = (pattern) => {
      const [before, after] = pattern.split('*');
      return after === undefined ? pattern === key : key.length > before.length + after.length && key.startsWith(before) && key.endsWith(after);
    };
    const has = (tree) => {
      const pkg = packageExports(tree, pkgDir);
      return pkg ? pkg.keys.some(matches) : null;
    };
    const atBase = has(base);
    const atHead = has(head);
    const status = atHead ? 'ok' : atBase ? 'gone' : 'not-exported';
    return { specifier, pkgDir, key, atBase, atHead, status };
  }

  /** Import paths a package gained or lost: `void/html`, `@void/react/plugin`, ... */
  function exportsChange(pkgDir) {
    const before = packageExports(base, pkgDir);
    const after = packageExports(head, pkgDir);
    if (!before || !after) return null;
    const specifier = (key) => (key === '.' ? after.name : `${after.name}${key.slice(1)}`);
    const internal = (key) => key.startsWith('./_') || key.endsWith('.json');
    return {
      label: `import paths of ${after.name}`,
      added: after.keys.filter((key) => !before.keys.includes(key) && !internal(key)).map(specifier),
      removed: before.keys.filter((key) => !after.keys.includes(key) && !internal(key)).map(specifier),
    };
  }

  /** Changed, added and deleted files that sit directly in a directory, tests excluded. */
  function changesIn(directory) {
    const prefix = `${directory}/`;
    const entries = [];
    for (const [path, info] of changed) {
      if (!path.startsWith(prefix) || path.slice(prefix.length).includes('/') || TEST_PATH_RE.test(path)) continue;
      const stat = numstat.get(path);
      const churn = stat ? (Number(stat.added) || 0) + (Number(stat.deleted) || 0) : 0;
      entries.push({ path, name: path.slice(prefix.length), status: info.status, to: info.to, stat, churn });
    }
    for (const [from, to] of renames) {
      if (to.startsWith(prefix) && !to.slice(prefix.length).includes('/') && !from.startsWith(prefix)) {
        entries.push({ path: to, name: to.slice(prefix.length), status: 'added', stat: null, churn: 0 });
      }
    }
    return entries;
  }

  return { resolvePath, checkLiteral, checkQuote, checkExcerpt, checkSpecifier, exportsChange, describeDefinition, occurrencesOf, isDistinctive, changesIn, commitsFor, describeDir, describeFile, lineCount, changed };
}

// ---------------------------------------------------------------------------------------------
// Docs links
// ---------------------------------------------------------------------------------------------

/** VitePress' default heading slugger (mdit-vue). Close enough to tell a renamed heading from a live one. */
function vitepressSlug(text) {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/[\s~`!@#$%^&*()\-_+=[\]{}|\\;:"'“”‘’<>,.?/]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^(\d)/, '_$1')
    .toLowerCase();
}

function githubSlug(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

function headingSlugs(markdown, slugger) {
  const slugs = new Set();
  let fence = null;
  for (const line of markdown.split('\n')) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const m = /^#{1,6}\s+(.*?)\s*$/.exec(line);
    if (!m) continue;
    let text = m[1];
    const custom = /\s*\{#([^}]+)\}\s*$/.exec(text);
    if (custom) {
      slugs.add(custom[1]);
      text = text.slice(0, custom.index);
    }
    text = text
      .replace(/<[^>]+>/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .trim();
    slugs.add(slugger(text));
  }
  return slugs;
}

function checkLink(url, { dir, base, head }) {
  const show = (tree, path) => (tree.files.has(path) ? git(dir, ['show', `${tree.sha}:${path}`]) : null);
  const docs = /^https:\/\/void\.cloud(\/[^#?\s]*)?(?:\?[^#\s]*)?(?:#(.*))?$/.exec(url);
  if (docs) {
    const route = (docs[1] ?? '/').replace(/\.html$/, '');
    const anchor = docs[2] ? decodeURIComponent(docs[2]) : null;
    const stem = `docs${route.replace(/\/$/, '')}`;
    const candidates = route.endsWith('/') ? [`${stem}/index.md`] : [`${stem}.md`, `${stem}/index.md`];
    const file = candidates.find((path) => head.files.has(path));
    const wasAt = candidates.find((path) => base.files.has(path));
    if (!file) {
      return { url, status: wasAt ? 'page-gone' : 'page-not-in-repo', source: wasAt ?? candidates[0] };
    }
    if (!anchor) return { url, status: 'ok', source: file };
    const slugs = headingSlugs(show(head, file), vitepressSlug);
    if (slugs.has(anchor)) return { url, status: 'ok', source: file };
    const before = wasAt ? headingSlugs(show(base, wasAt), vitepressSlug) : new Set();
    return { url, status: before.has(anchor) ? 'anchor-gone' : 'anchor-not-found', source: file, anchor, available: [...slugs].slice(0, 40) };
  }
  const readme = /^https:\/\/github\.com\/voidzero-dev\/void\/?#(.+)$/.exec(url);
  if (readme && readme[1] === 'readme') return { url, status: 'ok', source: 'README.md' };
  if (readme) {
    const slugs = headingSlugs(show(head, 'README.md') ?? '', githubSlug);
    if (slugs.has(readme[1])) return { url, status: 'ok', source: 'README.md' };
    const before = headingSlugs(show(base, 'README.md') ?? '', githubSlug);
    return { url, status: before.has(readme[1]) ? 'anchor-gone' : 'anchor-not-found', source: 'README.md', anchor: readme[1], available: [...slugs] };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Auditing one chapter
// ---------------------------------------------------------------------------------------------

function auditChapter(name, bookDir, context) {
  const { auditor, isChibivoidPath } = context;
  const chapter = parseChapter(join(bookDir, `${name}.md`));
  const passages = selectPassages(chapter);
  const files = new Map();
  const flags = [];
  const cite = (info, line) => {
    const key = `${info.kind}:${info.path}`;
    if (!files.has(key)) files.set(key, { ...info, citedAt: [] });
    const entry = files.get(key);
    if (!entry.citedAt.includes(line)) entry.citedAt.push(line);
    if (info.ambiguous) entry.ambiguous = true;
  };
  const sectionFiles = []; // files cited so far, most recent first: where a name without a path probably lives
  const recent = [];
  const remember = (path) => {
    const at = recent.indexOf(path);
    if (at >= 0) recent.splice(at, 1);
    recent.unshift(path);
    recent.length = Math.min(recent.length, 4);
  };
  let okChecks = 0;
  const flag = (line, type, message, notes) => {
    flags.push({ line, type, message });
    notes?.push(message);
  };

  function checkSpecifierAt(specifier, line, notes, how = `\`${specifier}\``) {
    const result = auditor.checkSpecifier(specifier);
    if (!result) return false;
    if (result.status === 'ok') okChecks++;
    else flag(line, 'entry point', `${how}: "${result.key}" is ${result.status === 'gone' ? 'no longer' : 'not'} in ${result.pkgDir}/package.json exports at HEAD`, notes);
    return true;
  }

  function checkLiteralAt(token, lineFiles, line, notes) {
    const result = auditor.checkLiteral(token, lineFiles);
    if (!result || result.status === 'not-in-void') return null;
    if (result.status === 'ok') {
      okChecks++;
      return 'ok';
    }
    const shown = result.needle === token ? `\`${token}\`` : `\`${token}\` (searched as \`${result.needle}\`)`;
    if (result.status === 'gone') flag(line, 'identifier gone', `${shown}: at the baseline in ${result.baseExamples.join(', ')}; found nowhere at HEAD`, notes);
    else flag(line, 'identifier moved', `${shown}: was in ${result.citedFiles.join(', ')}, which no longer contains it (the same text still occurs in ${result.headExamples.join(', ')}, which may be unrelated)`, notes);
    return result.status;
  }

  /** The identifier a backticked token names: `foo()` and `Foo<T>` name foo and Foo. */
  const identifierOf = (token) => {
    const callee = token.replace(/\(\)$/, '').split(/[(<]/)[0].trim();
    // `defineHandler.withValidator()` is a member of a project function: it is looked up in its owner's file.
    const member = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/.exec(callee);
    if (member) return member[1].length >= 6 && /[a-z][A-Z]/.test(member[1]) && member[2].length >= 4 ? { owner: member[1], name: member[2] } : null;
    if (!/^[A-Za-z_$][\w$]*$/.test(callee) || callee.length < 4) return null;
    return token.endsWith(')') || auditor.isDistinctive(callee) ? { name: callee } : null;
  };
  const at = (path, def) => `${path}:${def.length === 1 ? def.end : `${def.end - def.length + 1}–${def.end}`}`;

  let changedDefinitions = 0;
  const named = (names) => names.slice(0, 6).map((name) => `\`${name}()\``).join(', ') + (names.length > 6 ? `, … ${names.length - 6} more` : '');

  /**
   * Says where each named function, constant or type is defined and whether its text changed.
   * Returns the tokens it could place, and whether anything behind them moved.
   */
  function annotateDefinitions(tokens, lineFiles, n, notes, alreadyFlagged, anywhere) {
    const same = [];
    const placed = new Set();
    const homes = [];
    let changed = false;
    for (const token of new Set(tokens)) {
      const identifier = identifierOf(token);
      if (!identifier) continue;
      let def;
      if (identifier.owner) {
        const home = auditor.describeDefinition(identifier.owner, lineFiles, anywhere);
        const path = home?.basePath ?? home?.headPath;
        def = path ? auditor.describeDefinition(identifier.name, [{ kind: 'file', path, to: home.headPath && home.headPath !== path ? home.headPath : undefined }], false) : null;
      } else def = auditor.describeDefinition(identifier.name, lineFiles, anywhere);
      if (!def) continue;
      placed.add(token);
      const { before, after, basePath, headPath } = def;
      if (headPath) homes.push({ kind: 'file', path: headPath });
      if (def.same) {
        okChecks++;
        const moved = basePath !== headPath ? `, moved from ${basePath}` : '';
        const turned = (def.delegates ?? []).filter((callee) => !callee.same);
        if (turned.length === 0 && !moved) {
          same.push(`\`${token}\` (${at(headPath, after)})`);
          continue;
        }
        changed = true;
        changedDefinitions++;
        const calls = turned
          .map((callee) => {
            const size = callee.definition.length === callee.lengthBefore ? `${callee.definition.length} lines` : `${callee.definition.length} lines; ${callee.lengthBefore} at the baseline`;
            const went = callee.dropped.length ? `; no longer calls ${named(callee.dropped)}` : '';
            const came = callee.added.length ? `; now also calls ${named(callee.added)}` : '';
            return `\`${callee.name}()\` (${at(headPath, callee.definition)}, ${size}${went}${came})`;
          })
          .join(', ');
        notes.push(`\`${token}\` (${at(headPath, after)}${moved}) is identical to the baseline${turned.length > 0 ? `, but it is short and calls ${calls}, which CHANGED` : ''}`);
        continue;
      }
      changed = true;
      changedDefinitions++;
      if (before && after) {
        const size = after.length === before.length ? `${after.length} lines` : `${after.length} lines; ${before.length} at the baseline`;
        let detail = before.oneLine && after.oneLine ? `: was \`${before.oneLine}\`, now \`${after.oneLine}\`` : ` (${size})`;
        if (def.dropped?.length) detail += `; no longer calls ${named(def.dropped)}`;
        if (def.added?.length) detail += `; now also calls ${named(def.added)}`;
        notes.push(`\`${token}\` is defined at ${at(headPath, after)}${basePath !== headPath ? ` (at the baseline: ${basePath})` : ''} and CHANGED since the baseline${detail}`);
        for (const line of def.diff ?? []) notes.push(`      ${line}`);
      } else if (before) {
        const was = `${at(basePath, before)}${before.oneLine ? ` (\`${before.oneLine}\`)` : ''}`;
        const now = def.alias
          ? `at HEAD ${headPath} only imports or re-exports the name: it stands for \`${def.alias.name}\` at ${at(def.alias.path, def.alias.definition)}${def.alias.definition.oneLine ? ` (\`${def.alias.definition.oneLine}\`)` : ''}`
          : 'no source file declares it under that name at HEAD (deleted or renamed)';
        const message = `\`${token}\`: defined at ${was} at the baseline; ${now}`;
        if (alreadyFlagged.has(token)) notes.push(message);
        else flag(n, def.alias ? 'definition moved' : 'definition gone', message, notes);
      } else if (def.cited) {
        notes.push(`\`${token}\` is defined at ${at(headPath, after)}; it was not defined there at the baseline`);
      }
    }
    if (same.length > 0) notes.push(`definition identical to the baseline: ${same.join(', ')}`);
    return { placed, changed, homes };
  }

  function analyzeProseLine(text, n, inVoidSection) {
    const notes = [];
    const lineFiles = [];
    const literals = [];
    for (const match of text.matchAll(/`([^`\n]+)`/g)) {
      const token = match[1];
      // 「chibivoid の `createRouter()`」 names chibivoid's own function, whatever Void happens to have.
      if (/chibivoid[^\s`]*`?\s*の\s*$/.test(text.slice(Math.max(0, match.index - 32), match.index))) continue;
      // In a "Void の実装" section a short path is Void's. Elsewhere it is only taken as Void's when it
      // has a directory part and chibivoid has no file by that name (chibivoid mirrors Void's layout).
      const allowSuffix = inVoidSection || (token.includes('/') && !isChibivoidPath(token));
      const resolved = isPathLike(token) ? auditor.resolvePath(token, { allowSuffix, recent }) : null;
      if (!resolved) {
        literals.push(token);
        continue;
      }
      if (resolved.status === 'suffix-gone') {
        flag(n, 'path', `\`${token}\`: a file by this name existed at the baseline (${resolved.candidates.slice(0, 3).join(', ')}) but none does at HEAD`, notes);
        continue;
      }
      if (resolved.status === 'not-found') {
        flag(n, 'path', `\`${token}\`: not found at the baseline or at HEAD (typo, or renamed before the baseline?)`, notes);
        continue;
      }
      cite(resolved, n);
      remember(resolved.path);
      if (lineFiles.some((file) => file.path === resolved.path)) continue; // named twice in one sentence
      lineFiles.push(resolved);
      if (resolved.kind === 'file') {
        const seen = sectionFiles.findIndex((file) => file.path === resolved.path);
        if (seen >= 0) sectionFiles.splice(seen, 1);
        sectionFiles.unshift(resolved);
        sectionFiles.length = Math.min(sectionFiles.length, 8);
      }
      const shown = resolved.token.replace(/\/$/, '') === resolved.path ? `\`${resolved.token}\`` : `\`${resolved.token}\` = ${resolved.path}`;
      const others = resolved.ambiguous ? ` (short path matches several files; also: ${resolved.candidates.slice(1).join(', ')})` : '';
      notes.push(`${shown} → ${fileStatus(resolved).replaceAll('**', '')}${others}`);
      if (resolved.status === 'renamed' || resolved.status === 'deleted') {
        flags.push({ line: n, type: 'path', message: `\`${token}\`: ${resolved.path} was ${resolved.status === 'renamed' ? `renamed to ${resolved.to}` : 'deleted'}` });
      }
    }
    const flaggedBefore = flags.length;
    const plain = [];
    for (const token of literals) {
      const imported = VOID_IMPORT_RE.exec(token);
      if (imported) {
        checkSpecifierAt(imported[1], n, notes);
        continue;
      }
      if (checkSpecifierAt(token, n, notes)) continue;
      if (checkLiteralAt(token, lineFiles, n, notes) === 'ok') plain.push(token);
    }
    const alreadyFlagged = new Set(literals.filter((token) => flags.slice(flaggedBefore).some((f) => f.message.startsWith(`\`${token}\``))));
    // Outside "Void の実装" a bare name is as likely chibivoid's as Void's, so there it must be in a file the
    // line cites. Inside it, the file may have been named a sentence earlier (「同じファイルの…」).
    const onLine = lineFiles.map((file) => ({ ...file, onLine: true }));
    const nearby = inVoidSection ? [...onLine, ...sectionFiles.filter((file) => !lineFiles.some((f) => f.path === file.path))] : onLine;
    const definitions = annotateDefinitions(literals, nearby, n, notes, alreadyFlagged, inVoidSection);
    if (inVoidSection) {
      // A header name, a virtual module ID, a flag: not a declaration, but it lives somewhere specific.
      for (const token of new Set(plain)) {
        if (definitions.placed.has(token) || !/^[\w@:/.-]+$/.test(token) || token.length < 6 || isPathLike(token)) continue;
        const where = auditor.occurrencesOf(token, [...lineFiles, ...definitions.homes]);
        if (where) notes.push(`\`${token}\` occurs in: ${where.map((file) => `${file.path} (${fileStatus(file).replaceAll('**', '')})`).join(', ')}`);
      }
    }
    const definitionsChanged = definitions.changed;
    const quotes = [...text.matchAll(/「([^」\n]+)」/g)]
      .map((m) => m[1])
      .filter((q) => q.length >= 10 && !q.startsWith('[') && /\s/.test(q) && !/chibivoid/i.test(q) && [...q].filter((c) => c.charCodeAt(0) < 128).length / q.length >= 0.8);
    if (/^>\s+/.test(text)) quotes.push(text.replace(/^>\s+/, ''));
    for (const quote of quotes) {
      const result = auditor.checkQuote(quote);
      if (result.status === 'ok') okChecks++;
      else if (result.status === 'gone') flag(n, 'quote gone', `quote "${quote}": at the baseline in ${result.baseExamples.join(', ')}; this exact wording is nowhere at HEAD`, notes);
    }
    return { notes, files: lineFiles, definitionsChanged };
  }

  /** chibivoid mirrors Void's layout, so an embedded chibivoid file usually has a namesake in Void. */
  function counterpartOf(embed) {
    if (!embed) return null;
    const spec = embed.spec.split(/\s+/).pop().split('#')[0];
    const m = /^code\/[^/]+\/ch\d+\/(packages\/[^/]+\/src\/.+)$/.exec(spec);
    if (!m) return null;
    const path = m[1].replace(/^packages\/chibivoid\//, 'packages/void/');
    const stem = path.replace(/\.[cm]?[jt]sx?$/, '');
    for (const candidate of [path, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`, `${stem}/index.tsx`]) {
      if (context.base.files.has(candidate) || context.head.files.has(candidate)) return auditor.describeFile(candidate);
    }
    return null;
  }

  const rendered = [];
  for (const passage of passages) {
    const { block } = passage;
    const inVoidSection = passage.kind === 'void-section';
    const first = passage.lines[0].n;
    const last = passage.lines[passage.lines.length - 1].n;
    const out = { kind: passage.kind, start: first, end: last, heading: block.heading, lines: [], blockNotes: [] };
    const flagsBefore = flags.length;
    const cited = [];
    let definitionsChanged = false;
    if (block.kind === 'prose') {
      for (const { n, text } of passage.lines) {
        const analysis = analyzeProseLine(text, n, inVoidSection);
        out.lines.push({ n, text, notes: analysis.notes });
        cited.push(...analysis.files);
        definitionsChanged ||= analysis.definitionsChanged;
      }
    } else if (passage.kind === 'code-comment') {
      out.embed = block.embed;
      const counterpart = counterpartOf(block.embed);
      if (counterpart) {
        cite(counterpart, first);
        cited.push(counterpart);
        out.blockNotes.push(`this sample is chibivoid's version of ${counterpart.path} (a guess from the file name) → ${fileStatus(counterpart).replaceAll('**', '')}`);
      }
      for (const { n, text } of passage.lines) {
        const notes = [];
        const names = new Set([...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]));
        // Comments name identifiers without backticks ("Void の DEFAULT_SCAN_DIRS の一部").
        for (const m of text.matchAll(/(?<![\w$])[A-Za-z_$][\w$]{5,}(?![\w$])/g)) {
          if (/[a-z0-9][A-Z]|_/.test(m[0])) names.add(m[0]);
        }
        for (const token of names) checkLiteralAt(token, [], n, notes);
        definitionsChanged ||= annotateDefinitions([...names], counterpart ? [counterpart] : [], n, notes, new Set(), true).changed;
        out.lines.push({ n, text, notes });
      }
    } else {
      // A whole code block: an excerpt of Void's source, or an example of its API or CLI.
      out.info = block.info;
      out.embed = block.embed;
      for (const { n, text } of passage.lines) out.lines.push({ n, text, notes: [] });
      const text = block.lines.join('\n');
      if (!block.embed) {
        for (const m of text.matchAll(new RegExp(VOID_IMPORT_RE.source, 'g'))) checkSpecifierAt(m[1], block.start, out.blockNotes, `import from "${m[1]}"`);
        for (const m of text.matchAll(/import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+["'](?:void|@void\/)[^"']*["']/g)) {
          for (const raw of m[1].split(',')) {
            const imported = raw.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0];
            if (imported) checkLiteralAt(imported, [], block.start, out.blockNotes);
          }
        }
      }
      if (inVoidSection && !block.embed) {
        const excerpt = auditor.checkExcerpt(block.lines);
        if (excerpt.missing.length > 0) {
          const gone = excerpt.missing.slice(0, 4).map((miss) => `"${miss.line}" (was in ${miss.wasIn})`).join('; ');
          flag(block.start, 'excerpt changed', `excerpt: ${excerpt.atBase} of its lines were in Void at the baseline; ${excerpt.missing.length} of them are gone at HEAD: ${gone}`, out.blockNotes);
        } else if (excerpt.atBase > 0) {
          okChecks++;
          out.blockNotes.push(`excerpt: still in Void at HEAD, line for line (${excerpt.atBase} lines compared; lines with only brackets are not)`);
        }
      }
    }
    // No file such a passage cites moved. Whether that settles it depends on whether it says more than they contain.
    out.citesOnlyUnchanged = cited.length > 0 && cited.every((file) => file.status === 'unchanged') && !definitionsChanged && flags.length === flagsBefore;
    rendered.push(out);
  }

  // Links are checked on every line of the chapter, not only in the selected passages. A docs page the
  // book paraphrases is a source like any other, so it is listed with the cited files.
  const links = [];
  chapter.lines.forEach((text, index) => {
    for (const m of text.matchAll(/https:\/\/(?:void\.cloud|github\.com\/voidzero-dev\/void)[^\s)>"'」]*/g)) {
      const result = checkLink(m[0], context);
      if (!result) continue;
      links.push({ line: index + 1, ...result });
      if (result.status === 'ok' || result.status.startsWith('anchor')) cite(auditor.describeFile(result.source), index + 1);
      if (result.status === 'ok') continue;
      const detail =
        result.status === 'page-gone'
          ? `${result.source} existed at the baseline but is gone at HEAD (moved? see docs/.vitepress/redirects/)`
          : result.status === 'page-not-in-repo'
            ? `no ${result.source} at HEAD or at the baseline`
            : `no heading in ${result.source} produces #${result.anchor}${result.status === 'anchor-gone' ? ' any more (one did at the baseline)' : ''}; headings there now: ${result.available.join(', ')}`;
      flag(index + 1, 'link', `${m[0]}: ${detail}`);
    }
  });

  // What else changed in the directories this chapter draws on: new files and edits that no sentence cites.
  const citedPaths = new Set([...files.values()].map((file) => file.path));
  const directories = new Set();
  for (const file of files.values()) {
    if (!file.path.startsWith('packages/')) continue;
    if (file.kind === 'file') directories.add(dirname(file.path));
    else if (file.path.split('/').length > 3) directories.add(file.path);
  }
  const nearby = [...directories]
    .sort()
    .map((directory) => ({
      directory,
      entries: auditor
        .changesIn(directory)
        .filter((entry) => !citedPaths.has(entry.path))
        .sort((a, b) => Number(b.status !== 'modified') - Number(a.status !== 'modified') || b.churn - a.churn),
    }))
    .filter((group) => group.entries.length > 0);

  return {
    name,
    file: `${name}.md`,
    title: chapter.title,
    totalLines: chapter.lines.length - (chapter.lines[chapter.lines.length - 1] === '' ? 1 : 0),
    hasVoidSection: chapter.blocks.some((block) => block.section !== null && VOID_SECTION_RE.test(block.section)),
    passages: rendered,
    changedDefinitions,
    nearby,
    files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)),
    flags: flags.sort((a, b) => a.line - b.line),
    links,
    okChecks,
  };
}

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

function fileStatus(file) {
  if (file.kind === 'dir') {
    if (file.status === 'unchanged') return 'unchanged';
    if (file.status === 'deleted') return '**DELETED**';
    const parts = [`${file.changedFiles} files changed`];
    if (file.addedEntries.length) parts.push(`new: ${file.addedEntries.join(', ')}`);
    if (file.removedEntries.length) parts.push(`removed: ${file.removedEntries.join(', ')}`);
    return parts.join('; ');
  }
  switch (file.status) {
    case 'modified':
      return file.numstat ? `**modified** +${file.numstat.added} −${file.numstat.deleted}` : '**modified**';
    case 'renamed':
      return `**RENAMED** → ${file.to}`;
    case 'deleted':
      return '**DELETED**';
    case 'added-after-baseline':
      return 'added after the baseline';
    default:
      // Same content at both ends, but edited and restored in between.
      return file.commits?.length ? `unchanged (touched by ${file.commits.length} commit${file.commits.length > 1 ? 's' : ''}, net zero)` : file.status;
  }
}

function fileLines(file) {
  if (file.kind === 'dir') return '';
  if (file.linesBase === null && file.linesHead === null) return '';
  return file.linesBase === file.linesHead ? String(file.linesHead) : `${file.linesBase ?? '—'} → ${file.linesHead ?? '—'}`;
}

function renderChapter(result, context) {
  const { base, head, voidDir, bookDir } = context;
  const out = [];
  const range = `${base.short}..${head.short}`;
  out.push(`# Worklist: ${result.file} — ${result.title}`);
  out.push('');
  out.push(`- Chapter: ${join(bookDir, result.file)} (${result.totalLines} lines)`);
  out.push(`- Void baseline ${base.short} (${base.date}) → HEAD ${head.short} (${head.date}), ${context.commitCount} commits`);
  out.push(`- Void checkout at HEAD (\`<void>\` below): ${voidDir}`);
  out.push(`- Diff of one file: \`git -C <void> diff ${range} -- <path>\` · its baseline version: \`git -C <void> show ${base.short}:<path>\` · history of a line range: \`git -C <void> log -L<from>,<to>:<path> ${range}\``);
  out.push('');
  out.push('The checks below are mechanical leads. A flag still needs to be confirmed in the source, and a passage');
  out.push('without flags can still be wrong: names can survive while behaviour changes.');
  out.push('');

  out.push(`## Mechanical flags (${result.flags.length})`);
  out.push('');
  if (result.flags.length === 0) out.push('None.');
  for (const flag of result.flags) out.push(`- L${flag.line} [${flag.type}] ${flag.message}`);
  out.push('');

  const changed = result.files.filter((file) => file.status !== 'unchanged');
  out.push(`## Void files this chapter cites (${result.files.length}; ${changed.length} changed since the baseline)`);
  out.push('');
  if (result.files.length === 0) out.push('None.');
  else {
    out.push('| Path | Since baseline | Lines | Cited at |');
    out.push('| --- | --- | --- | --- |');
    for (const file of [...changed, ...result.files.filter((f) => f.status === 'unchanged')]) {
      const name = `${file.path}${file.kind === 'dir' ? '/' : ''}${file.ambiguous ? ' (?)' : ''}`;
      out.push(`| ${name} | ${fileStatus(file)} | ${fileLines(file)} | ${file.citedAt.map((n) => `L${n}`).join(', ')} |`);
    }
    if (result.files.some((file) => file.ambiguous)) {
      out.push('');
      out.push('(?) = the book gives a short path that matches several files; the most likely one is shown.');
    }
  }
  out.push('');
  if (result.nearby.length > 0) {
    out.push('### Other changes in the same directories');
    out.push('');
    out.push('Files no sentence of this chapter cites. A new file or a large edit here can still bear on what the chapter says.');
    out.push('');
    for (const group of result.nearby) {
      const shown = group.entries.slice(0, 12).map((entry) => {
        if (entry.status === 'added') return `NEW ${entry.name}`;
        if (entry.status === 'deleted') return `DELETED ${entry.name}`;
        if (entry.status === 'renamed') return `MOVED ${entry.name} → ${entry.to}`;
        return `${entry.name} (+${entry.stat?.added ?? '?'} −${entry.stat?.deleted ?? '?'})`;
      });
      out.push(`- ${group.directory}/: ${shown.join(', ')}${group.entries.length > 12 ? `, … ${group.entries.length - 12} more` : ''}`);
    }
    out.push('');
  }
  const withCommits = changed.filter((file) => file.kind === 'file' && file.commits?.length);
  if (withCommits.length > 0) {
    out.push('### Commits that touched the changed files');
    out.push('');
    for (const file of withCommits) {
      out.push(`- ${file.path}`);
      for (const commit of file.commits.slice(0, 12)) out.push(`  - ${commit}`);
      if (file.commits.length > 12) out.push(`  - … ${file.commits.length - 12} more (git log ${range} -- ${file.path})`);
    }
    out.push('');
  }

  const settled = result.passages.filter((passage) => passage.citesOnlyUnchanged).length;
  out.push(`## Passages that make claims about Void (${result.passages.length}; ${settled} cite only unchanged files)`);
  out.push('');
  out.push('`L<n>:` is the line number in the chapter. `↳` lines are this script\'s annotations, not book text.');
  out.push('"definition identical to the baseline" means the text of that function, constant or type, with its doc comment, did not');
  out.push('change. That settles what the book says about its own code, not what it says about the functions it calls or about where');
  out.push('and how it is called.');
  out.push(`Names, quotes and entry points that are still found at HEAD are not annotated (${result.okChecks} such checks passed).`);
  out.push('');
  const label = { 'void-section': 'Void の実装', body: 'body', continuation: 'continues a passage above', 'api-example': 'Void API / CLI example', 'introduced-code': 'code introduced by the passage above', 'code-comment': 'comment in sample code' };
  for (const passage of result.passages) {
    const where = passage.start === passage.end ? `L${passage.start}` : `L${passage.start}–${passage.end}`;
    const under = passage.heading && passage.kind !== 'void-section' ? ` · under 「${passage.heading}」` : '';
    out.push(`### ${where} · ${label[passage.kind]}${under}`);
    out.push('');
    if (passage.embed) {
      out.push(`(embedded from ${passage.embed.spec} — fix it there, in every chapter snapshot that has the line, then run \`node scripts/sync-code.mjs\`)`);
    }
    if (passage.info !== undefined) out.push(`(code block${passage.info ? `: ${passage.info}` : ''})`);
    for (const line of passage.lines) {
      out.push(`L${line.n}: ${line.text}`);
      for (const note of line.notes) out.push(note.startsWith(' ') ? `          ${note.trim()}` : `    ↳ ${note}`);
    }
    for (const note of passage.blockNotes) out.push(`    ↳ ${note}`);
    if (passage.citesOnlyUnchanged) out.push('    ↳ CITES ONLY UNCHANGED FILES: every file and definition this passage names is the same as at the baseline');
    out.push('');
  }

  if (result.links.length > 0) {
    out.push('## Links to Void docs and README');
    out.push('');
    for (const link of result.links) out.push(`- L${link.line} ${link.url} → ${link.status}${link.source ? ` (${link.source})` : ''}`);
    out.push('');
  }
  return `${out.join('\n')}\n`;
}

function renderSummary(results, context) {
  const { base, head, voidDir, outDir, bookDir, baseline, structure, stats } = context;
  const out = [];
  out.push('# how-void-works × Void: audit preparation');
  out.push('');
  out.push(`- Baseline (what the book says it describes): ${base.short} · ${base.date} · packages/void is at ${base.version ?? '?'} · "${base.subject}"`);
  out.push(`- HEAD (what is audited): ${head.short} · ${head.date} · packages/void is at ${head.version ?? '?'} · "${head.subject}"`);
  out.push(`- ${context.headNote}`);
  out.push(`- Full SHAs: ${base.sha} → ${head.sha}`);
  if (context.releases.tags.length > 0 || context.releases.nearest) {
    const { tags, nearest } = context.releases;
    const position = nearest ? (nearest.ahead === 0 ? `HEAD is the ${nearest.tag} tag` : `HEAD is ${nearest.ahead} commits past ${nearest.tag}`) : '';
    out.push(`- Release tags since the baseline: ${tags.length > 0 ? tags.join(', ') : 'none'}${position ? ` (${position})` : ''}. Audit a release with --head <tag>.`);
  }
  out.push(`- Commits in between: ${context.commitCount} (${context.changedFileCount} files changed) — one line each in ${join(outDir, 'commits.txt')}`);
  out.push(`- Baseline statement: ${join(bookDir, baseline.file)}:${baseline.line}`);
  out.push(`- Void checkout at HEAD: ${voidDir}`);
  out.push(`- Worklists: ${join(outDir, 'chapters')}/<chapter>.md · everything as JSON: ${join(outDir, 'audit.json')}`);
  out.push('');
  if (warnings.length > 0) {
    out.push('## Warnings');
    out.push('');
    for (const warning of warnings) out.push(`- ${warning}`);
    out.push('');
  }
  out.push('## Chapters');
  out.push('');
  out.push('| Chapter | Passages about Void | Cite only unchanged files | Void files cited (changed) | Named definitions changed | Mechanical flags | Worklist |');
  out.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const result of results) {
    const changed = result.files.filter((file) => file.status !== 'unchanged').length;
    const settled = result.passages.filter((passage) => passage.citesOnlyUnchanged).length;
    out.push(`| ${result.file} | ${result.passages.length} | ${settled} | ${result.files.length} (${changed}) | ${result.changedDefinitions} | ${result.flags.length} | chapters/${result.name}.md |`);
  }
  out.push('');
  const flagged = results.filter((result) => result.flags.length > 0);
  if (flagged.length > 0) {
    out.push('## All mechanical flags');
    out.push('');
    for (const result of flagged) for (const flag of result.flags) out.push(`- ${result.file}:${flag.line} [${flag.type}] ${flag.message}`);
    out.push('');
  }
  out.push('## What changed in Void at a glance');
  out.push('');
  for (const item of structure) {
    if (item.added.length === 0 && item.removed.length === 0) continue;
    out.push(`- ${item.label}:${item.added.length ? ` added ${item.added.join(', ')}` : ''}${item.added.length && item.removed.length ? ';' : ''}${item.removed.length ? ` removed ${item.removed.join(', ')}` : ''}`);
  }
  if (structure.every((item) => item.added.length === 0 && item.removed.length === 0)) out.push('- No packages, top-level source files, CLI files, import paths or docs pages were added or removed.');
  out.push(`- TypeScript under packages/*/src, tests excluded: ${stats.srcLinesBase.toLocaleString('en-US')} → ${stats.srcLinesHead.toLocaleString('en-US')} lines (all tracked .ts/.tsx under packages/: ${stats.allLinesBase.toLocaleString('en-US')} → ${stats.allLinesHead.toLocaleString('en-US')})`);
  out.push('');
  return `${out.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

const bookDir = findBookDir(opts.book);
const allChapters = listChapters(bookDir);
const chapters = selectChapters(allChapters, opts.chapters);

// The baseline is whatever commit the book links to as the one it describes.
const baselineMentions = [];
for (const name of allChapters) {
  readFileSync(join(bookDir, `${name}.md`), 'utf8')
    .split('\n')
    .forEach((text, index) => {
      for (const m of text.matchAll(/voidzero-dev\/void\/(?:tree|commit|blob)\/([0-9a-f]{7,40})\b/g)) {
        baselineMentions.push({ file: `${name}.md`, line: index + 1, sha: m[1], text });
      }
    });
}
const distinctBaselines = [...new Set(baselineMentions.map((mention) => mention.sha))];
if (!opts.baseline && distinctBaselines.length !== 1) {
  fail(
    distinctBaselines.length === 0
      ? 'the book no longer links to a Void commit (expected github.com/voidzero-dev/void/tree/<sha> in 01-introduction.md); pass --baseline <sha>'
      : `the book links to several Void commits (${baselineMentions.map((m) => `${m.file}:${m.line} ${m.sha.slice(0, 7)}`).join(', ')}); pass --baseline <sha>`,
  );
}
const baseline = baselineMentions[0] ?? { file: '01-introduction.md', line: 0, sha: opts.baseline, text: '' };
const baselineSha = opts.baseline ?? distinctBaselines[0];

let voidDir = resolve(opts['void-dir'] ?? join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'how-void-works', 'void'));
if (!opts['void-dir']) {
  try {
    mkdirSync(dirname(voidDir), { recursive: true });
  } catch {
    // A sandbox may forbid writing to the cache directory; a temporary clone works just as well.
    voidDir = join(tmpdir(), 'how-void-works', 'void');
    warn(`could not create the default cache directory; using ${voidDir} instead`);
  }
}
const outDir = resolve(opts.out ?? join(tmpdir(), 'how-void-works-audit'));
if (existsSync(outDir) && readdirSync(outDir).length > 0 && !existsSync(join(outDir, OUT_MARKER))) {
  fail(`--out ${outDir} is not empty and was not written by this script; choose a new directory`);
}
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, OUT_MARKER), 'Written by prepare-audit.mjs. Safe to delete.\n');
const checkoutDir = join(outDir, 'void');

const headRef = opts.head ?? 'origin/main';
const { fetched, baseInfo, headInfo } = withLock(voidDir, () => {
  const { fetched } = ensureClone(voidDir, { fetch: !opts['no-fetch'] });
  const headSha = tryGit(voidDir, ['rev-parse', '--verify', '--quiet', `${headRef}^{commit}`]);
  if (!headSha) fail(`cannot resolve ${headRef} in ${voidDir}${fetched ? '' : ' (and the clone could not be refreshed)'}`);
  if (!tryGit(voidDir, ['rev-parse', '--verify', '--quiet', `${baselineSha}^{commit}`])) {
    // The baseline may live on a branch that a single-branch clone does not have.
    if (!opts['no-fetch']) tryGit(voidDir, ['fetch', '--quiet', 'origin', baselineSha]);
    if (!tryGit(voidDir, ['rev-parse', '--verify', '--quiet', `${baselineSha}^{commit}`])) {
      fail(`baseline commit ${baselineSha} (${baseline.file}:${baseline.line}) is not in ${VOID_URL}; pass --baseline <sha>`);
    }
  }
  const headInfo = commitInfo(voidDir, headSha);
  prepareCheckout(voidDir, checkoutDir, headInfo.sha);
  return { fetched, baseInfo: commitInfo(voidDir, baselineSha), headInfo };
});
if (spawnSync('git', ['merge-base', '--is-ancestor', baseInfo.sha, headInfo.sha], { cwd: voidDir }).status !== 0) {
  warn(`the baseline ${baseInfo.short} is not an ancestor of ${headRef} (${headInfo.short}); "since the baseline" then means "differs from", not "changed after".`);
}
if (baseInfo.sha === headInfo.sha) warn('HEAD is the baseline commit: nothing changed in Void, so only claims that were already wrong can turn up.');
if (!fetched && !opts.head) warn(`origin/main was not refreshed; HEAD ${headInfo.short} is from ${headInfo.date} and may not be the latest commit.`);

const baseTree = listTree(voidDir, baseInfo.sha);
const headTree = listTree(voidDir, headInfo.sha);
const corpus = buildCorpus(voidDir, baseTree, headTree);
const citedPackages = new Set();
for (const name of allChapters) {
  for (const m of readFileSync(join(bookDir, `${name}.md`), 'utf8').matchAll(/`packages\/([a-z0-9-]+)(?=[/`])/g)) {
    if (!/chibivoid/.test(m[1])) citedPackages.add(m[1]);
  }
}
const auditor = createAuditor({ dir: voidDir, base: baseTree, head: headTree, corpus, citedPackages });

rmSync(join(outDir, 'chapters'), { recursive: true, force: true });
mkdirSync(join(outDir, 'chapters'), { recursive: true });

const commitLog = git(voidDir, ['log', '--format=%h %ad %s', '--date=short', `${baseInfo.sha}..${headInfo.sha}`]).trim();
writeFileSync(join(outDir, 'commits.txt'), commitLog ? `${commitLog}\n` : '');

const countLines = (tree, test) => {
  let total = 0;
  for (const path of tree.files.keys()) {
    if (!/^packages\//.test(path) || !/\.tsx?$/.test(path) || !test(path)) continue;
    total += auditor.lineCount(tree, path) ?? 0;
  }
  return total;
};
const isSource = (path) => /^packages\/[^/]+\/src\//.test(path) && !TEST_PATH_RE.test(path);
const structureOf = (label, path) => {
  const info = auditor.describeDir(path);
  return { label, added: info.addedEntries, removed: info.removedEntries };
};
const docsPages = (tree) => new Set([...tree.files.keys()].filter((path) => /^docs\/(?:guide|reference)\/.*\.md$/.test(path)));
const pagesBefore = docsPages(baseTree);
const pagesAfter = docsPages(headTree);

// chibivoid mirrors Void's file layout, so a short path in the body text ("pages/manifest.ts") is
// usually chibivoid's own file. Collect its paths to tell the two apart.
const chibivoidPaths = new Set();
const codeDir = join(dirname(dirname(bookDir)), 'code', 'how-void-works');
const walkCode = (dir, relative) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      // Installed dependencies and build output are not part of the book.
      if (!/^(?:node_modules|dist|\.cloudflare|\.wrangler|\.chibivoid|\.git)$/.test(entry.name)) walkCode(join(dir, entry.name), `${relative}${entry.name}/`);
    } else if (entry.isFile()) chibivoidPaths.add(`${relative}${entry.name}`.replace(/^ch\d+\//, ''));
  }
};
if (existsSync(codeDir)) walkCode(codeDir, '');
const chibivoidList = [...chibivoidPaths];
const isChibivoidPath = (token) => chibivoidPaths.has(token) || chibivoidList.some((path) => path.endsWith(`/${token}`));

// Where the audited commit stands relative to the latest main, which a report has to be able to say.
const mainSha = tryGit(voidDir, ['rev-parse', '--verify', '--quiet', 'origin/main^{commit}']);
const freshness = fetched ? 'origin/main was fetched just now' : 'origin/main was NOT refreshed in this run';
let headNote = `HEAD is origin/main (${freshness})`;
if (mainSha && mainSha !== headInfo.sha) {
  const ahead = Number(tryGit(voidDir, ['rev-list', '--count', `${headInfo.sha}..${mainSha}`]) ?? 0);
  const behind = Number(tryGit(voidDir, ['rev-list', '--count', `${mainSha}..${headInfo.sha}`]) ?? 0);
  const main = commitInfo(voidDir, mainSha);
  headNote = `HEAD is ${headRef}, not the latest main: origin/main is ${main.short} (${main.date}), ${ahead} commits ahead${behind ? ` and ${behind} behind` : ''} (${freshness})`;
}

const context = {
  isChibivoidPath,
  headNote,
  releases: releaseTags(voidDir, baseInfo.sha, headInfo.sha),
  dir: voidDir,
  voidDir: checkoutDir,
  outDir,
  bookDir,
  baseline,
  base: { ...baseTree, ...baseInfo },
  head: { ...headTree, ...headInfo },
  auditor,
  commitCount: commitLog ? commitLog.split('\n').length : 0,
  changedFileCount: auditor.changed.size,
  structure: [
    structureOf('packages/', 'packages'),
    structureOf('packages/void/src/ (top level)', 'packages/void/src'),
    structureOf('packages/void/src/cli/', 'packages/void/src/cli'),
    structureOf('packages/void/src/pages/', 'packages/void/src/pages'),
    structureOf('packages/void/src/runtime/', 'packages/void/src/runtime'),
    ...['packages/void', 'packages/react'].map((pkgDir) => auditor.exportsChange(pkgDir)).filter(Boolean),
    { label: 'docs pages', added: [...pagesAfter].filter((p) => !pagesBefore.has(p)).sort(), removed: [...pagesBefore].filter((p) => !pagesAfter.has(p)).sort() },
  ],
  stats: {
    srcLinesBase: countLines(baseTree, isSource),
    srcLinesHead: countLines(headTree, isSource),
    allLinesBase: countLines(baseTree, () => true),
    allLinesHead: countLines(headTree, () => true),
  },
};

const results = chapters.map((name) => auditChapter(name, bookDir, context));
if (!results.some((result) => result.hasVoidSection) && chapters.length > 3) {
  warn('no chapter has a "Void の実装" section. If that heading was renamed, update VOID_SECTION_RE in this script.');
}
for (const result of results) writeFileSync(join(outDir, 'chapters', `${result.name}.md`), renderChapter(result, context));
const summary = renderSummary(results, context);
writeFileSync(join(outDir, 'summary.md'), summary);
writeFileSync(
  join(outDir, 'audit.json'),
  `${JSON.stringify({ baseline: { ...baseInfo, statedAt: `${baseline.file}:${baseline.line}` }, head: headInfo, voidDir: checkoutDir, bookDir, commitCount: context.commitCount, warnings, structure: context.structure, stats: context.stats, chapters: results }, null, 2)}\n`,
);
process.stdout.write(summary);
