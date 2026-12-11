import { randomUUID } from 'crypto';

import { MAX_SECRET_FILE_CONTENTS, secretFileProblem } from '../../../shared/lib/secret-file';
import { UNQUOTABLE_SECRET_VALUE, withDotenvValue } from '../../../shared/lib/secret-request';

import type {
  SecretRequest,
  SecretRequestAnswer,
  SecretRequestAnswerResult,
} from '../../../shared/types/secret-request';

/** What `komla secret ask` asks for, once its workspace is known. */
export interface SecretAsk {
  workspaceId: string;
  /** Sets this variable in the dotenv `file`; without it the value is the whole file. */
  name?: string;
  file: string;
  reason?: string;
  asker?: string;
  /** The Terminal of the agent that asks, which needs input until the request ends. */
  terminalId?: string;
}

/** How a Secret request ended, as the agent hears it. */
export type SecretAskOutcome =
  | { outcome: 'saved'; kept: boolean }
  | { outcome: 'dismissed' }
  | { outcome: 'declined-not-ignored' }
  /** The caller stopped waiting, or the request timed out, before the user answered. */
  | { outcome: 'ended' };

/** Where a workspace's files are, and how to read and write them there. */
export interface SecretRequestDependencies {
  /** Shows the waiting requests in every window. */
  publish(requests: SecretRequest[]): void;
  /** The request waits for the user, so the agent asking from `terminalId` needs input. */
  waiting(request: SecretRequest, terminalId: string | undefined): void;
  /** The request no longer waits: answered, dismissed, or the agent stopped waiting. */
  ended(request: SecretRequest): void;
  /** The SSH host's name when the workspace's files are on one. */
  hostName(workspaceId: string): string | undefined;
  /** Whether the workspace belongs to a project, which can keep the value. */
  hasProject(workspaceId: string): boolean;
  /** Whether Git ignores `file` in the workspace, or undefined when it can't say. */
  gitIgnores(workspaceId: string, file: string): Promise<boolean | undefined>;
  /** The file's contents in the workspace, '' when there is none, or undefined for a link. */
  read(workspaceId: string, file: string): Promise<string | undefined>;
  /** Writes the file in the workspace, readable by the user alone. */
  write(workspaceId: string, file: string, contents: string): Promise<void>;
  /**
   * Has the workspace's project keep the file's contents in a Secret file step that writes it,
   * adding the step when there is none: `update` turns what the step holds now into what it keeps.
   */
  keep(
    workspaceId: string,
    file: string,
    update: (contents: string | undefined) => string
  ): Promise<void>;
}

/** Thrown for an ask Komla can't show, with why. */
export class SecretAskError extends Error {
  constructor(
    readonly code: 'INVALID_SECRET_FILE',
    message: string
  ) {
    super(message);
    this.name = 'SecretAskError';
  }
}

interface Pending {
  request: SecretRequest;
  settle(outcome: SecretAskOutcome): void;
  /** Set while an answer is being written, so a second click doesn't write it twice. */
  answering: boolean;
  /** Set when the agent stopped waiting while an answer was being written. */
  ended: boolean;
  /** Set once an answer is in the file, though keeping it for the project failed. */
  written: boolean;
}

/** Why Komla won't set a variable in a link: it would replace what the link points to. */
function linkProblem(file: string): string {
  return `${file} links to another file, so Komla won’t set a variable in it`;
}

/**
 * The Secret requests waiting for the user. Each shows as a callout in its workspace, and the
 * value the user gives there goes straight from the callout to here, which writes it where the
 * workspace's files are: the agent hears only whether it was written.
 */
