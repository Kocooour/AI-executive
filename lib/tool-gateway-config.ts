import { constants, closeSync, fstatSync, openSync, readSync } from "node:fs";
import Ajv, { type AnySchemaObject, type ValidateFunction } from "ajv";

export const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
export const CONNECTOR_TOKEN = /^[a-zA-Z0-9._~+/-]{16,}={0,}$/;

export interface ProposalTool {
  name: `${string}.propose`;
  argumentsSchema: AnySchemaObject;
}

export interface ToolProposal {
  name: ProposalTool["name"];
  arguments: Record<string, unknown>;
}

interface ToolConfig {
  name: string;
  permission: "read" | "write";
  argumentsSchema: AnySchemaObject;
  maxResultBytes: number;
  description?: string;
  resultFields?: string[];
  namedBy?: Record<string, Record<string, string[] | { all: string[][]; none?: string[] }>>;
}

interface ConnectorConfig {
  id: string;
  url: string;
  tokenFile: string;
  oauthRefresh?: { tokenUrl: string; clientId: string };
  enabled: boolean;
  dailyLimit: number;
  offerWhen?: string[];
  tools: ToolConfig[];
}

export interface RegisteredTool {
  name: string;
  /** Operator-written text for the model. Never taken from the MCP server. */
  description?: string;
  modelName: string;
  argumentsSchema: AnySchemaObject;
  validate: ValidateFunction;
}

/** The message has a word of every pattern in `all` and no word of `none`. */
interface ArgumentName { all: RegExp[]; none?: RegExp }

export interface ConnectorTool extends RegisteredTool {
  mcpName: string;
  connectorId: string;
  maxResultBytes: number;
  /** Object keys kept in JSON results at every level. Without it results stay whole. */
  resultFields?: ReadonlySet<string>;
  /** For an argument and its value, how the user's message must name it. */
  namedBy?: ReadonlyMap<string, ReadonlyMap<string, ArgumentName>>;
}

export interface Connector {
  id: string;
  url: URL;
  /** Contents of tokenFile: a static bearer or, with oauthRefresh, a non-rotating refresh token. */
  token: string;
  oauthRefresh?: { tokenUrl: URL; clientId: string };
  dailyLimit: number;
  /** Offered only when a question matches. Without it the connector is always offered. */
  offerWhen?: RegExp;
  /** Its tools change something. Such a connector has no read tools, so it has a token of its own. */
  writes: boolean;
  tools: ConnectorTool[];
}

const words = {
  type: "array", minItems: 1, maxItems: 64, uniqueItems: true,
  items: { type: "string", maxLength: 40, pattern: "^[\\p{L}\\p{N}]+(?: [\\p{L}\\p{N}]+)*\\*?$" },
};
const argumentName = {
  anyOf: [words, {
    type: "object", additionalProperties: false, required: ["all"],
    properties: { all: { type: "array", minItems: 1, maxItems: 8, items: words }, none: words },
  }],
};
const ajv = new Ajv({ ownProperties: true });
const validateConfig = ajv.compile({
  type: "object",
  additionalProperties: false,
  required: ["connectors"],
  properties: {
    connectors: {
      type: "array", maxItems: 16,
      items: {
        type: "object", additionalProperties: false,
        required: ["id", "url", "tokenFile", "enabled", "dailyLimit", "tools"],
        properties: {
          id: { type: "string", pattern: "^[a-z][a-z0-9_-]{0,20}$" },
          url: { type: "string", maxLength: 2048 },
          tokenFile: { type: "string", minLength: 1, maxLength: 4096 },
          oauthRefresh: {
            type: "object", additionalProperties: false,
            required: ["tokenUrl", "clientId"],
            properties: {
              tokenUrl: { type: "string", maxLength: 2048 },
              clientId: { type: "string", pattern: "^[\\x21-\\x7e]{1,256}$" },
            },
          },
          enabled: { type: "boolean" },
          dailyLimit: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
          offerWhen: words,
          tools: {
            type: "array", maxItems: 64,
            items: {
              type: "object", additionalProperties: false,
              required: ["name", "permission", "argumentsSchema", "maxResultBytes"],
              properties: {
                name: { type: "string", maxLength: 63 },
                permission: { enum: ["read", "write"] },
                argumentsSchema: { type: "object" },
                maxResultBytes: { type: "integer", minimum: 1, maximum: 65_536 },
                description: { type: "string", pattern: "^[^\\p{Cc}\\p{Cf}]{1,500}$" },
                resultFields: {
                  type: "array", minItems: 1, maxItems: 64, uniqueItems: true,
                  items: { type: "string", minLength: 1, maxLength: 64 },
                },
                namedBy: {
                  type: "object", minProperties: 1,
                  additionalProperties: { type: "object", minProperties: 1, additionalProperties: argumentName },
                },
              },
            },
          },
        },
      },
    },
  },
});

