#!/usr/bin/env node
// Dependencies of the book's sample code: what the package.json files of all snapshots ask for, what
// npm has, and (with --write) the same new range in every snapshot at once.
//
// Usage, from anywhere inside the repository:
//   node deps.mjs                    report; changes nothing
//   node deps.mjs --write            raise every range to the newest release it already admits
//   node deps.mjs --write hono vite  move the named packages to npm's latest release, whatever the jump
//
// --write also brings the version table in 01-introduction.md in line with the ranges, and lists the
// lines of the chapters that still show a version it replaced.
//
// Requires Node 20.11+, git and npm (with access to the registry). No dependencies.
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { BOOK_DIR, CODE_DIR, embeddedLines, fail, findRoot, listChapters, listSnapshots, readChapter, snapshotFiles } from './lib.mjs';

const SECTIONS = ['dependencies', 'devDependencies'];
const PEER = 'peerDependencies';
/** The chapter with the table of versions the code was verified with, and the sentence that introduces it. */
const TABLE_CHAPTER = '01-introduction.md';
const TABLE_INTRO_RE = /次のバージョンで動作を確認しています/;

const HELP = `Dependencies of code/how-void-works: report them, or rewrite them in every snapshot at once.

  node deps.mjs                    report; changes nothing
  node deps.mjs --write            raise every range to the newest release it already admits
  node deps.mjs --write <name...>  move the named packages to npm's latest release, whatever the jump
`;

const { values: opts, positionals: named } = parseArgs({
  options: { write: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  allowPositionals: true,
});
if (opts.help) {
  console.log(HELP);
  process.exit(0);
}
if (named.length > 0 && !opts.write) fail('package names are only meaningful with --write');

// ---------------------------------------------------------------------------------------------
// Versions and ranges (stable releases only; that is all the snapshots use)
// ---------------------------------------------------------------------------------------------

function parseVersion(text) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  return match ? match.slice(1).map(Number) : null;
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

const format = (version) => version.join('.');

/** "^1.2.3", "~1.2.3" or "1.2.3"; anything else is left to a human. */
function parseRange(text) {
  const match = /^(\^|~)?(\d+\.\d+\.\d+)$/.exec(text);
  return match ? { operator: match[1] ?? '', lower: parseVersion(match[2]) } : null;
}

function admits(range, version) {
  if (compare(version, range.lower) < 0) return false;
  const [major, minor] = range.lower;
  if (range.operator === '^') {
    if (major > 0) return version[0] === major;
    if (minor > 0) return version[0] === 0 && version[1] === minor;
    return compare(version, range.lower) === 0;
  }
  if (range.operator === '~') return version[0] === major && version[1] === minor;
  return compare(version, range.lower) === 0;
}

// ---------------------------------------------------------------------------------------------
// What the snapshots ask for
// ---------------------------------------------------------------------------------------------

const root = findRoot();
const files = listSnapshots(root).flatMap((snapshot) =>
  snapshotFiles(root, snapshot)
    .filter((file) => /(^|\/)package\.json$/.test(file))
    .map((file) => `${CODE_DIR}/${snapshot}/${file}`),
);

/** name → { ranges: Map<range text, files>, peers: Map<range text, files> } */
const packages = new Map();
for (const file of files) {
  const json = JSON.parse(readFileSync(join(root, file), 'utf8'));
  for (const section of [...SECTIONS, PEER]) {
    for (const [name, range] of Object.entries(json[section] ?? {})) {
      // "*", "workspace:…" and the like point at the packages of the snapshot itself.
      if (!/^[\^~]?\d/.test(range)) continue;
      const entry = packages.get(name) ?? { ranges: new Map(), peers: new Map() };
      packages.set(name, entry);
      const bucket = section === PEER ? entry.peers : entry.ranges;
      bucket.set(range, [...(bucket.get(range) ?? []), file]);
    }
  }
}
for (const name of named) {
  if (!packages.has(name)) fail(`${name} is not a dependency of any snapshot; known: ${[...packages.keys()].sort().join(', ')}`);
}

// ---------------------------------------------------------------------------------------------
// What npm has
// ---------------------------------------------------------------------------------------------

const run = promisify(execFile);

async function npmInfo(name) {
  try {
    const { stdout } = await run('npm', ['view', name, 'versions', 'dist-tags', '--json'], { maxBuffer: 1 << 26, timeout: 120_000 });
    const info = JSON.parse(stdout);
    const latest = parseVersion(info['dist-tags']?.latest ?? '');
    if (!latest) throw new Error(`npm's latest release of ${name} is not a stable version: ${info['dist-tags']?.latest}`);
    return { latest, versions: [info.versions].flat().map(parseVersion).filter(Boolean) };
  } catch (error) {
    return fail(`could not ask npm about ${name}: ${(error.stderr || error.message).trim()}`);
  }
}

const names = [...packages.keys()].sort();
const infos = new Map(await Promise.all(names.map(async (name) => [name, await npmInfo(name)])));

/** One line of the report, and what --write would do. */
function assess(name) {
  const { ranges, peers } = packages.get(name);
  const { latest, versions } = infos.get(name);
  const texts = [...ranges.keys()];
  const parsed = texts.map(parseRange);
  const result = { name, texts, files: [...ranges.values()].flat().length, latest, peers, notes: [] };
  if (texts.length === 0) {
    result.notes.push('only a peer dependency');
    return result;
  }
  if (parsed.includes(null)) {
    result.notes.push(`a range this script does not rewrite (${texts.join(', ')}): handle it by hand`);
    return result;
  }
  if (texts.length > 1) result.notes.push(`the snapshots disagree (${texts.join(', ')}): they should ask for the same range`);
  // With several ranges, plan from the highest one; --write makes them agree.
  const range = parsed.reduce((a, b) => (compare(a.lower, b.lower) >= 0 ? a : b));
  const newestAdmitted = versions.filter((version) => admits(range, version)).reduce((a, b) => (compare(a, b) >= 0 ? a : b), range.lower);
  return { ...result, range, newestAdmitted, outside: !admits(range, latest) && compare(latest, range.lower) > 0 };
}

const assessed = names.map(assess);

function describe(item) {
  if (!item.range) return item.notes.join('; ');
  const parts = [];
  if (item.outside) {
    parts.push(item.latest[0] !== item.range.lower[0] ? `NEW MAJOR ${item.range.lower[0]} → ${item.latest[0]}` : 'OUTSIDE THE RANGE');
  }
  if (compare(item.newestAdmitted, item.range.lower) > 0) parts.push(`${format(item.newestAdmitted)} is within the range`);
  if (parts.length === 0) parts.push('up to date');
  return [...parts, ...item.notes].join('; ');
}

function table(rows) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  return rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd()).join('\n');
}

