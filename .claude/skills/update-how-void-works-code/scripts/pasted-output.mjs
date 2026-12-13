#!/usr/bin/env node
// The chapters paste tool output by hand: build logs, the dev server's banner, a dry-run deploy, excerpts of
// generated files. Unlike embedded code, nothing regenerates it, so it goes stale with every release of Vite
// or Wrangler. This script runs the same commands in the snapshots again, compares what they print with what
// the chapters show, and (with --write) puts the fresh output into the chapters.
//
// Usage, from anywhere inside the repository:
//   node pasted-output.mjs [--write] [--install] [chNN ...]
//
//   --write     rewrite the logs whose output changed, and every mention of a hashed file name that changed
//   --install   run `npm install` in the snapshots first, the way scripts/check-code.mjs does; without it the
//               snapshots have to be installed already
//   chNN ...    only the blocks that are captured from these snapshots
//
// Which block is captured how is in RECIPES below: that table follows the book, so a chapter that gains,
// loses or rewords a pasted log needs its entry changed. Blocks without a recipe are listed at the end.
//
// Requires Node 20.11+, git and npm. No dependencies.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { BOOK_DIR, CODE_DIR, embeddedLines, fail, fencedBlocks, findRoot, listChapters, listSnapshots, readChapter } from './lib.mjs';

/** The ports the chapters show, whatever port the servers get here. */
const BOOK_DEV_PORT = 5173;

// ---------------------------------------------------------------------------------------------
// What is captured from where
// ---------------------------------------------------------------------------------------------

const firstLine = (text) => (body) => body[0] === text;
const firstLineStarts = (text) => (body) => (body[0] ?? '').startsWith(text);
const contains = (text) => (body) => body.join('\n').includes(text);

/**
 * chapter   the chapter's number
 * block     picks the hand-written code block (by its lines); `nth` picks among several matches (0-based)
 * snapshot  where the output comes from: the chapter's own snapshot, or the previous one when the chapter
 *           shows the state it starts from
 * capture   build: `npm run build` | banner: what `npm run dev` prints | get: a path fetched from the dev server
 *           | run: an npm command | file: a generated file, read after the build
 * as        log: lines of tool output, of which the book may keep only some
 *           | lines: a response quoted from its first line, "..." standing for what is left out
 *           | json: an excerpt of a JSON file (what the book shows has to be in the file)
 */
const RECIPES = [
  { chapter: '02', what: 'dev server banner', block: firstLine('$ npm run dev'), snapshot: 'ch02', capture: { banner: true }, as: 'log' },
  { chapter: '02', what: 'index.html from the dev server', block: firstLine('$ curl http://localhost:5173/'), snapshot: 'ch02', capture: { get: '/' }, as: 'lines' },
  {
    chapter: '02',
    what: 'src/main.ts as the dev server transforms it',
    block: firstLine('$ curl http://localhost:5173/src/main.ts'),
    // The first one shows the file before the chapter adds the virtual module.
    nth: 1,
    snapshot: 'ch02',
    capture: { get: '/src/main.ts' },
    as: 'lines',
  },
  { chapter: '02', what: 'build log', block: firstLine('$ npm run build'), snapshot: 'ch02', capture: { build: true }, as: 'log' },
  { chapter: '03', what: 'build log', block: firstLine('$ npm run build'), snapshot: 'ch03', capture: { build: true }, as: 'log' },
  { chapter: '03', what: 'wrangler.json excerpt', block: contains('"no_bundle"'), snapshot: 'ch03', capture: { file: 'dist/worker/wrangler.json' }, as: 'json' },
  { chapter: '03', what: '.wrangler/deploy/config.json', block: contains('"configPath"'), snapshot: 'ch03', capture: { file: '.wrangler/deploy/config.json' }, as: 'json' },
  { chapter: '04', what: 'build log', block: firstLine('$ npm run build'), snapshot: 'ch04', capture: { build: true }, as: 'log' },
  // Chapter 12 opens by building chapter 11's code.
  { chapter: '12', what: 'build log before the chapter (no client build yet)', block: firstLineStarts('vite v'), snapshot: 'ch11', capture: { build: true }, as: 'log' },
  { chapter: '12', what: 'build log', block: firstLine('$ npm run build'), snapshot: 'ch12', capture: { build: true }, as: 'log' },
  {
    chapter: '12',
    what: 'manifest.json excerpt',
    block: contains('"virtual:chibivoid-pages-client": {'),
    snapshot: 'ch12',
    capture: { file: 'playground/dist/client/.vite/manifest.json' },
    as: 'json',
  },
  {
    chapter: '12',
    what: 'assets binding in wrangler.json',
    block: firstLineStarts('"assets": {'),
    snapshot: 'ch12',
    capture: { file: 'playground/dist/chibivoid_worker/wrangler.json' },
    as: 'json',
  },
  {
    chapter: '12',
    what: 'deploy --dry-run',
    block: firstLine('> chibivoid deploy --dry-run'),
    snapshot: 'ch12',
    capture: { run: ['run', 'deploy', '--workspace', 'playground', '--', '--dry-run'] },
    as: 'log',
  },
];

