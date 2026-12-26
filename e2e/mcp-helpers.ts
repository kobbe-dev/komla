export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number | string;
  result?: unknown;
  error?: { code: number; message: string };
}

/**
 * Calls Komla's stateless MCP JSON-RPC endpoint (`POST /api/v1/mcp`) and parses the first
 * SSE `data:` payload as a JSON-RPC response.
 */
export async function mcpCall(
  port: number,
  call: { id: number; method: string; params?: unknown },
  signal?: AbortSignal
): Promise<JsonRpcResponse> {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/mcp`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', ...call }),
  });

  if (!response.ok) {
    throw new Error(`MCP request failed ${response.status}: ${await response.text()}`);
  }

  const text = await response.text();
  for (const line of text.split('\n')) {
    if (line.startsWith('data:')) {
      const payload = line.slice(5).trim();
      if (payload) return JSON.parse(payload) as JsonRpcResponse;
    }
  }
  throw new Error(`MCP response had no data line. Body: ${text}`);
}