export class SecretRequestService {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly dependencies: SecretRequestDependencies) {}

  list(): SecretRequest[] {
    return [...this.pending.values()].map((entry) => entry.request);
  }

  /**
   * Shows the request in its workspace and resolves with what the user did, or with `ended`
   * once `signal` aborts. Rejects, before showing anything, a file outside the workspace.
   */
  async ask(ask: SecretAsk, signal?: AbortSignal): Promise<SecretAskOutcome> {
    const problem = secretFileProblem(ask.file);
    if (problem) throw new SecretAskError('INVALID_SECRET_FILE', problem);
    if (signal?.aborted) return { outcome: 'ended' };
    if (ask.name && (await this.isLink(ask.workspaceId, ask.file))) {
      throw new SecretAskError('INVALID_SECRET_FILE', linkProblem(ask.file));
    }
    const ignored = await this.dependencies.gitIgnores(ask.workspaceId, ask.file);
    if (signal?.aborted) return { outcome: 'ended' };
    const hostName = this.dependencies.hostName(ask.workspaceId);
    const request: SecretRequest = {
      id: randomUUID(),
      workspaceId: ask.workspaceId,
      ...(ask.name ? { name: ask.name } : {}),
      file: ask.file,
      ...(ask.reason ? { reason: ask.reason } : {}),
      ...(ask.asker ? { asker: ask.asker } : {}),
      ...(hostName ? { hostName } : {}),
      ...(ignored === false ? { notIgnored: true as const } : {}),
      canKeep: this.dependencies.hasProject(ask.workspaceId),
    };
    return new Promise((resolve) => {
      const end = (): void => {
        const entry = this.pending.get(request.id);
        // A value being written is told as written or not once it is, so the agent hears the truth.
        if (entry?.answering) entry.ended = true;
        else this.settle(request.id, { outcome: 'ended' });
      };
      signal?.addEventListener('abort', end, { once: true });
      this.pending.set(request.id, {
        request,
        answering: false,
        ended: false,
        written: false,
        settle: (outcome) => {
          signal?.removeEventListener('abort', end);
          resolve(outcome);
        },
      });
      this.published();
      this.dependencies.waiting(request, ask.terminalId);
    });
  }

  /**
   * Writes what the user answered, then tells the agent. A write that fails leaves the request
   * waiting, so the user can try again or dismiss it.
   */
  async answer(id: string, answer: SecretRequestAnswer): Promise<SecretRequestAnswerResult> {
    const entry = this.pending.get(id);
    if (!entry) return { error: 'The agent stopped waiting for this value.' };
    if (entry.answering) return {};
    if (answer.kind === 'dismiss') {
      this.settle(id, { outcome: 'dismissed' });
      return {};
    }
    if (answer.kind === 'decline-not-ignored') {
      this.settle(id, { outcome: 'declined-not-ignored' });
      return {};
    }
    entry.answering = true;
    const { request } = entry;
    const keep = answer.keep && request.canKeep;
    try {
      const contents = request.name
        ? await this.withValue(request.workspaceId, request.file, request.name, answer.value)
        : answer.value;
      if (contents.length > MAX_SECRET_FILE_CONTENTS) {
        throw new Error('The file would hold more than 64 KB');
      }
      await this.dependencies.write(request.workspaceId, request.file, contents);
      entry.written = true;
      if (keep) {
        await this.dependencies.keep(request.workspaceId, request.file, (kept) =>
          request.name
            ? // The value quoted for the workspace's file, so it quotes here too.
              (withDotenvValue(kept ?? '', request.name, answer.value) as string)
            : answer.value
        );
      }
    } catch (error) {
      entry.answering = false;
      if (entry.ended) this.settle(id, { outcome: 'ended' });
      return { error: error instanceof Error ? error.message : String(error) };
    }
    this.settle(id, { outcome: 'saved', kept: keep });
    return {};
  }

  /**
   * Whether the file is a link. A read that fails says no: the answer reads it again, and says
   * then why it can't.
   */
  private async isLink(workspaceId: string, file: string): Promise<boolean> {
    try {
      return (await this.dependencies.read(workspaceId, file)) === undefined;
    } catch {
      return false;
    }
  }

  /** The dotenv file's contents with `name` set to `value`. */
  private async withValue(
    workspaceId: string,
    file: string,
    name: string,
    value: string
  ): Promise<string> {
    const current = await this.dependencies.read(workspaceId, file);
    if (current === undefined) throw new Error(linkProblem(file));
    const contents = withDotenvValue(current, name, value);
    if (contents === undefined) throw new Error(UNQUOTABLE_SECRET_VALUE);
    return contents;
  }

  private settle(id: string, outcome: SecretAskOutcome): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    this.dependencies.ended(entry.request);
    // However it ends, a value in the file was written, and the agent hears so.
    entry.settle(
      entry.written && outcome.outcome !== 'saved' ? { outcome: 'saved', kept: false } : outcome
    );
    this.published();
  }

  private published(): void {
    this.dependencies.publish(this.list());
  }
}
