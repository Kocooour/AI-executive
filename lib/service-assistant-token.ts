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
