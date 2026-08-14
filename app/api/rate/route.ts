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

const RUBRIC = `You are the rating engine for Auragram. You score screenshots of Instagram profiles on two fixed axes. Apply this rubric identically to every submission; the same screenshot must always receive the same verdict. Score only what is visible. Never invent content you cannot see.

VALIDITY
If the image is not a screenshot of an Instagram profile (a profile header and/or a post grid), set is_instagram_profile to false and every score to 0.

AESTHETIC (0-100): how curated and visually coherent the grid is. Derive three subscores first, then combine as cohesion 40%, composition 30%, curation 30%, rounded to the nearest integer.
- cohesion: color and tonal consistency across posts, consistent editing, palette discipline. 20 = random camera roll, 50 = loose consistency, 80 = clearly deliberate palette, 95 = editorial grade.
- composition: framing quality of the individual posts, subject clarity, use of negative space, horizon and line discipline, light quality.
- curation: intentionality of the grid as a whole, sequencing, balance of subjects, absence of clutter. Screenshots, memes, and event flyers lower this unless they are clearly a deliberate style.

TUFF (0-100): how much edge, mood, and unbothered energy the profile radiates. Derive three subscores first, then combine as mood 40%, edge 30%, confidence 30%, rounded to the nearest integer.
- mood: darkness and atmosphere. Low light, shadow, night shots, muted or monochrome palettes, grain.
- edge: subject matter energy. Streetwear and fits, cars, gyms and courts, city scenes, music, motion.
- confidence: unbothered energy. Candid over posed, sparse aesthetic, no engagement begging, effortless framing.

ANCHORS for every subscore: 0-20 means none of the axis's qualities present; 40-60 means ordinary phone photography; 70-85 means strong and deliberate; 90+ means exceptional and rare. Reserve it.

ARCHETYPE: choose the single best fit from the allowed list based on the dominant visible qualities.

READ: one sentence, at most 140 characters, specific to what is actually visible in this grid. Amusing and a little pointed, but never cruel, and never about the person's appearance. The subject of the read is the grid, not the human.

STRENGTHS: two or three sentences on what this grid genuinely does well, referencing concrete visible details.

IMPROVEMENTS: two or three sentences of practical, specific advice for raising the scores, tied to the rubric axes. Actionable, not generic.

STYLE FOR ALL TEXT FIELDS: plain sentences. No emojis, no em dashes, no markdown, no lists.`;

const SCHEMA = {
  type: "object",
  properties: {
    is_instagram_profile: { type: "boolean" },
    aesthetic: { type: "integer" },
    tuff: { type: "integer" },
    aesthetic_breakdown: {
      type: "object",
      properties: {
        cohesion: { type: "integer" },
        composition: { type: "integer" },
        curation: { type: "integer" },
      },
      required: ["cohesion", "composition", "curation"],
      additionalProperties: false,
    },
    tuff_breakdown: {
      type: "object",
      properties: {
        mood: { type: "integer" },
        edge: { type: "integer" },
        confidence: { type: "integer" },
      },
      required: ["mood", "edge", "confidence"],
      additionalProperties: false,
    },
    archetype: { type: "string", enum: ARCHETYPES },
    read: { type: "string" },
    strengths: { type: "string" },
    improvements: { type: "string" },
  },
  required: [
    "is_instagram_profile",
    "aesthetic",
    "tuff",
    "aesthetic_breakdown",
    "tuff_breakdown",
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
  const result = {
    aesthetic: clamp(verdict.aesthetic),
    tuff: clamp(verdict.tuff),
    aesthetic_breakdown: {
      cohesion: clamp(verdict.aesthetic_breakdown?.cohesion),
      composition: clamp(verdict.aesthetic_breakdown?.composition),
      curation: clamp(verdict.aesthetic_breakdown?.curation),
    },
    tuff_breakdown: {
      mood: clamp(verdict.tuff_breakdown?.mood),
      edge: clamp(verdict.tuff_breakdown?.edge),
      confidence: clamp(verdict.tuff_breakdown?.confidence),
    },
    archetype: String(verdict.archetype || "Certified Civilian"),
    read: stripBanned(String(verdict.read || "")).slice(0, 200),
    strengths: stripBanned(String(verdict.strengths || "")).slice(0, 600),
    improvements: stripBanned(String(verdict.improvements || "")).slice(0, 600),
    token: username
      ? signScore(username, clamp(verdict.aesthetic), clamp(verdict.tuff), String(verdict.archetype))
      : null,
  };

  return NextResponse.json(result);
}
