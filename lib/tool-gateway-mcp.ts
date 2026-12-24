import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { boundToolResponse } from "./bounded-response";
import { toolGatewayEnabled, type Connector } from "./tool-gateway-config";
import { loopbackDispatcher, type ConnectorCredentials } from "./tool-gateway-credentials";

const CONNECT_TIMEOUT_MS = 5_000;
const CALL_TIMEOUT_MS = 8_000;
const MAX_WIRE_BYTES = 1024 * 1024;
const MAX_LIST_PAGES = 8;

export function createMcpConnection(
  connector: Connector, credentials: ConnectorCredentials, requestSignal: AbortSignal,
) {
  // One renewal after a 401 per operation (discovery or a tool call). Session cleanup gets none.
  let mayReplaceToken = false;
  const client = new Client({ name: "lumi-tool-gateway", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(connector.url, {
    reconnectionOptions: {
      maxRetries: 0, initialReconnectionDelay: 100, maxReconnectionDelay: 100,
      reconnectionDelayGrowFactor: 1,
    },
    fetch: async (target, init) => {
      if (!toolGatewayEnabled() || String(target) !== connector.url.href) {
        throw new Error("connector_destination_rejected");
      }
      requestSignal.throwIfAborted();
      // The independent server event stream is optional. Only responses to our requests are needed.
      if (init?.method === "GET") return new Response(null, { status: 405 });
      const timeout = init?.method === "DELETE" ? 200 : CALL_TIMEOUT_MS;
      const signals = [requestSignal, AbortSignal.timeout(timeout)];
      if (init?.signal) signals.push(init.signal);
      const signal = AbortSignal.any(signals);
      const send = (token: string) => {
        const headers = new Headers(init?.headers);
        headers.set("authorization", "Bearer " + token);
        const options = {
          ...init, headers, signal, redirect: "error" as const, cache: "no-store" as const,
          dispatcher: loopbackDispatcher,
        };
        return fetch(connector.url, options);
      };
      const token = await credentials.bearer(signal);
      let response = await send(token);
      if (response.status === 401 && credentials.renewable && mayReplaceToken) {
        mayReplaceToken = false;
        await response.body?.cancel();
        response = await send(await credentials.replace(token, signal));
      }
      return boundToolResponse(response, MAX_WIRE_BYTES);
    },
  });

  return {
    async list() {
      mayReplaceToken = true;
      const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(CONNECT_TIMEOUT_MS)]);
      await client.connect(transport, { signal, timeout: CONNECT_TIMEOUT_MS });
      const available = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        // Use the SDK protocol API without compiling connector-supplied output schemas.
        const result = await client.request(
          { method: "tools/list", params: cursor === undefined ? {} : { cursor } },
          ListToolsResultSchema, { signal, timeout: CONNECT_TIMEOUT_MS },
        );
        for (const tool of result.tools) available.add(tool.name);
        cursor = result.nextCursor;
        if (cursor === undefined) return available;
      }
      throw new Error("connector_discovery_limit");
    },
    async call(name: string, args: Record<string, unknown>) {
      mayReplaceToken = true;
      const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(CALL_TIMEOUT_MS)]);
      return client.request(
        { method: "tools/call", params: { name, arguments: args } },
        CallToolResultSchema, { signal, timeout: CALL_TIMEOUT_MS },
      );
    },
    async close() {
      mayReplaceToken = false;
      try {
        await transport.terminateSession();
      } catch {
        // Session cleanup is best effort. Never emit transport errors.
      } finally {
        await client.close();
      }
    },
  };
}
