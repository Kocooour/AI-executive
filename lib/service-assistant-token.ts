import {createHash,timingSafeEqual} from "node:crypto";

const bearer=/^Bearer ([A-Za-z0-9_-]{43,128})$/;
const sha256Hex=/^[0-9a-f]{64}$/;

/** Constant-time bearer check against the configured SHA-256; any misconfiguration refuses. */
export function serviceTokenMatches(header:string|null,configured=process.env.AI_EXECUTIVE_SERVICE_ASSISTANT_TOKEN_SHA256):boolean{
  if(!configured||!sha256Hex.test(configured)||!header)return false;
  const match=bearer.exec(header);
  if(!match)return false;
  const presented=createHash("sha256").update(match[1],"utf8").digest();
  return timingSafeEqual(presented,Buffer.from(configured,"hex"));
}

// A browser or a reverse proxy adds at least one of these. The service talks
// to the loopback listener directly and sends none of them.
const FORBIDDEN_HEADERS=["cookie","origin","referer","forwarded","x-real-ip"];
const FORBIDDEN_PREFIXES=["sec-fetch-","tailscale-"];
const LOOPBACK=/^(?:127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}|::1|::ffff:127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})$/;

/** Next.js itself fills x-forwarded-{for,host,port,proto} from the socket when they are
 * absent, so those may only describe a direct plain-HTTP loopback connection. A proxy in
 * front (Tailscale Serve replaces x-forwarded-for with the tailnet peer) is refused. */
export function directLoopbackRequest(h:Headers):boolean{
  for(const name of h.keys())
    if(FORBIDDEN_HEADERS.includes(name)||FORBIDDEN_PREFIXES.some(prefix=>name.startsWith(prefix)))return false;
  const forwardedFor=h.get("x-forwarded-for");
  if(forwardedFor!==null&&!LOOPBACK.test(forwardedFor.trim().toLowerCase()))return false;
  const proto=h.get("x-forwarded-proto");
  if(proto!==null&&proto!=="http")return false;
  const host=h.get("x-forwarded-host");
  if(host!==null&&host!==h.get("host"))return false;
  return true;
}
