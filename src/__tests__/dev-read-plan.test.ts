/**
 * Sync Dev 4.3: the AI plan-reading route. OpenAI and Convex are stood in
 * for, so this checks who may use it, which files it takes, what it asks
 * the model for and what it returns, not the model's reading itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ token: "tok" as string | null, canManage: true, listThrows: false }));
const ai = vi.hoisted(() => ({ calls: [] as unknown[], result: { stands: [{ number: "12", sizeSqm: 500, price: 20000, type: null, phase: null, sure: true }], currency: "USD" } as unknown, throws: false }));

vi.mock("@convex-dev/auth/nextjs/server", () => ({ convexAuthNextjsToken: async () => auth.token }));
vi.mock("convex/nextjs", () => ({
  fetchQuery: async () => {
    if (auth.listThrows) throw new Error("Development not found");
    return { role: { canManage: auth.canManage } };
  },
}));
vi.mock("@ai-sdk/openai", () => ({ openai: (model: string) => ({ model }) }));
vi.mock("ai", () => ({
  generateObject: async (args: unknown) => {
    ai.calls.push(args);
    if (ai.throws) throw new Error("model failed");
    return { object: ai.result };
  },
}));

import { POST } from "../app/api/dev/read-plan/route";

function request(file?: File, developmentId = "finDevelopments:1") {
  const form = new FormData();
  if (file) form.set("file", file);
  form.set("developmentId", developmentId);
  return new Request("http://localhost/api/dev/read-plan", { method: "POST", body: form });
}
const pdf = (size = 10) => new File([new Uint8Array(size)], "plan.pdf", { type: "application/pdf" });

describe("AI plan reading route", () => {
  beforeEach(() => {
    process.env.OPENAI_API_KEY = "test";
    auth.token = "tok";
    auth.canManage = true;
    auth.listThrows = false;
    ai.calls = [];
    ai.throws = false;
  });
  afterEach(() => {
    delete process.env.OPENAI_API_KEY;
  });

  it("needs a signed-in user", async () => {
    auth.token = null;
    expect((await POST(request(pdf()))).status).toBe(401);
  });

  it("says so when the OpenAI key is missing", async () => {
    delete process.env.OPENAI_API_KEY;
    const res = await POST(request(pdf()));
    expect(res.status).toBe(503);
    expect(ai.calls).toHaveLength(0);
  });

  it("is for directors and sales managers only", async () => {
    auth.canManage = false;
    expect((await POST(request(pdf()))).status).toBe(403);
    auth.listThrows = true;
    expect((await POST(request(pdf()))).status).toBe(404);
    expect(ai.calls).toHaveLength(0);
  });

  it("takes PDFs and pictures up to 10 MB", async () => {
    expect((await POST(request())).status).toBe(400);
    expect((await POST(request(new File(["a,b"], "list.csv", { type: "text/csv" })))).status).toBe(400);
    expect((await POST(request(pdf(10 * 1024 * 1024 + 1)))).status).toBe(400);
    expect(ai.calls).toHaveLength(0);
  });

  it("sends the file to the model and returns the stands for review", async () => {
    const res = await POST(request(pdf()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stands: [{ number: "12", sizeSqm: 500, price: 20000, type: null, phase: null, sure: true }], currency: "USD" });
    const call = ai.calls[0] as { model: { model: string }; messages: { content: { type: string; mediaType?: string }[] }[] };
    expect(call.model.model).toBe("gpt-4o");
    expect(call.messages[0].content[1]).toMatchObject({ type: "file", mediaType: "application/pdf" });

    const png = new File([new Uint8Array(5)], "plan.png", { type: "image/png" });
    expect((await POST(request(png))).status).toBe(200);
    expect((ai.calls[1] as typeof call).messages[0].content[1]).toMatchObject({ type: "image", mediaType: "image/png" });
  });

  it("gives a plain error when the model cannot read it", async () => {
    ai.throws = true;
    const res = await POST(request(pdf()));
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatch(/could not be read/);
  });
});
