import { z } from 'zod';

import { automationExtraArgumentsError, automationFolderError } from '../../types/automation';

import { BRANCH_NAME_PATTERN, idSchema, nonEmptyStringSchema } from './primitives';

const automationTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local') }).strict(),
  z.object({ kind: z.literal('ssh'), hostId: idSchema }).strict(),
]);

// Checked again when saving; here so a preview and a save refuse the same input.
const extraArgumentsSchema = z.string().superRefine((value, context) => {
  const error = automationExtraArgumentsError(value);
  if (error) context.addIssue({ code: 'custom', message: error });
});

const identity = z.strictObject({ id: idSchema, name: z.string().trim().min(1).max(100) });
export const automationTeamSchema = z
  .strictObject({
    primary: identity,
    additional: z
      .array(
        identity.extend({
          prompt: z.string().trim().min(1).max(32_000),
          presetId: idSchema.optional(),
          launchModeId: idSchema.optional(),
          reasoningLevelId: idSchema.optional(),
          extraArguments: extraArgumentsSchema.optional(),
        })
      )
      .min(1)
      .max(255),
  })
  .refine(({ primary, additional }) => {
    const rows = [primary, ...additional];
    return (
      new Set(rows.map((r) => r.id)).size === rows.length &&
      new Set(rows.map((r) => r.name.toLowerCase())).size === rows.length
    );
  }, 'Give each agent a unique name and ID.');

const saveAutomationSchema = z
  .object({
    id: idSchema.optional(),
    revision: z.number().int().positive().optional(),
    team: automationTeamSchema.nullable().optional(),
    routineId: idSchema.nullable().optional(),
    previousTarget: automationTargetSchema.optional(),
    name: z.string().max(200),
    prompt: z.string().max(32_000),
    projectId: idSchema.optional(),
    scratch: z.literal(true).optional(),
    folder: z.string().max(4096).optional(),
    target: automationTargetSchema,
    presetId: idSchema.optional(),
    launchModeId: idSchema.optional(),
    reasoningLevelId: idSchema.optional(),
    extraArguments: extraArgumentsSchema.optional(),
    startBranch: z
      .string()
      .max(1024)
      .regex(BRANCH_NAME_PATTERN, 'must be a branch name')
      .optional(),
    schedule: z
      .object({ cron: nonEmptyStringSchema.max(256), timeZone: nonEmptyStringSchema.max(64) })
      .strict(),
    enabled: z.boolean(),
    missedRunGraceMinutes: z
      .number()
      .int()
      .min(0)
      .max(7 * 24 * 60),
  })
  .strict()
  // Runs start in a project, a new Scratch workspace or a folder; only a project has branches.
  .refine(
    (params) =>
      [!!params.projectId, !!params.scratch, params.folder !== undefined].filter(Boolean).length ===
      1,
    { message: 'needs one of a project, scratch or a folder', path: ['projectId'] }
  )
  .refine((params) => !!params.projectId || params.startBranch === undefined, {
    message: 'only a project has a branch to start from',
    path: ['startBranch'],
  })
  .superRefine((params, context) => {
    const error =
      params.folder !== undefined && automationFolderError(params.folder, params.target);
    if (error) context.addIssue({ code: 'custom', message: error, path: ['folder'] });
  });

export const automationListArgsSchema = z.tuple([
  z.object({ readHosts: z.enum(['all', 'in-use']).optional() }).strict(),
]);
export const automationSaveArgsSchema = z.tuple([saveAutomationSchema]);
export const automationSetEnabledArgsSchema = z.tuple([
  automationTargetSchema,
  idSchema,
  z.boolean(),
]);
export const automationDeleteArgsSchema = z.tuple([automationTargetSchema, idSchema]);
export const automationRunNowArgsSchema = z.tuple([automationTargetSchema, idSchema]);
export const automationPreviewCommandArgsSchema = z.tuple([
  z
    .object({
      target: automationTargetSchema,
      presetId: idSchema.optional(),
      launchModeId: idSchema.optional(),
      reasoningLevelId: idSchema.optional(),
      extraArguments: extraArgumentsSchema.optional(),
    })
    .strict(),
]);
