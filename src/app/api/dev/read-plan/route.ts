import { convexAuthNextjsToken } from "@convex-dev/auth/nextjs/server";
import { fetchQuery } from "convex/nextjs";
import { openai } from "@ai-sdk/openai";
import { generateObject } from "ai";
import { NextResponse } from "next/server";
import { z } from "zod";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";

/**
 * Sync Dev 4.3: read a developer's layout plan or price list (PDF or
 * picture) into stand rows with AI. Nothing is saved here: the rows go to
 * the same review table as a spreadsheet upload, and a person checks them
 * before anything is imported. Uses the agency's existing OpenAI key.
 */
export const maxDuration = 60;

const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "image/webp"]);
const MODEL = process.env.DEV_PLAN_MODEL || "gpt-4o";

const schema = z.object({
  stands: z.array(
    z.object({
      number: z.string().describe("The stand, plot or erf number exactly as printed"),
      sizeSqm: z.number().nullable().describe("Size in square metres, or null when not shown"),
      price: z.number().nullable().describe("Price as a plain number, or null when not shown"),
      type: z.string().nullable().describe("Stand type or use if shown, e.g. Residential or Commercial"),
      phase: z.string().nullable().describe("Phase or block if shown"),
      sure: z.boolean().describe("False when any value was hard to read or guessed"),
    })
  ),
  currency: z.string().nullable().describe("Currency of the prices if shown, e.g. USD"),
});

async function resolveToken(req: Request): Promise<string | null> {
  const cookieToken = await convexAuthNextjsToken();
  if (cookieToken) return cookieToken;
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  return match ? match[1] : null;
}

export async function POST(req: Request) {
  const token = await resolveToken(req);
  if (!token) return new NextResponse("Unauthorized", { status: 401 });
  if (!process.env.OPENAI_API_KEY) {
    return NextResponse.json({ error: "Reading plans needs the OpenAI key set on the server." }, { status: 503 });
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Send the file as a form" }, { status: 400 });
  }
  const file = form.get("file");
  const developmentId = String(form.get("developmentId") ?? "");
  if (!(file instanceof File) || !developmentId) return NextResponse.json({ error: "Pick a file" }, { status: 400 });
  if (!TYPES.has(file.type)) return NextResponse.json({ error: "Use a PDF, PNG, JPG or WebP file" }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "The file is over 10 MB" }, { status: 400 });

  // Only people who can add stands to this development.
  let canManage = false;
  try {
    const inv = await fetchQuery(api.dev.inventory.list, { developmentId: developmentId as Id<"finDevelopments"> }, { token });
    canManage = inv.role.canManage;
  } catch {
    return NextResponse.json({ error: "Development not found" }, { status: 404 });
  }
  if (!canManage) return NextResponse.json({ error: "Only a director or sales manager can add stands" }, { status: 403 });

  const bytes = new Uint8Array(await file.arrayBuffer());
  const part =
    file.type === "application/pdf"
      ? ({ type: "file", data: bytes, mediaType: "application/pdf", filename: file.name } as const)
      : ({ type: "image", image: bytes, mediaType: file.type } as const);
  try {
    const { object } = await generateObject({
      model: openai(MODEL),
      schema,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text:
                "This is a property developer's layout plan or price list for a development of stands (plots). " +
                "List every stand you can see with its number, size in square metres and price. " +
                "Do not invent stands or values: use null when a value is not shown, and set sure to false when a value was hard to read. " +
                "Do not include roads, parks or open spaces.",
            },
            part,
          ],
        },
      ],
    });
    return NextResponse.json({ stands: object.stands.slice(0, 2000), currency: object.currency });
  } catch {
    return NextResponse.json({ error: "The plan could not be read. Try a clearer file, or upload a spreadsheet." }, { status: 502 });
  }
}
