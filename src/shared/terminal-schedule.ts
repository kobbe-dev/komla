import { z } from 'zod';

import { MAX_DURATION_MS, MINUTE_MS } from './lib/schedule-time';

const duration = z.number().int().min(MINUTE_MS).max(MAX_DURATION_MS);
const calendar = z.strictObject({
  cron: z.string().min(1).max(200),
  timeZone: z.string().min(1).max(100),
});
const id = z.string().uuid();
const revision = z.number().int().positive();
const fields = {
  text: z.string().trim().min(1).max(32000),
  delayMs: duration.optional(),
  at: z.number().int().positive().safe().optional(),
  graceMs: duration.optional(),
  intervalMs: duration.optional(),
  calendar: calendar.optional(),
  pressEnter: z.boolean().optional(),
  skipBusy: z.boolean().optional(),
  startAt: z.number().int().positive().safe().optional(),
  endAt: z.number().int().positive().safe().optional(),
  limit: z.number().int().min(1).max(1000000).optional(),
};
export const terminalScheduleRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), ...fields }),
  z.strictObject({ action: z.literal('edit'), id, revision: revision.optional(), ...fields }),
  z.strictObject({ action: z.literal('list') }),
  ...(['delete', 'pause', 'resume', 'run'] as const).map((action) =>
    z.strictObject({ action: z.literal(action), id, revision: revision.optional() })
  ),
]);
export const terminalScheduleResult = z.strictObject({
  completed: z.array(z.strictObject({ id, at: z.number(), status: z.string() })).optional(),
  reminders: z.array(
    z.strictObject({
      ...fields,
      id,
      revision,
      shell: z.boolean().optional(),
      dueAt: z.number(),
      expiresAt: z.number(),
      paused: z.boolean(),
      runs: z.number(),
      history: z.array(z.strictObject({ at: z.number(), status: z.string() })),
    })
  ),
});
export type TerminalScheduleRequest = z.infer<typeof terminalScheduleRequest>;
export type TerminalScheduleResult = z.infer<typeof terminalScheduleResult>;
export type TerminalReminder = TerminalScheduleResult['reminders'][number];