const HELP = `Re-capture the tool output pasted in the chapters and compare it with the book.

  node pasted-output.mjs [--write] [--install] [chNN ...]
`;

const { values: opts, positionals: only } = parseArgs({
  options: { write: { type: 'boolean' }, install: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  allowPositionals: true,
});
if (opts.help) {
  console.log(HELP);
  process.exit(0);
}

const root = findRoot();
const snapshots = listSnapshots(root);
for (const name of only) {
  if (!snapshots.includes(name)) fail(`unknown snapshot ${name} (${snapshots.join(', ')})`);
}
const chapters = new Map(listChapters(root).map((file) => [file, readChapter(root, file)]));
const chapterByNumber = (number) => [...chapters.keys()].find((file) => file.startsWith(`${number}-`));

// ---------------------------------------------------------------------------------------------
// Running things in a snapshot
// ---------------------------------------------------------------------------------------------

const children = new Set();
const killGroup = (child, signal) => {
  try {
    // Started detached, so the pid is also the id of its process group (npm → vite → workerd).
    process.kill(-child.pid, signal);
  } catch {
    // Already gone.
  }
};
process.on('exit', () => {
  for (const child of children) killGroup(child, 'SIGKILL');
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));

const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', WRANGLER_SEND_METRICS: 'false' };

function npm(dir, args) {
  return new Promise((resolve, reject) => {
    const child = spawn('npm', args, { cwd: dir, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(output) : reject(new Error(`npm ${args.join(' ')} failed in ${dir} (exit ${code})\n${output}`))));
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Start `npm run dev` on a free port; returns what it printed on the way up and a way to fetch from it. */
async function withDevServer(dir, workspace, use) {
  const port = await freePort();
  const args = ['run', 'dev', ...(workspace ? ['--workspace', 'playground'] : []), '--', '--port', String(port), '--strictPort'];
  const child = spawn('npm', args, { cwd: dir, env: ENV, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const url = `http://localhost:${port}`;
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        const response = await fetch(url, { redirect: 'manual' });
        await response.body?.cancel();
        if (/Local:/.test(output)) break;
      } catch {
        // Not up yet.
      }
      if (child.exitCode !== null || Date.now() > deadline) throw new Error(`the dev server did not start in ${dir}\n${output}`);
      await sleep(200);
    }
    const banner = output;
    return await use({ banner, port, get: async (path) => (await fetch(url + path, { redirect: 'manual' })).text() });
  } finally {
    killGroup(child, 'SIGTERM');
    for (let i = 0; i < 50 && child.exitCode === null; i++) await sleep(100);
    killGroup(child, 'SIGKILL');
    children.delete(child);
  }
}

const stripAnsi = (text) => text.replace(/\x1B\][^\x07]*\x07/g, '').replace(/\x1B\[[0-9;?]*[ -/]*[@-~]/g, '');

/** Fresh output the way the book writes it: no colours, the snapshot's directory as "...", the book's port. */
function tidy(text, dir, port) {
  let result = stripAnsi(text).replaceAll(dir, '...');
  if (port) result = result.replaceAll(`localhost:${port}`, `localhost:${BOOK_DEV_PORT}`);
  return result.split('\n').map((line) => line.trimEnd());
}

// ---------------------------------------------------------------------------------------------
// Comparing
// ---------------------------------------------------------------------------------------------

/** A hash that a bundler puts into a file name: "pages-client-CPbe9WZg.js". */
const HASH_RE = /-([A-Za-z0-9_-]{8})(?=\.[a-z0-9]+\b)/g;
/** What makes two log lines "the same line" whatever the numbers in them. */
const lineKey = (line) => line.trim().replace(HASH_RE, '-<hash>').replace(/\d+(?:\.\d+)*/g, '#').replace(/\s+/g, ' ');
/** What makes two log lines say the same thing: elapsed times differ from run to run and mean nothing. */
const lineValue = (line) => line.trim().replace(/\d+(?:\.\d+)?\s?ms\b/g, '<time>').replace(/\bin \d+(?:\.\d+)?\s?s\b/g, 'in <time>').replace(/\s+/g, ' ');

/**
 * Pair each line of a pasted log with the line of the fresh output that it corresponds to. The book keeps
 * only some lines of a log (it says so in the text around the block), so fresh lines in between are skipped.
 */
function compareLog(body, fresh) {
  const proposal = [];
  const changed = [];
  const unmatched = [];
  const hashes = [];
  let cursor = 0;
  body.forEach((line, index) => {
    // The command the reader types, blank lines and "..." are the book's own.
    if ((index === 0 && line.startsWith('$ ')) || line.trim() === '' || line.trim() === '...') {
      proposal.push(line);
      return;
    }
    const found = fresh.findIndex((candidate, at) => at >= cursor && lineKey(candidate) === lineKey(line));
    if (found === -1) {
      unmatched.push(line);
      proposal.push(line);
      return;
    }
    cursor = found + 1;
    proposal.push(fresh[found]);
    if (lineValue(fresh[found]) !== lineValue(line)) changed.push({ book: line, fresh: fresh[found] });
    const before = [...line.matchAll(HASH_RE)].map((match) => match[1]);
    const after = [...fresh[found].matchAll(HASH_RE)].map((match) => match[1]);
    if (before.length === after.length) before.forEach((hash, i) => hash !== after[i] && hashes.push([hash, after[i]]));
  });
  const status = unmatched.length > 0 ? 'by hand' : changed.length > 0 ? 'changed' : 'unchanged';
  return { status, proposal, changed, unmatched, hashes };
}

/** A response quoted from its start: every line has to be there in order; "..." stands for anything. */
function compareLines(body, fresh) {
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let cursor = 0;
  let gap = false;
  for (const line of body.slice(1)) {
    if (line.trim() === '...') {
      gap = true;
      continue;
    }
    const pattern = new RegExp(`^${escape(line.trimEnd()).replaceAll('\\.\\.\\.', '.*')}$`);
    let found = -1;
    for (let at = cursor; at < fresh.length; at++) {
      if (pattern.test(fresh[at])) {
        found = at;
        break;
      }
      if (!gap) break;
    }
    if (found === -1) return { status: 'by hand', detail: [`no longer in the output where the book has it: ${line.trim()}`] };
    cursor = found + 1;
    gap = false;
  }
  if (!gap && fresh.slice(cursor).some((line) => line.trim() !== '')) {
    return { status: 'by hand', detail: ['the output goes on after the last line the book shows'] };
  }
  return { status: 'unchanged' };
}

/** An excerpt of a JSON file: everything the book shows has to be in the file, with the same value. */
function compareJson(body, fresh, hashMap) {
  let text = body.join('\n');
  for (const [from, to] of hashMap) text = text.replaceAll(from, to);
  let shown;
  try {
    shown = JSON.parse(text);
  } catch {
    try {
      // A lone `"key": value` line.
      shown = JSON.parse(`{${text}}`);
    } catch {
      return { status: 'by hand', detail: ['the block is not JSON this script can read; compare it yourself'] };
    }
  }
  const differences = [];
  const walk = (book, actual, path) => {
    if (Array.isArray(book)) {
      if (!Array.isArray(actual) || actual.length !== book.length) return differences.push(`${path}: the file has ${JSON.stringify(actual)}`);
      return book.forEach((item, i) => walk(item, actual[i], `${path}[${i}]`));
    }
    if (book && typeof book === 'object') {
      if (!actual || typeof actual !== 'object') return differences.push(`${path}: the file has ${JSON.stringify(actual)}`);
      return Object.keys(book).forEach((key) => walk(book[key], actual[key], path ? `${path}.${key}` : key));
    }
    if (book !== actual) differences.push(`${path}: the book has ${JSON.stringify(book)}, the file has ${JSON.stringify(actual)}`);
    return undefined;
  };
  walk(shown, JSON.parse(fresh), '');
  if (differences.length > 0) return { status: 'by hand', detail: differences };
  return { status: text === body.join('\n') ? 'unchanged' : 'changed', detail: text === body.join('\n') ? [] : ['only hashed file names changed'] };
}

// ---------------------------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------------------------

// Tie each recipe to its block before running anything: a recipe without a block is a table out of date.
const located = [];
const lost = [];
for (const recipe of RECIPES) {
  if (only.length > 0 && !only.includes(recipe.snapshot)) continue;
  const chapter = chapterByNumber(recipe.chapter);
  const candidates = chapter ? fencedBlocks(chapters.get(chapter)).filter((block) => !block.embedded && recipe.block(block.body)) : [];
  const block = candidates[recipe.nth ?? 0];
  if (block) located.push({ ...recipe, chapter, blockAt: block });
  else lost.push(`${recipe.what} (chapter ${recipe.chapter}, from ${recipe.snapshot})`);
}

const bySnapshot = new Map();
for (const recipe of located) bySnapshot.set(recipe.snapshot, [...(bySnapshot.get(recipe.snapshot) ?? []), recipe]);

const failures = [];
for (const [snapshot, recipes] of bySnapshot) {
  const dir = join(root, CODE_DIR, snapshot);
  const workspace = existsSync(join(dir, 'playground'));
  process.stderr.write(`${snapshot}: `);
  try {
    if (opts.install) {
      process.stderr.write('npm install… ');
      await npm(dir, ['install', '--no-package-lock', '--no-audit', '--no-fund']);
    } else if (!existsSync(join(dir, 'node_modules'))) {
      throw new Error(`${CODE_DIR}/${snapshot} is not installed: run scripts/check-code.mjs first, or pass --install`);
    }
    // Every snapshot is built: logs and generated files both come from it.
    process.stderr.write('build… ');
    const build = tidy(await npm(dir, ['run', 'build']), dir);
    for (const recipe of recipes) {
      if (recipe.capture.build) recipe.fresh = build;
      if (recipe.capture.file) recipe.fresh = readFileSync(join(dir, recipe.capture.file), 'utf8');
    }
    if (recipes.some((recipe) => recipe.capture.banner || recipe.capture.get)) {
      process.stderr.write('dev server… ');
      await withDevServer(dir, workspace, async (server) => {
        for (const recipe of recipes) {
          if (recipe.capture.banner) recipe.fresh = tidy(server.banner, dir, server.port);
          if (recipe.capture.get) recipe.fresh = tidy(await server.get(recipe.capture.get), dir, server.port);
        }
      });
    }
    for (const recipe of recipes) {
      if (recipe.capture.run) {
        process.stderr.write(`npm ${recipe.capture.run.slice(0, 2).join(' ')}… `);
        recipe.fresh = tidy(await npm(dir, recipe.capture.run), dir);
      }
    }
    process.stderr.write('done\n');
  } catch (error) {
    process.stderr.write('failed\n');
    failures.push(error.message);
  }
}

// ---------------------------------------------------------------------------------------------
// Compare, report, write
// ---------------------------------------------------------------------------------------------

const captured = located.filter((recipe) => recipe.fresh !== undefined);
// Logs first: they say which hashed file names changed, which the excerpts are then read with.
const hashMap = new Map();
for (const recipe of captured.filter((item) => item.as === 'log')) {
  recipe.result = compareLog(recipe.blockAt.body, recipe.fresh);
  for (const [from, to] of recipe.result.hashes) hashMap.set(from, to);
}
for (const recipe of captured.filter((item) => item.as !== 'log')) {
  recipe.result = recipe.as === 'lines' ? compareLines(recipe.blockAt.body, recipe.fresh) : compareJson(recipe.blockAt.body, recipe.fresh, hashMap);
}

const where = (recipe) => `${BOOK_DIR}/${recipe.chapter}:${recipe.blockAt.start}-${recipe.blockAt.end}`;
console.log(`Pasted tool output: ${captured.length} blocks re-captured from ${[...bySnapshot.keys()].join(', ')}\n`);
for (const recipe of captured) {
  const { result } = recipe;
  console.log(`${result.status.toUpperCase().padEnd(9)} ${where(recipe)}  ${recipe.what} (${recipe.snapshot})`);
  for (const pair of result.changed ?? []) console.log(`    - ${pair.book}\n    + ${pair.fresh}`);
  for (const line of result.unmatched ?? []) console.log(`    no such line in the fresh output any more: ${line}`);
  for (const line of result.detail ?? []) console.log(`    ${line}`);
  if (result.status === 'by hand' && recipe.as === 'json') {
    console.log(`    the file: ${CODE_DIR}/${recipe.snapshot}/${recipe.capture.file}`);
  } else if (result.status === 'by hand') {
    const shown = recipe.fresh.filter((line) => line.trim() !== '').slice(0, 60);
    console.log(`    fresh output (blank lines dropped${shown.length === 60 ? ', first 60 lines' : ''}):`);
    for (const line of shown) console.log(`      | ${line}`);
  }
}

// Hashed file names turn up outside the logs too: in prose, in excerpts, in commands.
const mentions = [];
for (const [chapter, text] of chapters) {
  const embedded = embeddedLines(text);
  text.split('\n').forEach((line, index) => {
    for (const [from, to] of hashMap) {
      if (!embedded[index] && line.includes(from)) mentions.push({ chapter, line: index + 1, from, to });
    }
  });
}
if (hashMap.size > 0) {
  console.log(`\nHashed file names that changed: ${[...hashMap].map(([from, to]) => `${from} → ${to}`).join(', ')}`);
  console.log(`  in ${mentions.length} places: ${[...new Set(mentions.map((mention) => `${mention.chapter}:${mention.line}`))].join(', ')}`);
}

if (opts.write) {
  const rewritten = new Set();
  for (const [chapter, text] of chapters) {
    const lines = text.split('\n');
    for (const recipe of captured) {
      if (recipe.chapter !== chapter || recipe.as !== 'log' || recipe.result.status !== 'changed') continue;
      // One fresh line for each line of the block, so no line of the chapter moves.
      lines.splice(recipe.blockAt.start, recipe.blockAt.body.length, ...recipe.result.proposal);
    }
    const embedded = embeddedLines(lines.join('\n'));
    const updated = lines.map((line, index) => (embedded[index] ? line : [...hashMap].reduce((result, [from, to]) => result.replaceAll(from, to), line))).join('\n');
    if (updated !== text) {
      writeFileSync(join(root, BOOK_DIR, chapter), updated);
      rewritten.add(chapter);
    }
  }
  console.log(rewritten.size > 0 ? `\n--write: rewrote ${[...rewritten].join(', ')}. Read the diff: git diff ${BOOK_DIR}` : '\n--write: nothing to rewrite.');
}

// What this script does not look at, so that nobody takes its silence for a check.
const covered = new Set(located.map((recipe) => `${recipe.chapter}:${recipe.blockAt.start}`));
const others = [];
for (const [chapter, text] of chapters) {
  for (const block of fencedBlocks(text)) {
    if (block.embedded || covered.has(`${chapter}:${block.start}`)) continue;
    const body = block.body.join('\n');
    const transcript = /^\$ /m.test(body) || (/^(sh|bash)$/.test(block.info) && /^# /m.test(body));
    const log = block.info === '' && !/[├└]──|←/.test(body);
    if (transcript || log || /^json\b/.test(block.info)) others.push(`  ${chapter}:${block.start}-${block.end}  ${(block.body.find((line) => line.trim() !== '') ?? '').trim().slice(0, 90)}`);
  }
}
if (only.length === 0) {
  console.log(`\nOther output and file excerpts written by hand (${others.length} blocks; not captured here):`);
  console.log(others.join('\n'));
}

const count = (status) => captured.filter((recipe) => recipe.result.status === status).length;
console.log(`\n${count('unchanged')} unchanged, ${count('changed')} changed${opts.write ? ' (rewritten)' : ''}, ${count('by hand')} to settle by hand`);
if (count('changed') > 0 && !opts.write) console.log('Run again with --write to put the changed output into the chapters.');
for (const item of lost) console.log(`error: no block for "${item}": the chapter changed; update RECIPES in this script`);
for (const message of failures) console.log(`error: ${message}`);
if (lost.length > 0 || failures.length > 0) process.exitCode = 1;
