import { describe, expect, it } from 'vitest';

// @ts-expect-error -- a plain ES module script without type declarations
import { annotationsOn, groupFailures } from '../../scripts/ci-failures.mjs';

const PAGE = `<html><style>.a{}</style><h2>Annotations</h2>
<div>2 errors and 1 warning</div>
<div><b>Test (macos-latest)</b><p>Process completed with exit code 1.</p></div>
<button>Show more</button><button>Show less</button>
<div><b>[dom] tests/a.test.tsx &gt; opens &quot;it&quot;:</b><p>tests/a.test.tsx#L3</p><p>Error: it&#39;s closed</p></div>
<button>Show more</button><button>Show less</button>
<div><b>Test (macos-latest)</b><p>Due to capacity constraints, jobs may wait.</p></div>
<button>Show more</button><button>Show less</button>
<div><b>typescript(unbound-method):</b><p>src/a.ts#L1</p></div>
<button>Show more</button><button>Show less</button>
<p>You can’t perform that action at this time.</p></html>`;

const attempt = (day: number, annotations: string[][], branch = 'main') => ({
  run: day,
  attempt: 1,
  branch,
  date: `2026-12-0${day}`,
  sha: 'abc',
  passed: annotations.length === 0,
  annotations,
});

describe('ci-failures', () => {
  it("reads the failures on a run's page, without the linter's warnings and the capacity notice", () => {
    expect(annotationsOn(PAGE)).toEqual([
      ['Test (macos-latest)', 'Process completed with exit code 1.'],
      ['[dom] tests/a.test.tsx > opens "it":', 'tests/a.test.tsx#L3', "Error: it's closed"],
    ]);
  });

  it('tells a page without annotations from one it could read', () => {
    expect(annotationsOn('<html><h1>Sign in</h1></html>')).toBeUndefined();
  });

  it('counts the runs that passed between the times a test failed', () => {
    const flaky = ['[node] tests/a.test.ts > waits:', 'timed out after 15000 ms'];
    const broken = ['[node] tests/b.test.ts > adds:', 'expected 1 to be 2'];
    const groups = groupFailures([
      attempt(4, [flaky]),
      attempt(1, [flaky]),
      attempt(2, []),
      attempt(3, []),
      attempt(5, [broken]),
    ]);

    expect(
      groups.map((group: { name: string; times: unknown[]; greenBetween: number }) => [
        group.name,
        group.times.length,
        group.greenBetween,
      ])
    ).toEqual([
      ['[node] tests/a.test.ts > waits', 2, 2],
      ['[node] tests/b.test.ts > adds', 1, 0],
    ]);
  });

  it("leaves out other branches' passes, so a test broken on one branch isn't flaky", () => {
    const broken = ['[node] tests/b.test.ts > adds:', 'expected 1 to be 2'];
    const [group] = groupFailures([
      attempt(1, [broken], 'topic'),
      attempt(2, []),
      attempt(3, [broken], 'topic'),
    ]);

    expect(group.greenBetween).toBe(0);
  });
});
