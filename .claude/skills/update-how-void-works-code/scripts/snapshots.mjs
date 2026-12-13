#!/usr/bin/env node
// The snapshots of the book's sample code (code/how-void-works/chNN) hold the same files many times over:
// from ch04 on, each snapshot is the previous one plus what its chapter adds. This script keeps them in step.
//
// Usage, from anywhere inside the repository:
//   node snapshots.mjs chain <file>        where a file lives, where its content changes, where the book shows it
//   node snapshots.mjs propagate [chNN]    carry the uncommitted changes of a snapshot into the later snapshots,
//                                          one chapter after the other (default: from the first snapshot that
//                                          has changes)
//                      [--base <rev>]        compare with <rev> instead of HEAD (for a change already committed)
//                      [--dry-run]           say what would happen, write nothing
//   node snapshots.mjs check               every difference between two consecutive snapshots is one that the later
//                                          chapter shows the reader; no merge conflict is left behind
//
// Requires Node 20.11+ and git. No dependencies.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { BOOK_DIR, CODE_DIR, chapterOf, fail, findRoot, git, listChain, listSnapshots, readMarkers, snapshotFiles } from './lib.mjs';

const HELP = `Keep the snapshots under code/how-void-works in step.

  node snapshots.mjs chain <file>                                 where a file lives and where it changes
  node snapshots.mjs propagate [chNN] [--base <rev>] [--dry-run]  carry a snapshot's changes into the later ones
  node snapshots.mjs check                                        look for changes that reached only some snapshots
`;

