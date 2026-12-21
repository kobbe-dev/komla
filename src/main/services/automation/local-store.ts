import { existsSync, readFileSync } from 'fs';

import { z } from 'zod';

import { automationTeamSchema } from '../../../shared/ipc/schemas/automation-ipc.schemas';
import { MAX_AUTOMATION_RUNS } from '../../../shared/types/automation';
import { writeFileAtomic } from '../../lib/atomic-write';
import { createLogger } from '../../lib/logger';

import { automationRunSchema, automationScheduleSchema } from './schemas';

import type { Automation, AutomationRun } from '../../../shared/types/automation';

const logger = createLogger('AutomationLocalStore');

const localAutomationSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  prompt: z.string(),
  team: automationTeamSchema.optional(),
  routineId: z.string().optional(),
  projectId: z.string().optional(),
  projectName: z.string().optional(),
  scratch: z.literal(true).optional(),
  folder: z.string().optional(),
  target: z.object({ kind: z.literal('local') }),
  presetId: z.string().optional(),
  launchModeId: z.string().optional(),
  reasoningLevelId: z.string().optional(),
  extraArguments: z.string().optional(),
  startBranch: z.string().optional(),
  agentName: z.string().optional(),
  schedule: automationScheduleSchema,
  enabled: z.boolean(),
  missedRunGraceMinutes: z.number().finite().nonnegative(),
  createdAt: z.number().finite(),
  updatedAt: z.number().finite(),
});

const FILE_VERSION = 2;

const fileSchema = z.object({
  version: z.union([z.literal(1), z.literal(FILE_VERSION)]),
  automations: z.array(z.unknown()),
  runs: z.record(z.string(), z.array(z.unknown())),
});

export interface LocalAutomationState {
  automations: Automation[];
  /** Newest first, per automation id. */
  runs: Record<string, AutomationRun[]>;
  /** Why the file couldn't be read. It isn't written over while this is set. */
  error?: string;
}

/** The automations this computer runs while Komla is open, in one JSON file. */
export class LocalAutomationStore {
  private state: LocalAutomationState | undefined;
  private version = 1;
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  read(): LocalAutomationState {
    this.state ??= this.load();
    return this.state;
  }

  saveAutomation(automation: Automation, expected?: Automation): Promise<void> {
    return this.update((state) => {
      if (expected && state.automations.find((a) => a.id === automation.id) !== expected)
        throw new Error('Automation changed before launch.');
      return {
        ...state,
        automations: [...state.automations.filter((a) => a.id !== automation.id), automation],
      };
    });
  }

  deleteAutomation(id: string): Promise<void> {
    return this.update((state) => {
      const runs = { ...state.runs };
      delete runs[id];
      return { automations: state.automations.filter((a) => a.id !== id), runs };
    });
  }

  async claim(run: AutomationRun, expected: Automation): Promise<AutomationRun | undefined> {
    let existing: AutomationRun | undefined;
    await this.update((state) => {
      // Edits replace the object. A queued claim must still refer to the definition
      // that was checked for this occurrence, even for edits in the same millisecond.
      if (state.automations.find((a) => a.id === run.automationId) !== expected)
        throw new Error('Automation changed before launch.');
      if (run.trigger === 'schedule')
        existing = state.runs[run.automationId]?.find(
          (r) => r.trigger === 'schedule' && r.scheduledFor === run.scheduledFor
        );
      return existing ? state : this.withRun(state, run);
    });
    return existing;
  }

  addRun(run: AutomationRun): Promise<void> {
    return this.update((state) => this.withRun(state, run));
  }

  private withRun(state: LocalAutomationState, run: AutomationRun): LocalAutomationState {
    if (!state.automations.some((a) => a.id === run.automationId)) return state;
    const all = [...(state.runs[run.automationId] ?? [])];
    const index = all.findIndex((r) => r.id === run.id);
    if (index < 0) all.unshift(run);
    else all[index] = run;
    const watermark = all.find((r) => r.trigger === 'schedule' && r.scheduledFor !== undefined);
    const runs = all.filter(
      (r, i) => i < MAX_AUTOMATION_RUNS || r === watermark || r.status === 'pending'
    );
    return { ...state, runs: { ...state.runs, [run.automationId]: runs } };
  }

  // Serialize the read/modify/write, publishing a claim only after the rename succeeds.
  private update(change: (state: LocalAutomationState) => LocalAutomationState): Promise<void> {
    const write = this.writes.then(async () => {
      const state = this.read();
      if (state.error) throw new Error(state.error);
      const next = change(state);
      if (next === state) return;
      const version = next.automations.some((a) => a.team) ? FILE_VERSION : this.version;
      await writeFileAtomic(this.path, JSON.stringify({ version, ...next }, null, 2) + '\n');
      this.version = version;
      this.state = next;
    });
    this.writes = write.catch(() => undefined);
    return write;
  }

  private load(): LocalAutomationState {
    if (!existsSync(this.path)) return { automations: [], runs: {} };
    try {
      const content: unknown = JSON.parse(readFileSync(this.path, 'utf8'));
      const version =
        typeof content === 'object' && content !== null && 'version' in content
          ? content.version
          : undefined;
      if (typeof version === 'number' && version > FILE_VERSION) {
        return {
          automations: [],
          runs: {},
          error:
            'A newer version of Komla saved the automations on this computer. Update Komla to run or change them.',
        };
      }
      const file = fileSchema.parse(content);
      this.version = file.version;
      const automations = file.automations.flatMap((candidate) => {
        if (
          file.version === 2 ||
          (candidate && typeof candidate === 'object' && 'team' in candidate)
        )
          return [localAutomationSchema.strict().parse(candidate)];
        const parsed = localAutomationSchema.safeParse(candidate);
        return parsed.success ? [parsed.data] : [];
      });
      const runs: Record<string, AutomationRun[]> = {};
      for (const [id, candidates] of Object.entries(file.runs)) {
        runs[id] = candidates.flatMap((candidate) => {
          const parsed = automationRunSchema.safeParse(candidate);
          if (!parsed.success) {
            if (file.version === 2) throw parsed.error;
            return [];
          }
          const run = parsed.data;
          if (run.status === 'pending') {
            run.status = 'unknown';
            run.message = 'Launch interrupted. Check the workspace before starting another run.';
            for (const row of run.agents ?? [])
              if (row.status === 'pending') row.status = 'unknown';
          }
          return [run];
        });
      }
      return { automations, runs };
    } catch (error) {
      logger.warn('Could not read automations; leaving the file as it is', {
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        automations: [],
        runs: {},
        error: `Couldn't read ${this.path}. Fix or remove that file to save automations on this computer.`,
      };
    }
  }
}
