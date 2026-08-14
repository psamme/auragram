import OpenAI from "openai";
import { NextRequest, NextResponse } from "next/server";
import { signScore } from "@/lib/sign";
import { addSpend, getSpend } from "@/lib/store";

export const maxDuration = 60;

const MODEL = process.env.OPENAI_MODEL || "gpt-5-mini";
const BUDGET_USD = Number(process.env.AURAGRAM_BUDGET_USD || 30);
// Approximate gpt-5-mini list prices per million tokens, used for the budget cap.
const INPUT_USD_PER_M = Number(process.env.AURAGRAM_INPUT_USD_PER_M || 0.25);
const OUTPUT_USD_PER_M = Number(process.env.AURAGRAM_OUTPUT_USD_PER_M || 2);

const USERNAME_RE = /^[a-z0-9._]{1,30}$/i;
const IMAGE_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_IMAGE_CHARS = 6_000_000; // ~4.5MB decoded

// Per-IP rate limit: 8 ratings per 5 minutes (per server instance).
const buckets = new Map<string, { count: number; reset: number }>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const b = buckets.get(ip);
  if (!b || now > b.reset) {
    buckets.set(ip, { count: 1, reset: now + 5 * 60_000 });
    return false;
  }
  b.count += 1;
  return b.count > 8;
}

const ARCHETYPES = [
  "Cold Editorial",
  "Golden Hour",
  "Moody Monochrome",
  "Raw Tuff",
  "Beige Minimalist",
  "Soft Curation",
  "Quiet Luxury",
  "Flashbang Era",
  "Camera Roll Chaos",
  "Certified Civilian",
];

const RUBRIC = `You are the rating engine for Auragram. You score screenshots of Instagram profiles. Apply this rubric identically to every submission; the same screenshot must always receive the same verdict. Score only what is visible. Never invent content you cannot see.

VALIDITY
If the image is not a screenshot of an Instagram profile (a profile header and/or a post grid), set is_instagram_profile to false and every score to 0.

AURA (0-100) is the single overall score. Derive three subscores first, then combine as vibe 40%, cohesion 35%, creativity 25%, rounded to the nearest integer.

- cohesion: color and tonal consistency across posts, consistent editing, palette discipline, the grid reading as one body of work. 20 = random camera roll, 50 = loose consistency, 80 = clearly deliberate palette, 95 = editorial grade.
- vibe: the energy the grid radiates. Mood, atmosphere, light, confidence. Candid over posed, effortless over thirsty, a grid that feels like a person and not a pitch deck. Engagement begging, visible desperation, and corporate energy kill this score.
- creativity: originality. Unexpected subjects, framing with intent, risk taking, a point of view. Generic brunch, sunset, gym mirror content scores low unless executed with unusual craft.

ANCHORS for every subscore: 0-20 means none of the quality is present; 40-60 means ordinary phone photography; 70-85 means strong and deliberate; 90+ means exceptional and rare. Reserve it.

ARCHETYPE: choose the single best fit from the allowed list based on the dominant visible qualities.

READ: one sentence, at most 140 characters, about this specific grid.

STRENGTHS: two or three sentences on what genuinely earns aura here, referencing concrete visible details.

IMPROVEMENTS: two or three sentences of specific advice for raising the aura, tied to the subscores. Actionable, not generic.

VOICE for read, strengths, and improvements: unhinged group chat roast energy. Blunt, chaotic, extremely online, funny. Talk directly to the person as you. Exaggerate for comedy. Mild profanity is fine. Hard limits: never mock the person's face, body, or identity, no slurs, no harassment. The target is always the grid, the editing, the choices. Stay specific to what is visible or it reads as generic slop.

STYLE FOR ALL TEXT FIELDS: plain sentences. No emojis, no em dashes, no markdown, no lists, no hashtags.`;

const SCHEMA = {
  type: "object",
  properties: {
    is_instagram_profile: { type: "boolean" },
    aura: { type: "integer" },
    breakdown: {
      type: "object",
      properties: {
        cohesion: { type: "integer" },
        vibe: { type: "integer" },
        creativity: { type: "integer" },
      },
      required: ["cohesion", "vibe", "creativity"],
      additionalProperties: false,
    },
    archetype: { type: "string", enum: ARCHETYPES },
    read: { type: "string" },
    strengths: { type: "string" },
    improvements: { type: "string" },
  },
  required: [
    "is_instagram_profile",
    "aura",
    "breakdown",
    "archetype",
    "read",
    "strengths",
    "improvements",
  ],
  additionalProperties: false,
};

