/**
 * The Node password check must agree exactly with Lucia's Scrypt, which made
 * every stored hash: same "salt:key" format, same parameters, same result.
 */
import { describe, expect, it } from "vitest";
import { Scrypt } from "lucia";
import * as passwordNode from "../../convex/passwordNode";

type Fn<A, R> = { _handler: (ctx: unknown, args: A) => Promise<R> };
const verify = (hash: string, password: string) =>
  (passwordNode.verifyPassword as unknown as Fn<{ hash: string; password: string }, boolean>)._handler({}, { hash, password });
const hash = (password: string) => (passwordNode.hashPassword as unknown as Fn<{ password: string }, string>)._handler({}, { password });

describe("Node password check", () => {
  it("accepts the right password for a hash Lucia made, and refuses others", async () => {
    const stored = await new Scrypt().hash("correct-horse-battery");
    expect(await verify(stored, "correct-horse-battery")).toBe(true);
    expect(await verify(stored, "correct-horse-batter")).toBe(false);
    expect(await verify(stored, "")).toBe(false);
  });

  it("normalises Unicode the way Lucia does", async () => {
    const stored = await new Scrypt().hash("café");
    expect(await verify(stored, "cafe\u0301")).toBe(true);
  });

  it("makes hashes Lucia can check", async () => {
    const made = await hash("another secret");
    expect(made).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(await new Scrypt().verify(made, "another secret")).toBe(true);
    expect(await new Scrypt().verify(made, "wrong")).toBe(false);
  });

  it("refuses malformed hashes instead of throwing", async () => {
    expect(await verify("", "x")).toBe(false);
    expect(await verify("abc", "x")).toBe(false);
    expect(await verify("salt:nothex", "x")).toBe(false);
    expect(await verify("a:b:c", "x")).toBe(false);
  });

  it("is quick", async () => {
    const stored = await new Scrypt().hash("timing");
    const t = Date.now();
    await verify(stored, "timing");
    expect(Date.now() - t).toBeLessThan(2000);
  });
});
