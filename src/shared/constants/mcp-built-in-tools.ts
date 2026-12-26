import {
  AGENT_CAPABILITIES,
  getAgentCapabilityForMcpTool,
  isAgentCapabilityEnabled,
  type AgentCapabilityConfig,
  type AgentCapabilityMcpTool,
} from './agent-capabilities';

export const MCP_BUILT_IN_TOOLS = AGENT_CAPABILITIES.flatMap((capability) =>
  'mcpTool' in capability
    ? [
        {
          name: capability.mcpTool,
          description: capability.description,
        },
      ]
    : []
);

export type McpBuiltInToolName = AgentCapabilityMcpTool;

export function isMcpToolEnabled(name: McpBuiltInToolName, config: AgentCapabilityConfig): boolean {
  const capability = getAgentCapabilityForMcpTool(name);
  return capability ? isAgentCapabilityEnabled(capability.id, config) : false;
}