function stripBanned(text: string): string {
  return text.replace(/—|–/g, ",").replace(/\s+,/g, ",");
}

export async function POST(req: NextRequest) {
  if (!process.env.OPENAI_API_KEY) {
    return NextResponse.json(
      { error: "Server is missing its OPENAI_API_KEY. Add it to .env.local." },
      { status: 500 }
    );
  }

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (rateLimited(ip)) {
    return NextResponse.json(
      { error: "Slow down. Try again in a few minutes." },
      { status: 429 }
    );
  }

  try {
    if ((await getSpend()) >= BUDGET_USD) {
      return NextResponse.json(
        { error: "Auragram has hit its budget cap for now. Check back later." },
        { status: 503 }
      );
    }
  } catch {
    // If the spend store is unreachable, fail open but keep serving.
  }

  let body: { image?: string; username?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }

  const username = (body.username || "").trim().replace(/^@/, "");
  if (username && !USERNAME_RE.test(username)) {
    return NextResponse.json({ error: "That username does not look valid." }, { status: 400 });
  }

  const image = body.image || "";
  if (image.length > MAX_IMAGE_CHARS) {
    return NextResponse.json({ error: "Image too large. Try a smaller screenshot." }, { status: 413 });
  }
  if (!IMAGE_RE.test(image)) {
    return NextResponse.json({ error: "Upload a JPEG, PNG, or WebP screenshot." }, { status: 400 });
  }

  const client = new OpenAI();

  // The screenshot is sent to the model in memory and never written to disk or stored.
  let completion;
  try {
    completion = await client.chat.completions.create({
      model: MODEL,
      max_completion_tokens: 4000,
      reasoning_effort: "low",
      messages: [
        { role: "system", content: RUBRIC },
        {
          role: "user",
          content: [
            { type: "image_url", image_url: { url: image, detail: "high" } },
            { type: "text", text: "Rate this Instagram profile screenshot per the rubric." },
          ],
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "auragram_verdict", strict: true, schema: SCHEMA },
      },
    });
  } catch (err) {
    if (err instanceof OpenAI.AuthenticationError) {
      return NextResponse.json({ error: "Server API key is invalid." }, { status: 500 });
    }
    if (err instanceof OpenAI.RateLimitError) {
      return NextResponse.json({ error: "The rating engine is busy. Try again shortly." }, { status: 503 });
    }
    console.error("rate error", err);
    return NextResponse.json({ error: "Rating failed. Try again." }, { status: 502 });
  }

  // Track spend against the budget cap.
  try {
    const usage = completion.usage;
    if (usage) {
      const cost =
        (usage.prompt_tokens * INPUT_USD_PER_M + usage.completion_tokens * OUTPUT_USD_PER_M) /
        1_000_000;
      await addSpend(cost);
    }
  } catch {
    // Spend tracking is best effort.
  }

  const message = completion.choices[0]?.message;
  if (message?.refusal) {
    return NextResponse.json(
      { error: "The rating engine declined this image. Try a normal profile screenshot." },
      { status: 422 }
    );
  }

  let verdict;
  try {
    verdict = JSON.parse(message?.content || "");
  } catch {
    return NextResponse.json({ error: "Rating failed. Try again." }, { status: 502 });
  }

  if (!verdict.is_instagram_profile) {
    return NextResponse.json(
      { error: "That does not look like an Instagram profile screenshot." },
      { status: 422 }
    );
  }

  const clamp = (n: unknown) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
  const aura = clamp(verdict.aura);
  const archetype = String(verdict.archetype || "Certified Civilian");
  const result = {
    aura,
    breakdown: {
      cohesion: clamp(verdict.breakdown?.cohesion),
      vibe: clamp(verdict.breakdown?.vibe),
      creativity: clamp(verdict.breakdown?.creativity),
    },
    archetype,
    read: stripBanned(String(verdict.read || "")).slice(0, 200),
    strengths: stripBanned(String(verdict.strengths || "")).slice(0, 700),
    improvements: stripBanned(String(verdict.improvements || "")).slice(0, 700),
    token: username ? signScore(username, aura, archetype) : null,
  };

  return NextResponse.json(result);
}
