// Candidate private mTLS server adapter, intentionally never started by import.
import { createServer } from "node:https";
import { Buffer } from "node:buffer";
import { MAX_WIRE, Rejected, requirePolicy, isId } from "./contract.mjs";

function send(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {"Content-Type":"application/json","Content-Length":Buffer.byteLength(body),"Cache-Control":"no-store"});
  res.end(body);
}
export function createBridgeServer({ key, cert, ca, peers, inbox }) {
  // Map contains individually approved SHA-256 certificate fingerprints -> opaque service IDs.
  requirePolicy(key && cert && ca && peers instanceof Map && peers.size > 0
    && [...peers.entries()].every(([fp,id]) => /^[A-F0-9]{2}(:[A-F0-9]{2}){31}$/.test(fp) && isId(id)));
  let active = 0;
  const server = createServer({key,cert,ca,requestCert:true,rejectUnauthorized:true,minVersion:"TLSv1.2",
      requestTimeout:10000,headersTimeout:5000,keepAliveTimeout:1000}, async (req,res) => {
    const peer = req.socket.authorized && peers.get(req.socket.getPeerCertificate().fingerprint256);
    if (!peer) { send(res,403,{error:"denied"}); return; }
    if (req.method !== "POST" || !["/v1/inbound","/v1/reply"].includes(req.url)) {
      send(res,404,{error:"denied"}); return;
    }
    const length = Number(req.headers["content-length"]);
    if (req.headers["content-type"] !== "application/json" || req.headers["transfer-encoding"]
      || !Number.isSafeInteger(length) || length < 2 || length > MAX_WIRE || active >= 4) {
      send(res,400,{error:"denied"}); return;
    }
    active++;
    const deadline = setTimeout(() => req.destroy(),10000);
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        requirePolicy(bytes <= length && bytes <= MAX_WIRE);
        chunks.push(chunk);
      }
      requirePolicy(bytes === length);
      const data = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));
      const result = req.url === "/v1/inbound" ? await inbox.submit(peer,data) : inbox.poll(peer,data);
      if (!res.destroyed) send(res,200,result);
    } catch (err) {
      if (!res.destroyed) send(res,err instanceof Rejected || err instanceof SyntaxError ? 400 : 503,{error:"denied"});
    } finally { clearTimeout(deadline); active--; }
  });
  server.maxConnections = 8;
  return server; // Owner-approved supervisor must bind only the approved interface.
}
