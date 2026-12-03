/** Agents whose plan usage limits Komla reads and shows. */
export type AgentUsageSource = 'claude-code' | 'codex' | 'antigravity';

/** One limit of an agent's plan, such as Claude's five-hour or weekly limit. */
export interface AgentUsageWindow {
  /** As the popover names it: "5-hour limit", "Weekly limit", "Weekly Opus limit". Unique. */
  name: string;
  /** As the bar names it: "5h", "wk". Null for a limit only the popover lists. */
  short: string | null;
  /** Share of the limit used, from 0 to 100. */
  usedPercent: number;
  /** When the limit resets, in epoch milliseconds, when the provider said. */
  resetsAt: number | null;
  /**
   * The models the limit covers, for a plan that limits groups of models apart, such as
   * Antigravity's "Gemini" and "Claude and GPT". The bar shows the group closest to a limit.
   */
  group?: string;
}

/**
 * Why the latest read failed: the agent isn't signed in with a plan on this computer, Komla can't
 * find the agent's command (for an agent whose usage it reads through it), its sign-in
 * expired and it renews it on its next run, the provider said its usage was read too often for
 * now, or the provider couldn't be reached or answered with something Komla can't read.
 */
export type AgentUsageProblem =
  | 'signed-out'
  | 'not-installed'
  | 'expired'
  | 'rate-limited'
  | 'unavailable';

/** An agent's plan usage, as of the latest read that worked. */
export interface AgentUsageReading {
  source: AgentUsageSource;
  /** Shortest first, so the five-hour limit comes before the weekly. */
  windows: AgentUsageWindow[];
  /** The plan, such as "max" or "plus", when the provider said. */
  plan: string | null;
  /** The signed-in account's email, when known. */
  account: string | null;
  /** When the windows were read, in epoch milliseconds; 0 when no read has worked yet. */
  readAt: number;
  /** Set while reads fail; the windows are then the last ones that worked. */
  problem: AgentUsageProblem | null;
  /** While rate limited, when the provider may be asked again, in epoch milliseconds. */
  retryAt: number | null;
}

/** Each agent read so far. */
export type AgentUsage = Partial<Record<AgentUsageSource, AgentUsageReading>>;
