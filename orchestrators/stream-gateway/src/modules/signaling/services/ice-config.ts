import { createHmac } from "node:crypto";
import type { AppConfig } from "../../../.app/configs/app.config";

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface IceConfig {
  iceServers: IceServer[];
  iceTransportPolicy: "all" | "relay";
  /** when the TURN credential stops being accepted (ms since epoch), null without TURN */
  turnExpiresAt: number | null;
}

/**
 * ICE servers for one user. TURN uses temporary credentials in the "TURN REST API" format that coturn verifies with its
 * static-auth-secret (use-auth-secret): username = "<expiry unix seconds>:<user id>", credential = base64(HMAC-SHA1(secret, username)).
 * The shared secret never leaves the server, a credential is bound to one user and expires by itself, and the relay is never open.
 */
export function iceConfigFor(userId: string, w: AppConfig["webrtc"], nowMs = Date.now()): IceConfig {
  const iceServers: IceServer[] = [];
  if (w.stunUrls.length) iceServers.push({ urls: [...w.stunUrls] });
  let turnExpiresAt: number | null = null;
  if (w.turnUrls.length && w.turnSharedSecret) {
    const expiry = Math.floor(nowMs / 1000) + w.turnTtlSeconds;
    const username = `${expiry}:${userId}`;
    const credential = createHmac("sha1", w.turnSharedSecret).update(username).digest("base64");
    iceServers.push({ urls: [...w.turnUrls], username, credential });
    turnExpiresAt = expiry * 1000;
  }
  return { iceServers, iceTransportPolicy: w.iceTransportPolicy, turnExpiresAt };
}
