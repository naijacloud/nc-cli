/**
 * The MCP server, hosted (TGL-3202).
 *
 * NaijaCloud's API serves this at https://mcp.naijacloud.com/mcp so that people
 * can add NaijaCloud to Claude, Cursor or VS Code by URL and sign in with their
 * browser, with nothing to install. It is the same server `naijacloud mcp` runs
 * on stdio, built by the same `createServer`, so a tool behaves the same way
 * whichever way it is reached. The differences:
 *
 *  - Each HTTP request is one MCP exchange (stateless Streamable HTTP, JSON
 *    responses). Nothing is kept between requests, so any copy of the API can
 *    answer any request.
 *  - The tools call the API on behalf of the request's caller (see
 *    api/request-scope.ts), never with a credential of the host's.
 *  - Tools that read local files are left out.
 *
 * The host authenticates the caller before calling this; it is handed a token
 * it has already checked, and the API checks it again on every call.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

import { runInRequestScope } from "../api/request-scope.js";
import type { RequestScope } from "../api/request-scope.js";
import { CLIENT_HEADER, CLIENT_VERSION } from "../api/transport.js";
import { createServer, LOCAL_ONLY_TOOLS } from "./server.js";

export type { RequestScope } from "../api/request-scope.js";
export { LOCAL_ONLY_TOOLS, CLIENT_VERSION };

/**
 * Answers one MCP request.
 *
 * `body` is the request's JSON body when the host has already parsed it (as
 * Express does); pass undefined to let the transport read the stream itself.
 */
export async function handleRemoteMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  body: unknown,
  scope: RequestScope,
): Promise<void> {
  const server = createServer({ remote: true });
  // No sessionIdGenerator: stateless, one exchange per request.
  const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  // The SDK's transport declares `onclose?: () => void`, which this package's
  // exactOptionalPropertyTypes reads as not assignable to its own interface.
  await server.connect(transport as unknown as Transport);
  await runInRequestScope(
    {
      userAgent: `naijacloud-mcp-remote/${CLIENT_VERSION}`,
      ...scope,
      headers: { [CLIENT_HEADER]: `njc-mcp-remote/${CLIENT_VERSION}`, ...scope.headers },
    },
    () => transport.handleRequest(req, res, body),
  );
}
