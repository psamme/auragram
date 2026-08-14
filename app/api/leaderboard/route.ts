import { NextRequest, NextResponse } from "next/server";
import { getBoard, submitEntry } from "@/lib/store";
import { verifyScore } from "@/lib/sign";

const USERNAME_RE = /^[a-z0-9._]{1,30}$/i;

export async function GET() {
  try {
    const board = await getBoard(25);
    return NextResponse.json({ board });
  } catch {
    return NextResponse.json({ board: [] });
  }
}

export async function POST(req: NextRequest) {
  let body: {
    username?: string;
    aesthetic?: number;
    tuff?: number;
    archetype?: string;
    token?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }

  const username = (body.username || "").trim().replace(/^@/, "");
  const aesthetic = Math.round(Number(body.aesthetic));
  const tuff = Math.round(Number(body.tuff));
  const archetype = String(body.archetype || "");

  if (!USERNAME_RE.test(username) || !Number.isFinite(aesthetic) || !Number.isFinite(tuff)) {
    return NextResponse.json({ error: "Invalid entry." }, { status: 400 });
  }
  // Scores are only accepted with a server-issued signature from a real rating.
  if (!verifyScore(username, aesthetic, tuff, archetype, body.token || "")) {
    return NextResponse.json({ error: "Score signature invalid." }, { status: 403 });
  }

  await submitEntry({ u: username, aesthetic, tuff, archetype, t: Date.now() });
  const board = await getBoard(25);
  return NextResponse.json({ board });
}
