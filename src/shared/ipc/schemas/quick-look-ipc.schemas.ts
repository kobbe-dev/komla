import { z } from 'zod';

import { viewerFileSourceSchema } from './git-ipc.schemas';
import { idSchema, untrimmedSafePathSchema } from './primitives';

const quickLookWindowItemSchema = z
  .object({
    path: untrimmedSafePathSchema,
    terminalId: idSchema.nullable(),
    source: viewerFileSourceSchema,
    hostPath: untrimmedSafePathSchema.optional(),
    lineNumber: z.number().int().positive().max(10_000_000).optional(),
    correctedFrom: untrimmedSafePathSchema.optional(),
  })
  .strip()
  .refine((item) => item.source.kind === 'workspace' || item.terminalId !== null, {
    message: 'A terminal file needs its terminal',
    path: ['terminalId'],
  });

const quickLookThemeSchema = z
  .object({
    className: z.string().max(1_000),
    style: z.string().max(50_000),
  })
  .strip();

export const quickLookPopOutArgsSchema = z.tuple([
  z
    .object({
      workspaceId: idSchema,
      item: quickLookWindowItemSchema,
      onSshHost: z.boolean(),
      viewMode: z.enum(['preview', 'source']),
      theme: quickLookThemeSchema,
    })
    .strip(),
]);