function invalidConfiguration(): never {
  throw new Error("invalid_tool_gateway_configuration");
}

function readBoundedFile(file: string, limit: number): string {
  const descriptor = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!fstatSync(descriptor).isFile()) invalidConfiguration();
    const buffer = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(descriptor, buffer, offset, buffer.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    if (offset > limit) invalidConfiguration();
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, offset));
  } finally {
    closeSync(descriptor);
  }
}

function loopbackUrl(input: string): URL {
  // Check the literal authority before URL normalization (including empty userinfo).
  if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:[/?]|$)/.test(input) ||
      /[\s\p{Cc}\\#]/u.test(input)) invalidConfiguration();
  const url = new URL(input);
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username || url.password || url.port === "0") invalidConfiguration();
  return url;
}

/** Case and diacritics do not decide, people often leave them out. */
function plainText(text: string): string {
  return text.normalize("NFD").replace(/[\p{M}\p{Cf}]/gu, "").toLowerCase();
}

/** Whole words, or words starting with the term when it ends with "*". */
function wordPattern(terms: readonly string[]): RegExp {
  const patterns = terms.map(term => plainText(term).replaceAll(" ", "\\s+").replace("*", "[\\p{L}\\p{N}]*"));
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${patterns.join("|")})(?![\\p{L}\\p{N}])`, "u");
}

export function offersConnector(connector: Connector, questions: readonly string[]): boolean {
  const { offerWhen } = connector;
  // An action needs its own request: an earlier question never makes it available again.
  const relevant = connector.writes ? questions.slice(-1) : questions;
  return !offerWhen || relevant.some(question => offerWhen.test(plainText(question)));
}

const CLAUSE_END = /[,;.!?&+\n–—]+|(?<![\p{L}\p{N}])(?:a|i|ale|pak|potom|nebo)(?![\p{L}\p{N}])/u;

/** "…, ne na půdě", "kromě půdy", "nezhasínej na půdě". "Nezapomeň …" and "Nemůžeš …?" still ask for it. */
const EXCLUDES = /(?<![\p{L}\p{N}])(?:ne|nikoliv?|krome|mimo|bez|misto|nech(?:ej|te|ejte)?|ne\p{L}+[eu]j(?:te)?)(?![\p{L}\p{N}])/u;

/** "Přepni to v kůlně a na půdě." has two parts, each may be a request of its own. */
export function messageParts(question: string): string[] {
  return plainText(question).split(CLAUSE_END).map(part => part.trim()).filter(Boolean);
}

/**
 * The model replaces a name it does not know with a similar one from the list. The message itself decides.
 * Several arguments must be named together, so that two requests in one message cannot be mixed up.
 */
export function namesArguments(
  { offerWhen }: Pick<Connector, "offerWhen">, tool: ConnectorTool, args: Record<string, unknown>, question: string,
): boolean {
  const text = plainText(question);
  const named = Array.from(tool.namedBy ?? [], ([argument, values]) =>
    ({ names: Array.from(values.values()), wanted: values.get(String(args[argument])) }));
  const matches = (part: string, { all }: ArgumentName) => all.every(word => word.test(part));
  // A word of a narrower or a different target counts wherever it stands: "Přepni to v kůlně, jen lampu."
  if (named.some(({ wanted }) => !wanted || wanted.none?.test(text))) return false;
  const parts = messageParts(question);
  const excludes = (part: string) => EXCLUDES.test(part);
  if (named.length < 2) {
    const asked = parts.some(excludes) ? parts.filter(part => !excludes(part)).join(", ") : text;
    return named.every(({ wanted }) => matches(asked, wanted!));
  }

  const everywhere = (pattern: RegExp) => new RegExp(pattern.source, "gu");
  const mentions = (part: string, names: readonly ArgumentName[]) => names.some(name => matches(part, name));
  const without = (part: string, { all }: ArgumentName) => all.reduce((rest, word) => rest.replace(everywhere(word), " "), part);
  const requests = (part: string) => offerWhen ? new Set(part.match(everywhere(offerWhen))).size : 0;
  // Without punctuation or a conjunction, two requests in one part cannot be told apart.
  const mixed = (part: string) => excludes(part) || requests(part) > 1 ||
    named.filter(({ names, wanted }) => mentions(without(part, wanted!), names)).length > 1;
  return parts.some((part, index) => !mixed(part) && named.every(({ names, wanted }) => {
    if (mentions(part, names)) return matches(part, wanted!);
    // "… a na půdě" only continues a request next to it. Between two different ones it is unclear which.
    if (requests(part)) return false;
    const neighbours = [parts.slice(0, index).reverse(), parts.slice(index + 1)]
      .flatMap(side => side.find(part => excludes(part) || requests(part)) ?? [])
      .filter(neighbour => excludes(neighbour) || mentions(neighbour, names));
    return neighbours.length > 0 && neighbours.every(neighbour => matches(neighbour, wanted!) && !mixed(neighbour));
  }));
}

/** A listed argument must be required and every value needs its words, so that nothing slips through unchecked. */
function namedByPatterns({ namedBy, permission, argumentsSchema }: ToolConfig): ConnectorTool["namedBy"] {
  if (!namedBy) return undefined;
  if (permission !== "write") invalidConfiguration();
  return new Map(Object.entries(namedBy).map(([argument, values]) => {
    const allowed: unknown = argumentsSchema.properties?.[argument]?.enum;
    const named = Object.keys(values);
    if (!argumentsSchema.required?.includes(argument) || !Array.isArray(allowed) || allowed.length !== named.length || !allowed.every(value => named.includes(value))) invalidConfiguration();
    return [argument, new Map(Object.entries(values).map(([value, name]) => {
      const { all, none } = Array.isArray(name) ? { all: [name], none: undefined } : name;
      return [value, { all: all.map(wordPattern), none: none && wordPattern(none) }];
    }))];
  }));
}

export function registerTool(name: string, argumentsSchema: AnySchemaObject): RegisteredTool {
  const parts = name.split(".");
  const modelName = parts.join("__");
  if (parts.length !== 2 || !parts.every(part => TOOL_NAME.test(part)) ||
      !TOOL_NAME.test(modelName) || argumentsSchema?.type !== "object") invalidConfiguration();
  // Each operator-owned schema has an isolated registry. No remote schema loading.
  const schema = JSON.parse(JSON.stringify(argumentsSchema));
  const validate = new Ajv({ ownProperties: true }).compile(schema);
  return { name, modelName, argumentsSchema: schema, validate };
}

export function loadConnectorConfig(file: string): Connector[] {
  const parsed: unknown = JSON.parse(readBoundedFile(file, 256 * 1024));
  if (!validateConfig(parsed)) invalidConfiguration();
  const { connectors } = parsed as { connectors: ConnectorConfig[] };
  const names = new Set<string>();
  const ids = new Set<string>();
  const endpoints = new Set<string>();
  const tokens = new Set<string>();
  const enabled: Connector[] = [];
  for (const connector of connectors) {
    const { id, dailyLimit } = connector;
    const url = loopbackUrl(connector.url);
    const oauthRefresh = connector.oauthRefresh && {
      tokenUrl: loopbackUrl(connector.oauthRefresh.tokenUrl),
      clientId: connector.oauthRefresh.clientId,
    };
    if (ids.has(id) || endpoints.has(url.href)) invalidConfiguration();
    ids.add(id);
    endpoints.add(url.href);
    const writes = connector.tools.some(tool => tool.permission === "write");
    // Writes need a token of their own, words that name the topic and exactly the declared arguments.
    if (writes && (!connector.offerWhen || connector.tools.some(tool =>
      tool.permission !== "write" || tool.argumentsSchema.additionalProperties !== false))) invalidConfiguration();
    const tools = connector.tools.map(tool => {
      if (!tool.name.startsWith(id + ".") || tool.name.endsWith(".propose")) invalidConfiguration();
      const registered = registerTool(tool.name, tool.argumentsSchema);
      if (names.has(registered.modelName)) invalidConfiguration();
      names.add(registered.modelName);
      return {
        ...registered,
        mcpName: tool.name.slice(id.length + 1),
        connectorId: id,
        maxResultBytes: tool.maxResultBytes,
        description: tool.description,
        resultFields: tool.resultFields && new Set(tool.resultFields),
        namedBy: namedByPatterns(tool),
      };
    });
    if (!connector.enabled || (writes && !toolWritesEnabled())) continue;
    const token = readBoundedFile(connector.tokenFile, 4096).trim();
    if (!CONNECTOR_TOKEN.test(token) || tokens.has(token)) invalidConfiguration();
    tokens.add(token);
    enabled.push({
      id, url, token, oauthRefresh, dailyLimit, writes, tools,
      offerWhen: connector.offerWhen && wordPattern(connector.offerWhen),
    });
  }
  return enabled;
}

export function localToolProvider(): boolean {
  return process.env.AI_PROVIDER?.trim().toLowerCase() === "local";
}

export function toolGatewayEnabled(): boolean {
  return localToolProvider() && process.env.AI_EXECUTIVE_TOOL_GATEWAY === "1";
}

/** A second switch: without it connectors with write tools are ignored even when their configuration enables them. */
export function toolWritesEnabled(): boolean {
  return toolGatewayEnabled() && process.env.AI_EXECUTIVE_TOOL_WRITES === "1";
}
