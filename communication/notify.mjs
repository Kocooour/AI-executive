// Server-side only. No generic HA token, caller-controlled URL, level, target or service.
import { request } from "node:https";
import { readFileSync } from "node:fs";
import { requirePolicy, exact } from "./contract.mjs";

export function notificationConfig(env = process.env) {
  const url = new URL(env.COMMUNICATION_NOTIFY_URL);
  requirePolicy(url.protocol === "https:" && url.pathname === "/v1/lumi"
    && !url.search && !url.hash && !url.username && !url.password);
  return { url, ca:readFileSync(env.COMMUNICATION_NOTIFY_CA_FILE),
    cert:readFileSync(env.COMMUNICATION_NOTIFY_CERT_FILE), key:readFileSync(env.COMMUNICATION_NOTIFY_KEY_FILE) };
}

export function postNotification(config, body) {
  return new Promise((resolve,reject) => {
    const json = JSON.stringify(body);
    const req = request(config.url, {
      method:"POST",ca:config.ca,cert:config.cert,key:config.key,
      rejectUnauthorized:true,minVersion:"TLSv1.2",
      headers:{"Content-Type":"application/json","Content-Length":Buffer.byteLength(json)}
    }, res => {
      // HA webhook 2xx is HTTP acknowledgement only, not validation or delivery.
      const ok = res.statusCode >= 200 && res.statusCode < 300;
      let bytes = 0;
      res.on("data", chunk => { bytes += chunk.length; if (bytes > 4096) res.destroy(); });
      res.on("error", reject);
      res.on("end", () => ok ? resolve({httpAccepted:true,delivery:"unverified"}) : reject(new Error("notification rejected")));
    });
    const timer = setTimeout(() => req.destroy(new Error("notification timeout")),10000);
    req.once("close",()=>clearTimeout(timer));
    req.on("error",reject);
    req.end(json);
  });
}

export async function notifyLumi(input, {authorize, allocateSequence, config, post=postNotification, now=()=>Math.floor(Date.now()/1000)}) {
  requirePolicy(exact(input,["type"]) && input.type === "service_attention");
  requirePolicy(typeof authorize === "function" && await authorize(input.type) === true);
  // Only a trusted backend allocates durable monotonic sequence numbers.
  const sequence = allocateSequence();
  requirePolicy(Number.isSafeInteger(sequence) && sequence > 0 && sequence <= 2147483647);
  const created = now();
  requirePolicy(Number.isSafeInteger(created));
  return post(config,{type:"service_attention",level:"time-sensitive",sequence,created});
}
