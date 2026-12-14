import { z } from 'zod';

import { idSchema } from './primitives';

export const clipboardImportImageArgsSchema = z.tuple([
  idSchema,
  z.enum(['workspace', 'local-copy']).optional(),
]);

export const clipboardRunCommandArgsSchema = z.tuple([z.enum(['cut', 'copy', 'paste'])]);

export const agentUsageRefreshArgsSchema = z.tuple([
  z
    .object({
      sources: z
        .array(z.enum(['claude-code', 'codex', 'antigravity']))
        .min(1)
        .max(3),
      force: z.boolean().optional(),
    })
    .strict(),
]);

// The SSH hosts to read besides this computer.
export const resourceUsageArgsSchema = z.tuple([
  idSchema.nullable(),
  z
    .object({
      prompt: z.boolean().optional(),
      maxAgeMs: z.number().int().min(0).max(60_000).optional(),
    })
    .strict()
    .optional(),
]);

export const announcementsDismissArgsSchema = z.tuple([idSchema]);

// Copied exactly as given, including whitespace, or nothing at all.
export const clipboardWriteTextArgsSchema = z.tuple([z.string()]);

// ~33 MiB decoded PNG cap: accommodates canvas-re-encoded images while bounding main-process allocation.
export const MAX_CLIPBOARD_IMAGE_BASE64_LENGTH = 44 * 1024 * 1024;

// Base64-encoded PNG bytes to place on the system clipboard.
export const clipboardWriteImageArgsSchema = z.tuple([
  z.string().min(1).max(MAX_CLIPBOARD_IMAGE_BASE64_LENGTH),
]);
