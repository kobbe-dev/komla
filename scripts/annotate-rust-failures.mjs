#!/usr/bin/env node
// Prints a GitHub Actions annotation for each failed test in a `cargo test` log, as vitest does
// for its own. An annotation shows on the run's page and in the API to anyone, while the full log
// needs a sign-in, so it is how a failure can be told from the ones before it.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// GitHub shows 10 errors for each step.
const MAX_ANNOTATIONS = 10;
const MAX_MESSAGE = 2000;

const escapeData = (text) =>
  text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const escapeProperty = (text) => escapeData(text).replaceAll(':', '%3A').replaceAll(',', '%2C');

/** The annotations for a failed run's log; one for the first error when no test is named. */
export function annotationsFor(log) {
  const lines = log.replaceAll('\r\n', '\n').split('\n');
  const failures = [];
  let current;
  for (const line of lines) {
    const start = line.match(/^---- (.+?) (?:stdout|stderr) ----$/);
    if (start) {
      current = { name: start[1], output: [] };
      failures.push(current);
    } else if (line === 'failures:' || line.startsWith('test result:')) {
      current = undefined;
    } else {
      current?.output.push(line);
    }
  }
  if (failures.length === 0) {
    const error = lines.find((line) => /^error(\[|:)/.test(line)) ?? 'cargo test failed';
    return [`::error title=${escapeProperty('cargo test')}::${escapeData(error)}`];
  }
  return failures.slice(0, MAX_ANNOTATIONS).map(({ name, output }) => {
    const panicAt = output.findIndex((line) => / panicked at /.test(line));
    const place = output[panicAt]?.match(/ panicked at (.+?):(\d+):\d+:?$/);
    const message = (panicAt === -1 ? output : output.slice(panicAt))
      .filter((line) => !line.startsWith('note: run with `RUST_BACKTRACE'))
      .join('\n')
      .trim()
      .slice(0, MAX_MESSAGE);
    const properties = [
      ...(place
        ? [`file=${escapeProperty(`native/${place[1].replaceAll('\\', '/')}`)}`, `line=${place[2]}`]
        : []),
      `title=${escapeProperty(`cargo test: ${name}`)}`,
    ];
    return `::error ${properties.join(',')}::${escapeData(message || 'failed')}`;
  });
}

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  console.log(annotationsFor(readFileSync(process.argv[2], 'utf8')).join('\n'));
}
