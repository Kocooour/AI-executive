// Review-only candidate. Never mount this on the public web application.
// Trusted backend adapters must provide atomic durable replay claims and ACL/PACT.
// This module is not an approval service.
import { Buffer } from "node:buffer";

export const MAX_WIRE = 6 * 1024 * 1024;
const MAX_AUDIO = 4 * 1024 * 1024;
const MAX_TEXT = 4096;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const AUDIO = new Set(["audio/caf", "audio/x-caf", "audio/mp4", "audio/m4a", "audio/x-m4a"]);

export class Rejected extends Error {
  constructor() { super("communication policy rejected"); }
}
export function requirePolicy(condition) {
  if (!condition) throw new Rejected();
}
export const isId = v => typeof v === "string" && ID.test(v);
const textOk = v => typeof v === "string" && Buffer.byteLength(v) <= MAX_TEXT && !v.includes("\0");
export function exact(v, keys) {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    && Object.keys(v).sort().join(",") === [...keys].sort().join(",");
}
function audioOk(audio, outgoing = false) {
  if (audio === null) return true;
  if (!exact(audio, ["mime", "base64"]) || !AUDIO.has(audio.mime)
      || (outgoing && audio.mime !== "audio/mp4") || typeof audio.base64 !== "string"
      || audio.base64.length > 4 * Math.ceil(MAX_AUDIO / 3)) return false;
  const data = Buffer.from(audio.base64, "base64");
  if (data.length === 0 || data.length > MAX_AUDIO || data.toString("base64") !== audio.base64) return false;
  return audio.mime.endsWith("caf") ? data.subarray(0, 4).toString() === "caff"
    : data.length >= 12 && data.subarray(4, 8).toString() === "ftyp";
}
export function validateInbound(p, now) {
  requirePolicy(exact(p, ["id", "conversation", "actor", "group", "text", "audio", "created"])
    && isId(p.id) && isId(p.conversation) && isId(p.actor) && typeof p.group === "boolean"
    && textOk(p.text) && audioOk(p.audio) && (p.text.trim() || p.audio !== null)
    && Number.isSafeInteger(p.created) && now - p.created >= -5 && now - p.created <= 120
    && (!p.group || /^\s*@?Lumi(?=[\s,.:!?]|$)/iu.test(p.text)));
  return p;
}
export function validateReply(p) {
  requirePolicy(exact(p, ["id", "conversation", "text", "audio"]) && isId(p.id)
    && isId(p.conversation) && textOk(p.text) && audioOk(p.audio, true)
    && (p.text.trim() || p.audio !== null));
  return p;
}

export class BridgeInbox {
  #pending = new Map();
  #rate = new Map();
  constructor({ claim, authorizeInbound, authorizeReply, dispatch, now = () => Math.floor(Date.now() / 1000) }) {
    requirePolicy([claim, authorizeInbound, authorizeReply, dispatch, now].every(x => typeof x === "function"));
    Object.assign(this, { claim, authorizeInbound, authorizeReply, dispatch, now });
  }
  #prune() {
    const now = this.now();
    for (const [k,v] of this.#pending) if (now >= v.expires) this.#pending.delete(k);
    for (const [k,v] of this.#rate) {
      const current = v.filter(t => t > now - 60);
      if (current.length) this.#rate.set(k,current); else this.#rate.delete(k);
    }
  }
  async submit(peer, p) {
    requirePolicy(isId(peer));
    this.#prune();
    validateInbound(p, this.now());
    // Resolve the opaque label via independent backend-owned mapping and workspace ACL.
    // The returned trusted context, not p.actor, is used downstream.
    const context = await this.authorizeInbound(peer, p.conversation, p.actor, p.group);
    requirePolicy(context !== null && typeof context === "object");
    this.#prune();
    const key = peer + ":" + p.id;
    const rateKey = peer + ":" + p.conversation;
    const recent = this.#rate.get(rateKey) ?? [];
    requirePolicy(this.#pending.size < 32 && !this.#pending.has(key)
      && (this.#rate.has(rateKey) || this.#rate.size < 32) && recent.length < 6);
    requirePolicy(this.claim(peer, p.id) === true); // synchronous, durable, atomic; fail closed on error
    recent.push(this.now());
    this.#rate.set(rateKey, recent);
    this.#pending.set(key, { context, conversation: p.conversation, group: p.group,
      expires: this.now() + 120, reply: null });
    try {
      // No automatic persistence or tool calls here. Backend must apply existing ACL/PACT.
      await this.dispatch({ peer, id: p.id, context, text: p.text, audio: p.audio });
    } catch (e) {
      this.#pending.delete(key);
      throw new Rejected();
    }
    return { accepted: true };
  }
  async publish(peer, p) {
    requirePolicy(isId(peer));
    this.#prune();
    validateReply(p);
    const key = peer + ":" + p.id;
    const pending = this.#pending.get(key);
    requirePolicy(pending && pending.conversation === p.conversation && pending.reply === null);
    // Group privacy and exact authorized output are checked outside model control.
    requirePolicy(await this.authorizeReply(pending.context, pending.group, p) === true);
    requirePolicy(this.#pending.get(key) === pending && pending.reply === null && pending.expires > this.now());
    pending.reply = structuredClone(p);
  }
  poll(peer, request) {
    this.#prune();
    requirePolicy(isId(peer) && exact(request, ["id"]) && isId(request.id));
    const key = peer + ":" + request.id;
    const pending = this.#pending.get(key);
    if (!pending || pending.reply === null) return null;
    this.#pending.delete(key); // At most once; uncertain send is reconciled, never blindly retried.
    return pending.reply;
  }
}
