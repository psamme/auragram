import { createHmac, timingSafeEqual } from "crypto";

const SECRET = process.env.AURAGRAM_SECRET || "dev-secret-change-me";

function payload(u: string, aura: number, archetype: string) {
  return `${u.toLowerCase()}|${aura}|${archetype}`;
}

export function signScore(u: string, aura: number, archetype: string): string {
  return createHmac("sha256", SECRET).update(payload(u, aura, archetype)).digest("hex");
}

export function verifyScore(u: string, aura: number, archetype: string, token: string): boolean {
  const expected = signScore(u, aura, archetype);
  if (typeof token !== "string" || token.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(token));
}
