import { Agent } from "undici";
import { boundToolResponse } from "./bounded-response";
import { CONNECTOR_TOKEN, toolGatewayEnabled, type Connector } from "./tool-gateway-config";

// Shorter than the 5 s discovery limit, so a hanging endpoint is reported as a credential failure.
const REFRESH_TIMEOUT_MS = 4_000;
const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024;
const RENEW_BEFORE_EXPIRY_MS = 60_000;
const REMEMBERED_TOKENS = 16;

// A direct dispatcher keeps connector traffic on loopback even with an ambient HTTP proxy.
export const loopbackDispatcher = new Agent({ connect: { timeout: REFRESH_TIMEOUT_MS } });

/** Fixed error without response text, address or credential. */
export class ConnectorCredentialError extends Error {
  constructor() {
    super("connector_credentials_failed");
  }
}

export interface ConnectorCredentials {
  /** Bearer token for the connector, renewed ahead of its expiry. */
  bearer(signal: AbortSignal): Promise<string>;
  /** False for a static bearer, which has no replacement after a 401. */
  renewable: boolean;
  /** Replacement for a bearer the connector refused. */
  replace(refused: string, signal: AbortSignal): Promise<string>;
  /** Every value that must never leave the gateway. */
  secrets(): string[];
}

/** One caller giving up must not cancel the renewal other callers share. */
function waitFor<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function createConnectorCredentials(connector: Connector): ConnectorCredentials {
  const { token: stored, oauthRefresh } = connector;
  if (!oauthRefresh) {
    return {
      renewable: false,
      bearer: async () => stored,
      replace: async () => { throw new ConnectorCredentialError(); },
      secrets: () => [stored],
    };
  }

  let current: { token: string; renewAt: number } | undefined;
  // Replaced tokens may still be valid at the connector, so they stay redacted too.
  let issued: string[] = [];
  let renewal: Promise<string> | undefined;

  async function requestToken(): Promise<string> {
    try {
      if (!toolGatewayEnabled()) throw new ConnectorCredentialError();
      const requestedAt = Date.now();
      const options = {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "refresh_token", client_id: oauthRefresh!.clientId, refresh_token: stored,
        }).toString(),
        signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
        redirect: "error" as const, cache: "no-store" as const, dispatcher: loopbackDispatcher,
      };
      const response = await fetch(oauthRefresh!.tokenUrl, options);
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new ConnectorCredentialError();
      }
      const grant = await boundToolResponse(response, MAX_TOKEN_RESPONSE_BYTES).json();
      const { access_token: token, token_type: type, expires_in: seconds, refresh_token: returned } = grant ?? {};
      // The credential file is read-only for Lumi, so a rotating refresh token cannot be supported.
      if (returned !== undefined && returned !== stored) throw new ConnectorCredentialError();
      if (typeof token !== "string" || token.length > 4096 || !CONNECTOR_TOKEN.test(token) || token === stored ||
          typeof type !== "string" || type.toLowerCase() !== "bearer" ||
          typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
        throw new ConnectorCredentialError();
      }
      const lifetime = seconds * 1000;
      issued = [...issued, token].slice(-REMEMBERED_TOKENS);
      current = { token, renewAt: requestedAt + lifetime - Math.min(RENEW_BEFORE_EXPIRY_MS, lifetime / 2) };
      return token;
    } catch {
      throw new ConnectorCredentialError();
    }
  }

  function renew(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    renewal ??= requestToken().finally(() => { renewal = undefined; });
    return waitFor(renewal, signal);
  }

  return {
    renewable: true,
    async bearer(signal) {
      return current && Date.now() < current.renewAt ? current.token : renew(signal);
    },
    async replace(refused, signal) {
      // A concurrent request may have renewed the refused token already.
      return current && current.token !== refused ? current.token : renew(signal);
    },
    secrets: () => [stored, ...issued],
  };
}
