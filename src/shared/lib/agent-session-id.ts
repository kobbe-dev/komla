/**
 * Whether `id` is a session id as Claude Code and Codex make them, a UUID: one a shell takes as a
 * single word and a CLI can't read as an option.
 */
export function isAgentSessionId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}
