import { z } from 'zod';

import { MAX_SECRET_FILE_CONTENTS } from '../../lib/secret-file';

import { idSchema } from './primitives';

const secretRequestAnswerSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('save'),
    value: z.string().min(1).max(MAX_SECRET_FILE_CONTENTS),
    keep: z.boolean(),
  }),
  z.object({ kind: z.literal('dismiss') }),
  z.object({ kind: z.literal('decline-not-ignored') }),
]);

export const secretRequestAnswerArgsSchema = z.tuple([idSchema, secretRequestAnswerSchema]);