const { values: opts, positionals } = parseArgs({
  options: { base: { type: 'string' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  allowPositionals: true,
});
const [command, argument] = positionals;
if (opts.help || !command) {
  console.log(HELP);
  process.exit(opts.help ? 0 : 2);
}

const root = findRoot();
const snapshots = listSnapshots(root);
const chain = listChain(root);
const pathOf = (snapshot, file) => join(root, CODE_DIR, snapshot, file);
const read = (snapshot, file) => readFileSync(pathOf(snapshot, file));
const countLines = (buffer) => buffer.toString('utf8').replace(/\n$/, '').split('\n').length;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
/** What `git merge-file` leaves where two changes collide. */
const CONFLICT_RE = /^(<{7}|>{7}) /m;

/** "+3 −1" between two files on disk. */
function changeSize(a, b) {
  const result = spawnSync('git', ['diff', '--no-index', '--numstat', '--', a, b], { encoding: 'utf8' });
  const [added, removed] = result.stdout.trim().split('\t');
  return `+${added} −${removed}`;
}

// ---------------------------------------------------------------------------------------------
// chain
// ---------------------------------------------------------------------------------------------

function showChain(input) {
  if (!input) fail('chain needs a file, e.g. packages/chibivoid/src/router/route-order.ts');
  const file = input.replace(new RegExp(`^(${CODE_DIR}/)?(ch\\d+/)?`), '');
  const holders = snapshots.filter((snapshot) => existsSync(pathOf(snapshot, file)));
  if (holders.length === 0) fail(`no snapshot has ${file} (give the path below a chNN directory)`);
  const markers = readMarkers(root);
  console.log(file);
  let previous = null;
  for (const snapshot of snapshots.slice(snapshots.indexOf(holders[0]))) {
    if (!existsSync(pathOf(snapshot, file))) {
      // A file with the same path in an independent project is not the same file.
      if (previous && chain.includes(snapshot)) console.log(`  ${snapshot}  (absent)`);
      previous = null;
      continue;
    }
    const content = read(snapshot, file);
    const related = previous && chain.includes(previous) && chain.includes(snapshot);
    let state;
    if (!related) state = `${countLines(content)} lines${chain.includes(snapshot) ? '' : '  (an independent project)'}`;
    else if (read(previous, file).equals(content)) state = `= ${previous}`;
    else state = `${countLines(content)} lines, ${changeSize(pathOf(previous, file), pathOf(snapshot, file))} against ${previous}`;
    const shown = markers
      .filter((marker) => marker.paths.at(-1) === `${CODE_DIR}/${snapshot}/${file}`)
      .map((marker) => `${marker.chapter}:${marker.line} (${marker.kind})`);
    console.log(`  ${snapshot}  ${state}${shown.length > 0 ? `   shown in ${shown.join(', ')}` : ''}`);
    previous = snapshot;
  }
}

// ---------------------------------------------------------------------------------------------
// propagate
// ---------------------------------------------------------------------------------------------

/**
 * A change travels the way a reader's project grows: from one snapshot into the next, then from that one
 * into the one after. What reaches snapshot N+1 is "what changed in snapshot N", merged with whatever chapter
 * N+1 did to the same file. So a conflict shows up once, in the chapter that touches the same lines, and its
 * resolution travels on from there.
 */
function propagate(start) {
  if (start && !snapshots.includes(start)) fail(`propagate takes a snapshot (${snapshots.join(', ')})`);
  if (start && !chain.includes(start)) {
    console.log(`${start} is an independent project: no other snapshot holds its files, so there is nothing to carry over.`);
    return;
  }
  const base = opts.base ?? 'HEAD';
  const dryRun = opts['dry-run'] === true;

  // With --dry-run, results stay in memory, so that each step still sees the step before it.
  const pending = new Map();
  const key = (snapshot, file) => `${snapshot}/${file}`;
  const current = (snapshot, file) => {
    if (pending.has(key(snapshot, file))) return pending.get(key(snapshot, file));
    return existsSync(pathOf(snapshot, file)) ? read(snapshot, file) : null;
  };
  const put = (snapshot, file, content) => {
    if (dryRun) {
      pending.set(key(snapshot, file), content);
    } else if (content === null) {
      rmSync(pathOf(snapshot, file));
    } else {
      mkdirSync(dirname(pathOf(snapshot, file)), { recursive: true });
      writeFileSync(pathOf(snapshot, file), content);
    }
  };
  const filesNow = (snapshot) => {
    const files = new Set(snapshotFiles(root, snapshot));
    for (const [path, content] of pending) {
      if (!path.startsWith(`${snapshot}/`)) continue;
      if (content === null) files.delete(path.slice(snapshot.length + 1));
      else files.add(path.slice(snapshot.length + 1));
    }
    return files;
  };
  const filesAtBase = (snapshot) => {
    const prefix = `${CODE_DIR}/${snapshot}/`;
    return new Set(
      git(root, ['ls-tree', '-r', '-z', '--name-only', base, '--', prefix])
        .split('\0')
        .filter(Boolean)
        .map((file) => file.slice(prefix.length)),
    );
  };
  const atBase = (snapshot, file) => execFileSync('git', ['show', `${base}:${CODE_DIR}/${snapshot}/${file}`], { cwd: root, maxBuffer: 1 << 28 });

  /** What differs in a snapshot from the base revision. */
  const changesOf = (snapshot) => {
    const before = filesAtBase(snapshot);
    const now = filesNow(snapshot);
    const changes = [];
    for (const file of now) {
      if (!before.has(file)) changes.push({ file, kind: 'added', now: current(snapshot, file) });
      else if (!atBase(snapshot, file).equals(current(snapshot, file))) {
        changes.push({ file, kind: 'modified', before: atBase(snapshot, file), now: current(snapshot, file) });
      }
    }
    for (const file of before) {
      if (!now.has(file)) changes.push({ file, kind: 'deleted', before: atBase(snapshot, file) });
    }
    return changes.sort((a, b) => a.file.localeCompare(b.file));
  };

  const first = start ?? chain.find((snapshot) => changesOf(snapshot).length > 0);
  if (!first || changesOf(first).length === 0) {
    console.log(
      `Nothing in ${first ? `${CODE_DIR}/${first}` : 'the snapshots from ch04 on'} differs from ${base}. Change the files of the first snapshot that has the code, or name the commit before the change with --base.`,
    );
    return;
  }
  const initial = changesOf(first);
  console.log(`${plural(initial.length, 'file')} of ${first} changed since ${base}:`);
  for (const change of initial) console.log(`  ${change.kind.padEnd(8)} ${change.file}`);
  if (first === chain.at(-1)) {
    console.log(`\n${first} is the last snapshot: nothing to carry over.`);
    return;
  }

  const scratch = mkdtempSync(join(tmpdir(), 'how-void-works-merge-'));
  // file → the snapshot where it stopped: a conflict, or a decision the script will not make.
  const stopped = new Map();
  let conflicts = 0;
  let attention = 0;
  try {
    for (let i = chain.indexOf(first); i < chain.length - 1; i++) {
      const source = chain[i];
      const target = chain[i + 1];
      const changes = changesOf(source);
      if (changes.length === 0) continue;
      const quiet = { carried: 0, merged: 0, same: 0 };
      const loud = [];
      for (const change of changes) {
        // Settled first in the snapshot where it stopped; `propagate <that snapshot>` takes it from there.
        if (stopped.has(change.file)) continue;
        const ours = current(target, change.file);
        if (change.kind === 'added') {
          if (ours === null) {
            put(target, change.file, change.now);
            quiet.carried++;
          } else if (ours.equals(change.now)) {
            quiet.same++;
          } else {
            stopped.set(change.file, target);
            loud.push(`left alone  ${change.file}: new in ${source}, but ${target} already has a file of that name with other content; decide by hand`);
          }
        } else if (change.kind === 'deleted') {
          if (ours === null) {
            quiet.same++;
          } else if (ours.equals(change.before)) {
            put(target, change.file, null);
            quiet.carried++;
          } else {
            stopped.set(change.file, target);
            loud.push(`left alone  ${change.file}: deleted in ${source}, but ${target} has its own version of it; decide by hand`);
          }
        } else if (ours === null) {
          stopped.set(change.file, target);
          loud.push(`skipped     ${change.file}: ${target} does not have this file`);
        } else if (ours.equals(change.now)) {
          quiet.same++;
        } else if (ours.equals(change.before)) {
          put(target, change.file, change.now);
          quiet.carried++;
        } else {
          // Chapter N+1 has changed this file as well: merge the two sets of changes.
          const paths = ['ours', 'before', 'now'].map((name) => join(scratch, name));
          [ours, change.before, change.now].forEach((content, index) => writeFileSync(paths[index], content));
          const merge = spawnSync('git', ['merge-file', '-p', '-L', target, '-L', `${source} before the change`, '-L', `${source} now`, ...paths], {
            maxBuffer: 1 << 28,
          });
          if (merge.status === null || merge.status < 0 || merge.status > 127) {
            fail(`git merge-file failed for ${target}/${change.file}: ${merge.stderr}`);
          }
          if (merge.status > 0 && CONFLICT_RE.test(ours.toString('utf8'))) {
            conflicts += merge.status;
            stopped.set(change.file, target);
            loud.push(`CONFLICT    ${change.file}: the <<<<<<< markers from an earlier run are still in ${target}; resolve them, then run propagate ${target}`);
          } else if (merge.status > 0 && !(filesAtBase(target).has(change.file) && atBase(target, change.file).equals(ours))) {
            // The target was already edited by hand where this change lands: most likely this very conflict,
            // resolved. Writing markers over it would throw that work away, so it stays, and travels on.
            loud.push(
              `kept        ${change.file}: ${target} already has uncommitted changes to the lines this change touches; taken as the resolved version (if it is not, merge ${source}'s change into it by hand)`,
            );
          } else if (merge.status > 0) {
            conflicts += merge.status;
            stopped.set(change.file, target);
            put(target, change.file, merge.stdout);
            loud.push(
              `CONFLICT    ${change.file}: ${plural(merge.status, 'place')} where ${chapterOf(root, target)} changes the same lines; resolve the <<<<<<< markers in ${target}, then run propagate ${target}`,
            );
          } else if (merge.stdout.equals(ours)) {
            quiet.same++;
          } else {
            put(target, change.file, merge.stdout);
            quiet.merged++;
            loud.push(`merged      ${change.file}: ${chapterOf(root, target)} changes this file too; read the result in ${target}`);
          }
        }
      }
      if (loud.length === 0 && quiet.carried + quiet.merged + quiet.same === 0) continue;
      attention += loud.length;
      const summary = [
        quiet.carried > 0 && `${quiet.carried} carried over`,
        quiet.merged > 0 && `${quiet.merged} merged`,
        quiet.same > 0 && `${quiet.same} already in step`,
      ].filter(Boolean);
      console.log(`\n${source} → ${target}: ${summary.join(', ') || 'nothing carried over'}`);
      for (const line of loud) console.log(`  ${line}`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  console.log('');
  if (dryRun) {
    console.log('--dry-run: nothing was written.');
  } else if (conflicts > 0) {
    console.log(`${plural(conflicts, 'conflict')} to resolve. Do it before running scripts/sync-code.mjs, which would copy the markers into the chapters.`);
    process.exitCode = 1;
  } else if (attention > 0) {
    console.log('Read the lines above that are not plain carry-overs. Then: node scripts/sync-code.mjs');
  } else {
    console.log('Every later snapshot is in step. Next: node scripts/sync-code.mjs');
  }
}

// ---------------------------------------------------------------------------------------------
// check
// ---------------------------------------------------------------------------------------------

function check() {
  const markers = readMarkers(root);
  const problems = [];
  const notes = [];
  const embedsOf = (snapshot, file) => markers.filter((marker) => marker.paths.at(-1) === `${CODE_DIR}/${snapshot}/${file}`);

  for (const snapshot of snapshots) {
    for (const file of snapshotFiles(root, snapshot)) {
      if (CONFLICT_RE.test(read(snapshot, file).toString('utf8'))) {
        problems.push(`${CODE_DIR}/${snapshot}/${file}: merge conflict markers`);
      }
    }
  }

  // From ch04 on, the reader builds snapshot N out of snapshot N-1 by following chapter N, so whatever is
  // new or different in it has to be in that chapter. A difference the chapter does not show is a change
  // that reached only some snapshots. (The independent projects before the chain also get files from shell
  // commands in the text, so the rule does not hold for them.)
  let previous = null;
  for (const snapshot of chain) {
    const chapter = chapterOf(root, snapshot);
    const files = snapshotFiles(root, snapshot);
    for (const file of files) {
      const inherited = previous && existsSync(pathOf(previous, file));
      if (inherited && read(previous, file).equals(read(snapshot, file))) continue;
      if (embedsOf(snapshot, file).some((marker) => marker.chapter === chapter)) continue;
      problems.push(
        inherited
          ? `${CODE_DIR}/${snapshot}/${file} differs from ${previous} (${changeSize(pathOf(previous, file), pathOf(snapshot, file))}), but ${chapter} does not show the change: was a change to ${previous} not carried into ${snapshot}, or the other way round?`
          : `${CODE_DIR}/${snapshot}/${file} is new in ${snapshot}, but ${chapter} does not embed it`,
      );
    }
    if (previous) {
      for (const file of snapshotFiles(root, previous)) {
        if (!files.includes(file)) notes.push(`${file} is in ${previous} but not in ${snapshot}: ${chapter} has to tell the reader to delete it`);
      }
    }
    previous = snapshot;
  }

  // What sync-code.mjs embeds has to be this chapter's own snapshot, compared with the one before it.
  for (const marker of markers) {
    const where = `${BOOK_DIR}/${marker.chapter}:${marker.line}`;
    const parts = marker.paths.map((path) => new RegExp(`^${CODE_DIR}/(ch\\d+)/(.+)$`).exec(path));
    if (parts.includes(null)) {
      problems.push(`${where}: a marker path outside ${CODE_DIR}/chNN/`);
      continue;
    }
    for (const path of marker.paths) {
      if (!existsSync(join(root, path))) problems.push(`${where}: ${path} does not exist`);
    }
    const [, snapshot, file] = parts.at(-1);
    if (chapterOf(root, snapshot) !== marker.chapter) problems.push(`${where}: embeds ${snapshot}, which is not this chapter's snapshot`);
    if (marker.kind === 'diff') {
      const [, oldSnapshot, oldFile] = parts[0];
      if (oldFile !== file || chain.indexOf(oldSnapshot) === -1 || chain.indexOf(oldSnapshot) !== chain.indexOf(snapshot) - 1) {
        problems.push(`${where}: a diff marker should compare the same file in two consecutive snapshots`);
      }
    }
  }

  for (const note of notes) console.log(`note: ${note}`);
  if (problems.length === 0) {
    console.log(`Snapshots are in step: ${snapshots.length} snapshots, ${markers.length} embeds, and every difference between consecutive snapshots is shown by its chapter.`);
    return;
  }
  console.log(`${plural(problems.length, 'problem')}:`);
  for (const problem of problems) console.log(`  ${problem}`);
  process.exitCode = 1;
}

if (command === 'chain') showChain(argument);
else if (command === 'propagate') propagate(argument);
else if (command === 'check') check();
else fail(`unknown command ${command}\n\n${HELP}`);
