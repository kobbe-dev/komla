import { describe, expect, it } from 'vitest';

// @ts-expect-error -- a plain ES module script without type declarations
import { annotationsFor } from '../../scripts/annotate-rust-failures.mjs';

const LOG = `
running 3 tests
F.F
failures:

---- tests::drains stdout ----
some output

thread 'tests::drains' (42) panicked at src/pty/relay.rs:12:44:
assertion \`left == right\` failed: 100%
  left: 1
 right: 2
note: run with \`RUST_BACKTRACE=1\` environment variable to display a backtrace

---- tests::errs stdout ----
Error: "no socket"


failures:
    tests::drains
    tests::errs

test result: FAILED. 1 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s

error: test failed, to rerun pass \`--lib\`
`;

describe('annotate-rust-failures', () => {
  it('names each failed test, where it panicked and why, escaped for GitHub', () => {
    expect(annotationsFor(LOG)).toEqual([
      '::error file=native/src/pty/relay.rs,line=12,title=cargo test%3A tests%3A%3Adrains::' +
        "thread 'tests::drains' (42) panicked at src/pty/relay.rs:12:44:%0A" +
        'assertion `left == right` failed: 100%25%0A  left: 1%0A right: 2',
      '::error title=cargo test%3A tests%3A%3Aerrs::Error: "no socket"',
    ]);
  });

  it('gives the first error when nothing compiled, so no test is named', () => {
    expect(annotationsFor('   Compiling komla\nerror[E0425]: cannot find value `x`\n')).toEqual([
      '::error title=cargo test::error[E0425]: cannot find value `x`',
    ]);
  });
});
