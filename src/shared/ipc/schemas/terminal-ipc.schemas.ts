import { z } from 'zod';

import { idSchema, safeStringSchema } from './primitives';

export const terminalInputReportSchema = z.strictObject({
  terminalTarget: z.boolean(),
  rendererKey: z.boolean(),
  xtermData: z.boolean(),
  inputSent: z.boolean(),
});
export const terminalInputReportArgsSchema = z.tuple([z.number().int(), terminalInputReportSchema]);
// xterm's default mouse protocol sends ESC [ M and three single-byte values.
const mouseReport = z
  .string()
  .length(6)
  .startsWith('\x1b[M')
  .refine((report) =>
    [...report.slice(3)].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) <= 255)
  );
export const ptyInputArgsSchema = z.tuple([
  idSchema,
  z.union([safeStringSchema, z.strictObject({ mouseReport })]),
]);
export const terminalSetFocusArgsSchema = z.tuple([idSchema, z.boolean()]);
export const terminalClaimSizeArgsSchema = z.tuple([idSchema]);
export const ptyResizeArgsSchema = z.tuple([
  idSchema,
  z.number().int().min(1).max(2000),
  z.number().int().min(1).max(2000),
]);
export const ptyGetBufferArgsSchema = z.tuple([idSchema]);
export const ptyAckArgsSchema = z.tuple([idSchema, z.number().int().positive()]);
