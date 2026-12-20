"use node";

/**
 * Password hashing on Node, where scrypt is native and fast.
 *
 * Logins are hashed with Lucia's Scrypt (N=16384, r=16, p=1, 64-byte key,
 * stored as "salt:key" in hex, the salt used as text). Lucia's version is
 * plain JavaScript; in Convex's default runtime one check took about 15
 * seconds (Convex logs, 20 Dec 2026), so signing in sat on a spinner. Node's
 * crypto.scrypt gives the same key in well under a second, and the stored
 * hashes stay exactly as they are.
 */
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { v } from "convex/values";
import { internalAction } from "./_generated/server";

const KEY_LENGTH = 64;
const OPTIONS: ScryptOptions = {
  N: 16384,
  r: 16,
  p: 1,
  // scrypt needs 128 * N * r * p bytes (32 MiB here); allow headroom.
  maxmem: 128 * 16384 * 16 * 2,
};

function deriveKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(Buffer.from(password.normalize("NFKC"), "utf8"), Buffer.from(salt, "utf8"), KEY_LENGTH, OPTIONS, (err, key) =>
      err ? reject(err) : resolve(key)
    );
  });
}

/** Whether a password matches a stored "salt:key" hash. */
export const verifyPassword = internalAction({
  args: { hash: v.string(), password: v.string() },
  returns: v.boolean(),
  handler: async (_ctx, args) => {
    const parts = args.hash.split(":");
    if (parts.length !== 2) return false;
    const [salt, keyHex] = parts;
    if (!/^[0-9a-f]+$/i.test(keyHex) || keyHex.length !== KEY_LENGTH * 2) return false;
    const target = await deriveKey(args.password, salt);
    return timingSafeEqual(target, Buffer.from(keyHex, "hex"));
  },
});

/** A new "salt:key" hash in the same format as Lucia's Scrypt. */
export const hashPassword = internalAction({
  args: { password: v.string() },
  returns: v.string(),
  handler: async (_ctx, args) => {
    const salt = randomBytes(16).toString("hex");
    const key = await deriveKey(args.password, salt);
    return `${salt}:${key.toString("hex")}`;
  },
});
