/**
 * OSC 7577, the Program Resume Protocol (rev 0.5,
 * https://www.superlogical.com/rex/docs/build/program-resume): a program running in a terminal
 * reports the command that resumes it, so the terminal can run that command after a restart.
 *
 *   OSC 7577 ; pid=<pid>:time=<seconds>:argv=<b64>,<b64>…[:cwd=<b64>]:mac=<hex> ST
 *   OSC 7577 ; pid=<pid>:time=<seconds>:clear=1:mac=<hex> ST
 *
 * The mac is SHA-256 over the body before `:mac=`, then `:`, then the token the terminal put in
 * the program's environment as OSC7577_TOKEN, so text that is merely printed can't make a record.
 */
import { createHash, randomBytes, timingSafeEqual } from 'crypto';

export const PROGRAM_RESUME_TOKEN_ENV = 'OSC7577_TOKEN';

/** A report's `time` must be this close to now. The spec recommends 60 seconds. */
export const PROGRAM_RESUME_TIME_WINDOW_SECONDS = 60;

// The spec's minimums, which are also what this terminal takes.
const MAX_REPORT_BYTES = 2048;
const MAX_ARGV_ELEMENTS = 64;

const KEYS_UNDERSTOOD = new Set(['pid', 'time', 'argv', 'cwd', 'clear', 'need', 'mac']);

export type ProgramResumeReport =
  | { pid: number; time: number; argv: string[]; cwd?: string }
  | { pid: number; time: number; clear: true };

/** A fresh token for one PTY: 32 random bytes as base64url, 43 characters. */
export function createProgramResumeToken(): string {
  return randomBytes(32).toString('base64url');
}

/** The mac of a report body, as a program computes it. */
export function programResumeMac(bodyBeforeMac: string, token: string): string {
  return createHash('sha256').update(`${bodyBeforeMac}:${token}`, 'utf8').digest('hex');
}

/** The bodies of the complete OSC 7577 sequences in terminal output, in order. */
export function extractProgramResumeBodies(data: string): string[] {
  // oxlint-disable-next-line no-control-regex -- intentional: matches ESC/BEL
  return Array.from(data.matchAll(/\x1b\]7577;([^\x07\x1b]*)(?:\x07|\x1b\\)/g), (match) => {
    // The limit counts the prefix and terminator too.
    return match[0].length > MAX_REPORT_BYTES ? '' : match[1];
  }).filter((body) => body.length > 0);
}

/** A base64 field, decoded; null when it isn't base64 or decodes to text the spec forbids. */
function decodeField(value: string): string | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  // oxlint-disable-next-line no-control-regex -- intentional: rejects control characters
  if (/[\x00-\x1f\x7f-\x9f]/.test(text)) return null;
  return text;
}

export function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

/** The body's fields before its mac, once the mac checks out against `token`. */
function signedFields(body: string, token: string): Map<string, string> | null {
  const macAt = body.lastIndexOf(':mac=');
  if (macAt <= 0) return null;
  const mac = body.slice(macAt + ':mac='.length);
  if (!/^[0-9a-f]{64}$/.test(mac)) return null;
  const signed = body.slice(0, macAt);
  const expected = Buffer.from(programResumeMac(signed, token), 'hex');
  if (!timingSafeEqual(expected, Buffer.from(mac, 'hex'))) return null;

  const fields = new Map<string, string>();
  for (const pair of signed.split(':')) {
    const match = /^([a-z]+)=([A-Za-z0-9_.,+/=-]*)$/.exec(pair);
    if (!match || fields.has(match[1])) return null;
    fields.set(match[1], match[2]);
  }
  return fields;
}

/** A `pid` or `time` field. */
function positiveInteger(value: string | undefined): number | null {
  if (!value || !/^[1-9][0-9]*$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

/** The program and its arguments, when the program is a bare name or an absolute path. */
function decodeArgv(value: string): string[] | null {
  const elements = value.split(',');
  if (elements.length > MAX_ARGV_ELEMENTS) return null;
  const argv: string[] = [];
  for (const element of elements) {
    const decoded = decodeField(element);
    if (decoded === null) return null;
    argv.push(decoded);
  }
  return isRunnableProgram(argv[0]) ? argv : null;
}

/** A program the protocol lets a report name: a bare name looked up on PATH, or an absolute path. */
export function isRunnableProgram(program: string | undefined): boolean {
  if (!program || program.startsWith('-')) return false;
  return !/[\\/]/.test(program) || isAbsolutePath(program);
}

/**
 * The report a body carries, once its mac checks out against `token` and its time is within the
 * window around `nowSeconds`; null for anything the spec says to ignore.
 */
export function verifyProgramResumeReport(
  body: string,
  token: string,
  nowSeconds: number
): ProgramResumeReport | null {
  // The mac is checked before anything else in the body is trusted.
  const fields = signedFields(body, token);
  if (!fields) return null;
  const pid = positiveInteger(fields.get('pid'));
  const time = positiveInteger(fields.get('time'));
  if (pid === null || time === null) return null;
  if (Math.abs(nowSeconds - time) > PROGRAM_RESUME_TIME_WINDOW_SECONDS) return null;
  const need = fields.get('need');
  if (need !== undefined && need.split(',').some((key) => !KEYS_UNDERSTOOD.has(key))) return null;

  const argvText = fields.get('argv');
  const clear = fields.get('clear');
  if ((argvText === undefined) === (clear === undefined)) return null;
  if (clear !== undefined) return clear === '1' ? { pid, time, clear: true } : null;
  const argv = decodeArgv(argvText!);
  if (!argv) return null;

  const cwdText = fields.get('cwd');
  if (cwdText === undefined) return { pid, time, argv };
  const cwd = decodeField(cwdText);
  if (!cwd || !isAbsolutePath(cwd)) return null;
  return { pid, time, argv, cwd };
}
