import { z } from 'zod';

import { idSchema } from './primitives';

export const settingsApprovalResolveArgsSchema = z.tuple([
  idSchema,
  z.enum(['apply', 'always', 'cancel']),
]);
