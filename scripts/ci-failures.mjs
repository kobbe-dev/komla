#!/usr/bin/env node
// Lists what failed in recent CI runs, to tell flaky tests from broken ones:
//   node scripts/ci-failures.mjs [--days 28]
// It reads the public repository's runs, which need no sign-in, from the API, and their
// annotations from the pages of the runs, because the API allows 60 anonymous requests an hour.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const REPO = 'komla-dev/komla';
const PAGES_AT_ONCE = 4;
// A linter's annotation, such as "typescript(unbound-method):".
const LINT = /^[\w-]+\([\w/-]+\):?$/;
// GitHub's notice on every run with a macOS job, passed or failed.
const CAPACITY_NOTICE = 'Due to capacity constraints';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' };
const decode = (text) =>
  text
    .replace(/&#(x?)([\da-f]+);/gi, (_, hex, code) =>
      String.fromCodePoint(Number.parseInt(code, hex ? 16 : 10))
    )
    .replace(/&(\w+);/g, (entity, name) => ENTITIES[name] ?? entity);

/** The annotations on a run attempt's page, each as its lines; undefined when it lists none. */
export function annotationsOn(page) {
  const text = decode(
    page.replace(/<(script|style|svg)\b.*?<\/\1>/gs, '').replace(/<[^>]+>/g, '\n')
  ).replace(/\s*\n\s*/g, '\n');
  const section = /\nAnnotations\n(.*?)(?:\nYou can’t perform|$)/s.exec(text)?.[1];
  if (section === undefined) return undefined;
  return section
    .split(/\nShow more\nShow less\n?/)
    .map((item) => item.trim().split('\n'))
    .map((lines) => (/^\d+ (error|warning|notice)/.test(lines[0]) ? lines.slice(1) : lines))
    .filter(
      (lines) => lines.length > 1 && !LINT.test(lines[0]) && !lines[1].startsWith(CAPACITY_NOTICE)
    );
}

/**
 * Groups the attempts' failures by test, or by job and message, most frequent first. Each
 * attempt is `{ run, attempt, branch, date, sha, passed, annotations }`. `greenBetween` counts
 * the attempts that passed between a failure's first and last time, on the branches it failed
 * on: above 0, it comes and goes. Other branches' passes say nothing of one that is broken.
 */
export function groupFailures(attempts) {
  const ordered = attempts.toSorted((a, b) => a.date.localeCompare(b.date));
  const groups = new Map();
  ordered.forEach((attempt, index) => {
    const jobs = attempt.annotations
      .map(([heading]) => heading)
      .filter((heading) => /^Test \(/.test(heading));
    const seen = new Set();
    for (const [heading, ...message] of attempt.annotations) {
      const isTest = heading.startsWith('[') || heading.startsWith('cargo test');
      const name = isTest ? heading.replace(/:$/, '') : `${heading} ${message[0]}`;
      const key = name.replace(/Correlation ID: \S+/, 'Correlation ID').replace(/\d{5,}/g, 'N');
      if (seen.has(key)) continue;
      seen.add(key);
      if (!groups.has(key)) groups.set(key, { name: key, times: [] });
      groups.get(key).times.push({ ...attempt, index, jobs, message: message.join(' / ') });
    }
  });
  return [...groups.values()]
    .map((group) => {
      const branches = new Set(group.times.map((time) => time.branch));
      const greenBetween = ordered
        .slice(group.times[0].index, group.times.at(-1).index)
        .filter((attempt) => attempt.passed && branches.has(attempt.branch)).length;
      return { ...group, greenBetween };
    })
    .toSorted((a, b) => b.times.length - a.times.length);
}

async function fetchOk(url, headers = {}) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) }).catch(
      (error) => ({ ok: false, status: String(error) })
    );
    if (response.ok) return response;
    if (attempt === 4 || response.status === 403 || response.status === 404) {
      throw new Error(`${url} answered ${response.status}`);
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
  }
}

async function recentRuns(days) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const runs = [];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/${REPO}/actions/workflows/ci.yml/runs?per_page=100&page=${page}&created=%3E%3D${since}`;
    const body = await (await fetchOk(url, { Accept: 'application/vnd.github+json' })).json();
    runs.push(...body.workflow_runs);
    // GitHub lists at most 1000 runs for a search.
    if (runs.length >= body.total_count || body.workflow_runs.length === 0) return runs;
  }
}

async function main() {
  const { values } = parseArgs({ options: { days: { type: 'string', default: '28' } } });
  const runs = await recentRuns(Number(values.days));
  const attempts = [];
  const wanted = [];
  for (const run of runs) {
    for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
      const last = attempt === run.run_attempt;
      const passed = last && run.conclusion === 'success';
      const entry = {
        run: run.id,
        attempt,
        // A fork can have a branch of the same name.
        branch: `${run.head_repository?.full_name}:${run.head_branch}`,
        // Attempts of one run stay in order.
        date: `${run.created_at}#${attempt}`,
        sha: run.head_sha.slice(0, 9),
        passed,
        annotations: [],
      };
      attempts.push(entry);
      // An earlier attempt was started again because it didn't pass.
      if (!last || run.conclusion === 'failure') wanted.push(entry);
    }
  }
  const unread = [];
  const queue = [...wanted];
  await Promise.all(
    Array.from({ length: PAGES_AT_ONCE }, async () => {
      for (let entry = queue.shift(); entry; entry = queue.shift()) {
        const url = `https://github.com/${REPO}/actions/runs/${entry.run}/attempts/${entry.attempt}`;
        try {
          const annotations = annotationsOn(await (await fetchOk(url)).text());
          if (annotations) entry.annotations = annotations;
          else unread.push(`${url} lists no annotations`);
        } catch (error) {
          unread.push(error.message);
        }
      }
    })
  );

  console.log(
    `${runs.length} CI runs in ${values.days} days, ${wanted.length} failed attempts read.\n`
  );
  for (const { name, times, greenBetween } of groupFailures(attempts)) {
    console.log(`${times.length}x, ${greenBetween} green between: ${name}`);
    for (const time of times.slice(-5)) {
      const rerunPassed = attempts.some((other) => other.run === time.run && other.passed);
      console.log(
        `    ${time.date.slice(0, 16)} ${time.branch.split(':')[1]} ${time.sha} run ${time.run} attempt ${time.attempt}` +
          `${rerunPassed ? ', passed when run again' : ''} | ${time.jobs.join(', ')}`
      );
    }
    console.log(`    ${times.at(-1).message.slice(0, 300)}\n`);
  }
  if (unread.length) {
    console.log(`Not read, so missing above:\n${unread.map((line) => `  ${line}`).join('\n')}`);
    // Every page unread means GitHub's page changed, not that nothing failed.
    if (unread.length === wanted.length) process.exitCode = 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
