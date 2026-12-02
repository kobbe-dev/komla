import { describe, expect, it } from 'vitest';

import {
  dotenvLine,
  secretNameProblem,
  withDotenvValue,
} from '../../../src/shared/lib/secret-request';

describe('withDotenvValue', () => {
  it('adds the name to an empty file', () => {
    expect(withDotenvValue('', 'API_KEY', 'abc')).toBe('API_KEY=abc\n');
  });

  it('adds it after what the file holds, keeping its last line', () => {
    expect(withDotenvValue('A=1\nB=2', 'API_KEY', 'abc')).toBe('A=1\nB=2\nAPI_KEY=abc\n');
    expect(withDotenvValue('A=1\n', 'API_KEY', 'abc')).toBe('A=1\nAPI_KEY=abc\n');
  });

  it('replaces the line that sets the name and drops later ones', () => {
    expect(
      withDotenvValue('A=1\nAPI_KEY=old\n# note\nAPI_KEY = older\nB=2\n', 'API_KEY', 'new')
    ).toBe('A=1\nAPI_KEY=new\n# note\nB=2\n');
  });

  it('keeps exporting a name the file exported, on any line that set it', () => {
    expect(withDotenvValue('export API_KEY=old\nB=2\n', 'API_KEY', 'new')).toBe(
      'export API_KEY=new\nB=2\n'
    );
    expect(withDotenvValue('API_KEY=old\nexport API_KEY=older\n', 'API_KEY', 'new')).toBe(
      'export API_KEY=new\n'
    );
  });

  it('can’t set a value no quoting keeps as it is', () => {
    expect(withDotenvValue('A=1\n', 'API_KEY', `it's $x`)).toBeUndefined();
  });

  it('leaves names that only start the same alone', () => {
    expect(withDotenvValue('API_KEY_ID=1\n', 'API_KEY', 'abc')).toBe('API_KEY_ID=1\nAPI_KEY=abc\n');
  });

  it('keeps Windows line endings', () => {
    expect(withDotenvValue('A=1\r\nAPI_KEY=old\r\n', 'API_KEY', 'new')).toBe(
      'A=1\r\nAPI_KEY=new\r\n'
    );
  });
});

describe('dotenvLine', () => {
  it('writes a plain value as it is', () => {
    expect(dotenvLine('K', 'sk_test_51H8x-y.z/+=')).toBe('K=sk_test_51H8x-y.z/+=');
  });

  it('single-quotes a value with spaces, a # or a $', () => {
    expect(dotenvLine('K', 'a b')).toBe("K='a b'");
    expect(dotenvLine('K', 'a#b')).toBe("K='a#b'");
    expect(dotenvLine('K', 'p$ss')).toBe("K='p$ss'");
    expect(dotenvLine('K', '')).toBe("K=''");
  });

  it('single-quotes a value a shell would expand ~ in', () => {
    expect(dotenvLine('K', '~deploy/key')).toBe("K='~deploy/key'");
  });

  it('double-quotes a value with a single quote', () => {
    expect(dotenvLine('K', `it's #1`)).toBe(`K="it's #1"`);
  });

  // Readers disagree on these escapes in double quotes: Node's dotenv keeps \\ and \" as they are.
  it.each([`it's \\x`, `it's "x"`, `it's $x`, "it's `x`", 'line1\nline2', 'a\r\nb'])(
    'can’t quote %j for every reader',
    (value) => expect(dotenvLine('K', value)).toBeUndefined()
  );
});

describe('secretNameProblem', () => {
  it.each(['API_KEY', 'a', '_X1', 'STRIPE_SECRET_KEY'])('takes %s', (name) =>
    expect(secretNameProblem(name)).toBeUndefined()
  );

  it.each(['', '1KEY', 'API-KEY', 'API KEY', 'A=B', 'x'.repeat(201)])('refuses %j', (name) =>
    expect(secretNameProblem(name)).toMatch(/name/i)
  );
});
