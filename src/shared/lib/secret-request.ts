/** The longest name `komla secret ask` sets in a dotenv file. */
export const MAX_SECRET_NAME = 200;

/** The longest reason the callout shows, in characters. */
export const MAX_SECRET_REASON = 300;

/**
 * Why `name` can't be set in a dotenv file, or undefined when it can: a shell variable's name, so
 * every dotenv reader and `source` take it.
 */
export function secretNameProblem(name: string): string | undefined {
  if (!name) return 'Name the variable to set, such as API_KEY';
  if (name.length > MAX_SECRET_NAME) return 'The variable’s name is too long';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    return 'A variable’s name holds only letters, digits and _, and doesn’t start with a digit';
  }
  return undefined;
}

/**
 * `NAME=value` as dotenv readers and shells read it back: as it is when it holds nothing they
 * treat specially, in single quotes, which keep everything as it is, when it holds no single
 * quote, and otherwise in double quotes when it holds none of `\`, `"`, `$` and `` ` ``, whose
 * escapes readers disagree on. Undefined for any other value, which no quoting keeps as it is for
 * every reader, and for a line break, which readers disagree on too.
 */
export function dotenvLine(name: string, value: string): string | undefined {
  if (/[\r\n]/.test(value)) return undefined;
  if (/^[A-Za-z0-9_\-.,/:+=@%^]+$/.test(value)) return `${name}=${value}`;
  if (!value.includes("'")) return `${name}='${value}'`;
  if (/[\\"$`]/.test(value)) return undefined;
  return `${name}="${value}"`;
}

/** Why a value can't be set as one dotenv line. */
export const UNQUOTABLE_SECRET_VALUE =
  'Komla can’t set a value with a line break, or with a single quote as well as \\, ", $ or `, so that everything reading the file gets it as it is. Ask the agent to have it as a whole file instead';

/**
 * A dotenv file's contents with `name` set to `value`: the first line that set it, exported or
 * not, now sets it to `value`, later ones are dropped, and without one it's added at the end. The
 * rest of the file, its comments and line endings, stay as they were. Undefined when `dotenvLine`
 * can't quote the value.
 */
export function withDotenvValue(contents: string, name: string, value: string): string | undefined {
  const newline = contents.includes('\r\n') ? '\r\n' : '\n';
  const lines = contents === '' ? [] : contents.split(/\r?\n/);
  // A file that ends with a line break splits into a last empty line; the join adds it back.
  if (lines.at(-1) === '') lines.pop();
  const sets = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`);
  const line = dotenvLine(name, value);
  if (line === undefined) return undefined;
  // A file a shell `source`s keeps exporting the variable to what it runs.
  const exported = lines.some((existing) => sets.exec(existing)?.[1]);
  const set = exported ? `export ${line}` : line;
  let replaced = false;
  const kept: string[] = [];
  for (const existing of lines) {
    if (!sets.test(existing)) kept.push(existing);
    else if (!replaced) {
      kept.push(set);
      replaced = true;
    }
  }
  if (!replaced) kept.push(line);
  return kept.join(newline) + newline;
}