// ---------------------------------------------------------------------------------------------
// The version table of the book
// ---------------------------------------------------------------------------------------------

/**
 * The table lists "major.minor" of what the code was verified with. The snapshots have no lockfile, so the
 * lower bound of a range is the one version the book can vouch for: the table follows it.
 */
function tableChanges(lowerBounds) {
  const lines = readChapter(root, TABLE_CHAPTER).split('\n');
  const intro = lines.findIndex((line) => TABLE_INTRO_RE.test(line));
  if (intro === -1) return null;
  const changes = [];
  let seen = false;
  for (let i = intro + 1; i < lines.length; i++) {
    if (!lines[i].startsWith('|')) {
      if (seen) break;
      continue;
    }
    seen = true;
    const cells = lines[i].split('|').slice(1, -1).map((cell) => cell.trim());
    // "react / react-dom" shares a row; the first name decides.
    const lower = lowerBounds.get(cells[0].split(/\s+\/\s+/)[0]);
    if (cells.length !== 2 || !lower) continue;
    const expected = `${lower[0]}.${lower[1]}`;
    if (cells[1] !== expected) changes.push({ line: i, row: cells[0], from: cells[1], to: expected, text: `| ${cells[0]} | ${expected} |` });
  }
  return { lines, changes };
}

// ---------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------

const snapshotCount = new Set(files.map((file) => file.split('/')[2])).size;
console.log(`Dependencies of ${CODE_DIR}: ${files.length} package.json files in ${snapshotCount} snapshots\n`);
console.log(
  table([
    ['package', 'range', 'files', 'npm latest', ''],
    ...assessed.map((item) => [item.name, item.texts.join(', ') || '(peer only)', String(item.files), format(item.latest), describe(item)]),
  ]),
);

const peerLines = assessed
  .filter((item) => item.peers.size > 0)
  .map((item) => `  ${item.name} ${[...item.peers].map(([range, where]) => `${range} (${where.length} files)`).join(', ')}`);
if (peerLines.length > 0) {
  console.log(`\nPeer ranges (packages/*): left alone until a release falls outside them\n${peerLines.join('\n')}`);
}

const currentLower = new Map(assessed.filter((item) => item.range).map((item) => [item.name, item.range.lower]));
const currentTable = tableChanges(currentLower);
if (!currentTable) {
  console.log(`\nVersion table: not found in ${BOOK_DIR}/${TABLE_CHAPTER} (looked for the sentence that introduces it); keep it up to date by hand`);
} else if (currentTable.changes.length > 0) {
  console.log(`\nVersion table (${BOOK_DIR}/${TABLE_CHAPTER}) disagrees with the ranges:`);
  for (const change of currentTable.changes) console.log(`  ${change.row}: the table says ${change.from}, the ranges start at ${change.to}`);
} else {
  console.log(`\nVersion table (${BOOK_DIR}/${TABLE_CHAPTER}:${currentTable.lines.findIndex((line) => TABLE_INTRO_RE.test(line)) + 1}): agrees with the ranges`);
}

