import { z } from 'zod';

import { idSchema, safeStringSchema } from './primitives';

export const terminalInputReportSchema = z.strictObject({
  terminalTarget: z.boolean(),
  rendererKey: z.boolean(),
  xtermData: z.boolean(),
  inputSent: z.boolean(),
});
export const terminalInputReportArgsSchema = z.tuple([z.number().int(), terminalInputReportSchema]);
export const ptyInputArgsSchema = z.tuple([idSchema, safeStringSchema]);
export const terminalSetFocusArgsSchema = z.tuple([idSchema, z.boolean()]);
export const terminalClaimSizeArgsSchema = z.tuple([idSchema]);
export const ptyResizeArgsSchema = z.tuple([
  idSchema,
  z.number().int().min(1).max(2000),
  z.number().int().min(1).max(2000),
]);
export const ptyGetBufferArgsSchema = z.tuple([idSchema]);
export const ptyAckArgsSchema = z.tuple([idSchema, z.number().int().positive()]);
