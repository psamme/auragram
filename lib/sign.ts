import { createHmac, timingSafeEqual } from "crypto";

const SECRET = process.env.AURAGRAM_SECRET || "dev-secret-change-me";

function payload(u: string, aesthetic: number, tuff: number, archetype: string) {
  return `${u.toLowerCase()}|${aesthetic}|${tuff}|${archetype}`;
}

export function signScore(u: string, aesthetic: number, tuff: number, archetype: string): string {
  return createHmac("sha256", SECRET).update(payload(u, aesthetic, tuff, archetype)).digest("hex");
}

export function verifyScore(
  u: string,
  aesthetic: number,
  tuff: number,
  archetype: string,
  token: string
): boolean {
  const expected = signScore(u, aesthetic, tuff, archetype);
  if (typeof token !== "string" || token.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(token));
}