if (!opts.write) {
  const inRange = assessed.filter((item) => item.range && compare(item.newestAdmitted, item.range.lower) > 0).map((item) => item.name);
  const outside = assessed.filter((item) => item.outside).map((item) => item.name);
  console.log('');
  if (inRange.length > 0) console.log(`--write would raise: ${inRange.join(', ')}`);
  if (outside.length > 0) console.log(`Each of these needs its own --write <name>, after reading what the release changed: ${outside.join(', ')}`);
  if (inRange.length === 0 && outside.length === 0) console.log('Nothing to update.');
  process.exit(0);
}

// ---------------------------------------------------------------------------------------------
// --write
// ---------------------------------------------------------------------------------------------

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Rewrite one entry of one dependency section, leaving the formatting of the file alone. */
function setRange(text, section, name, range) {
  // A dependency section holds no nested braces, so it ends at the first closing brace.
  const sectionRe = new RegExp(`("${section}"\\s*:\\s*\\{)([^}]*)(\\})`);
  return text.replace(sectionRe, (_whole, open, body, close) => {
    const entryRe = new RegExp(`("${escapeRe(name)}"\\s*:\\s*")[^"]*(")`);
    return open + body.replace(entryRe, (_entry, before, after) => before + range + after) + close;
  });
}

const targets = [];
for (const item of assessed) {
  if (!item.range) continue;
  const wanted = named.includes(item.name) ? item.latest : named.length === 0 ? item.newestAdmitted : null;
  if (!wanted) continue;
  const text = item.range.operator + format(wanted);
  if (item.texts.length === 1 && item.texts[0] === text) continue;
  const target = { ...item, to: text, wanted, peerTo: new Map() };
  for (const peerText of item.peers.keys()) {
    const peer = parseRange(peerText);
    // A peer range says which majors chibivoid works with; move it only when the new release leaves it.
    if (peer && !admits(peer, wanted)) {
      target.peerTo.set(peerText, peer.operator + (wanted[0] > 0 ? `${wanted[0]}.0.0` : `0.${wanted[1]}.0`));
    }
  }
  targets.push(target);
}

if (targets.length === 0) {
  console.log(named.length > 0 ? '\nThe named packages are already at npm\'s latest release.' : '\nNo range admits a newer release: nothing to raise.');
} else {
  const touched = new Set();
  for (const file of files) {
    const path = join(root, file);
    const before = readFileSync(path, 'utf8');
    let text = before;
    for (const target of targets) {
      for (const section of SECTIONS) text = setRange(text, section, target.name, target.to);
      const json = JSON.parse(before);
      const peerNow = json[PEER]?.[target.name];
      if (peerNow && target.peerTo.has(peerNow)) text = setRange(text, PEER, target.name, target.peerTo.get(peerNow));
    }
    if (text !== before) {
      JSON.parse(text);
      writeFileSync(path, text);
      touched.add(file);
    }
  }
  console.log(`\nRewrote ${touched.size} package.json files:`);
  for (const target of targets) {
    const jump = target.wanted[0] !== target.range.lower[0] ? '  ← new major' : '';
    console.log(`  ${target.name}: ${target.texts.join(', ')} → ${target.to} (${target.files} file${target.files === 1 ? '' : 's'})${jump}`);
    for (const [from, to] of target.peerTo) console.log(`  ${target.name} (peer): ${from} → ${to}`);
  }
}

const newLower = new Map(currentLower);
for (const target of targets) newLower.set(target.name, target.wanted);
const newTable = tableChanges(newLower);
if (newTable && newTable.changes.length > 0) {
  for (const change of newTable.changes) newTable.lines[change.line] = change.text;
  writeFileSync(join(root, BOOK_DIR, TABLE_CHAPTER), newTable.lines.join('\n'));
  console.log(`\nVersion table (${BOOK_DIR}/${TABLE_CHAPTER}):`);
  for (const change of newTable.changes) console.log(`  ${change.row}: ${change.from} → ${change.to}`);
}

// Where the chapters still show a version that was just replaced: pasted output mostly, prose sometimes.
const mentions = [];
for (const target of targets) {
  // "vite v8.4.0" counts, "18.4.0" and "8.4.01" do not.
  const patterns = [new RegExp(`(?<![\\d.])${escapeRe(format(target.range.lower))}(?![\\d.]*\\d)`)];
  if (target.wanted[0] !== target.range.lower[0]) {
    // "Vite 8", "React 19": how prose names a major.
    patterns.push(new RegExp(`\\b${escapeRe(target.name.split('/').pop())}\\s+v?${target.range.lower[0]}(?![\\d.]*\\d)`, 'i'));
  }
  for (const chapter of listChapters(root)) {
    const text = readChapter(root, chapter);
    const embedded = embeddedLines(text);
    text.split('\n').forEach((line, index) => {
      if (!embedded[index] && patterns.some((pattern) => pattern.test(line))) {
        mentions.push(`  ${BOOK_DIR}/${chapter}:${index + 1}: ${line.trim().slice(0, 120)}  (${target.name} ${format(target.range.lower)})`);
      }
    });
  }
}
if (mentions.length > 0) {
  console.log('\nLines of the chapters that still show a replaced version (pasted output is re-captured by pasted-output.mjs; the rest is yours to review):');
  console.log([...new Set(mentions)].join('\n'));
}
