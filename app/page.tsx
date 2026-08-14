"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Verdict = {
  aesthetic: number;
  tuff: number;
  aesthetic_breakdown: { cohesion: number; composition: number; curation: number };
  tuff_breakdown: { mood: number; edge: number; confidence: number };
  archetype: string;
  read: string;
  strengths: string;
  improvements: string;
  token: string | null;
};

type BoardEntry = { u: string; aesthetic: number; tuff: number; archetype: string; t: number };

const USERNAME_RE = /^[a-z0-9._]{1,30}$/i;

function blocks(score: number) {
  const filled = Math.round(score / 10);
  return "#".repeat(filled) + "-".repeat(10 - filled);
}

async function downscale(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not read that image."));
      el.src = url;
    });
    const MAX = 1400;
    const scale = Math.min(1, MAX / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable.");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function Home() {
  const [image, setImage] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [board, setBoard] = useState<BoardEntry[]>([]);
  const [copied, setCopied] = useState("");
  const [boardStatus, setBoardStatus] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch("/api/leaderboard")
      .then((r) => r.json())
      .then((d) => setBoard(d.board || []))
      .catch(() => {});
  }, []);

  const acceptFile = useCallback(async (file: File | undefined | null) => {
    if (!file || !file.type.startsWith("image/")) return;
    setError("");
    setVerdict(null);
    setBoardStatus("");
    try {
      setImage(await downscale(file));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read that image.");
    }
  }, []);

  useEffect(() => {
    const onPaste = (ev: ClipboardEvent) => {
      const item = Array.from(ev.clipboardData?.items || []).find((i) => i.type.startsWith("image/"));
      if (item) acceptFile(item.getAsFile());
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [acceptFile]);

  async function joinBoard(v: Verdict, u: string) {
    if (!v.token || !u) {
      setBoardStatus("Add your username before judging to appear on the leaderboard.");
      return;
    }
    try {
      const res = await fetch("/api/leaderboard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: u,
          aesthetic: v.aesthetic,
          tuff: v.tuff,
          archetype: v.archetype,
          token: v.token,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not join the leaderboard.");
      setBoard(data.board || []);
      setBoardStatus("You are on the leaderboard.");
    } catch (e) {
      setBoardStatus(e instanceof Error ? e.message : "Could not join the leaderboard.");
    }
  }

  async function rate() {
    if (!image || busy) return;
    const u = username.trim().replace(/^@/, "");
    if (u && !USERNAME_RE.test(u)) {
      setError("Usernames are letters, numbers, dots and underscores.");
      return;
    }
    setBusy(true);
    setError("");
    setBoardStatus("");
    try {
      const res = await fetch("/api/rate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image, username: u }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Rating failed. Try again.");
      const v = data as Verdict;
      setVerdict(v);
      setCopied("");
      await joinBoard(v, u);
      setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth" }), 60);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Rating failed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const shareText = verdict
    ? `Auragram\nAesthetic ${verdict.aesthetic}  ${blocks(verdict.aesthetic)}\nTuff ${verdict.tuff}  ${blocks(verdict.tuff)}\n${verdict.archetype}: "${verdict.read}"`
    : "";

  function copyShare() {
    navigator.clipboard
      ?.writeText(shareText)
      .then(() => setCopied("Copied."))
      .catch(() => setCopied("Copy blocked. Select the text and copy manually."));
  }

  return (
    <div className="wrap">
      <header className="hero">
        <h1 className="wordmark">
          Aura<span>gram</span>
        </h1>
        <p className="tagline">Upload a screenshot of your Instagram profile. Get judged.</p>
      </header>

      <section className="card">
        {!image ? (
          <>
            <h2>Your profile</h2>
            <p className="sub">
              Screenshot your profile with the header and grid visible, then drop it here.
            </p>
            <div
              className={`drop${dragOver ? " over" : ""}`}
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                acceptFile(e.dataTransfer.files?.[0]);
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === "Enter" && fileRef.current?.click()}
            >
              <div className="big">Drop your screenshot</div>
              <div className="hint">or click to browse, or paste with Cmd+V</div>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                onChange={(e) => acceptFile(e.target.files?.[0])}
              />
            </div>
          </>
        ) : (
          <div className="shotrow">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="shot" src={image} alt="Your profile screenshot" />
            <div className="shotmeta">
              <span>Compressed in your browser. Rated in memory, never stored.</span>
              <button className="linklike" onClick={() => fileRef.current?.click()}>
                Change screenshot
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                style={{ display: "none" }}
                onChange={(e) => acceptFile(e.target.files?.[0])}
              />
            </div>
          </div>
        )}

        <label htmlFor="username">Instagram username, used for the leaderboard</label>
        <div className="inputrow">
          <span className="at">@</span>
          <input
            id="username"
            type="text"
            value={username}
            maxLength={30}
            placeholder="yourname"
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>

        <div className="actions">
          <button onClick={rate} disabled={!image || busy}>
            {busy ? (
              <>
                <span className="spinner" aria-hidden="true" />
                Judging your profile
              </>
            ) : (
              "Judge my profile"
            )}
          </button>
        </div>
        <p className="error" role="alert">
          {error}
        </p>
      </section>

      {verdict && (
        <section className="card" ref={resultRef} aria-live="polite">
          <div className="scores">
            <div className="score">
              <div className="num">{verdict.aesthetic}</div>
              <div className="lbl">Aesthetic</div>
            </div>
            <div className="score">
              <div className="num">{verdict.tuff}</div>
              <div className="lbl">Tuff</div>
            </div>
          </div>
          <p className="archetype">{verdict.archetype}</p>
          <p className="readline">{verdict.read}</p>

          <div className="bsplit">Aesthetic: cohesion 40, composition 30, curation 30</div>
          <div className="breakdown">
            {(
              [
                ["Cohesion", verdict.aesthetic_breakdown.cohesion],
                ["Composition", verdict.aesthetic_breakdown.composition],
                ["Curation", verdict.aesthetic_breakdown.curation],
              ] as const
            ).map(([name, val]) => (
              <div className="comp" key={name}>
                <span className="name">{name}</span>
                <span className="track">
                  <span className="fill" style={{ width: `${val}%` }} />
                </span>
                <span className="val">{val}</span>
              </div>
            ))}
          </div>
          <div className="bsplit">Tuff: mood 40, edge 30, confidence 30</div>
          <div className="breakdown">
            {(
              [
                ["Mood", verdict.tuff_breakdown.mood],
                ["Edge", verdict.tuff_breakdown.edge],
                ["Confidence", verdict.tuff_breakdown.confidence],
              ] as const
            ).map(([name, val]) => (
              <div className="comp" key={name}>
                <span className="name">{name}</span>
                <span className="track">
                  <span className="fill" style={{ width: `${val}%` }} />
                </span>
                <span className="val">{val}</span>
              </div>
            ))}
          </div>

          <div className="feedback">
            <h3 className="good">What is working</h3>
            <p>{verdict.strengths}</p>
            <h3>Room to improve</h3>
            <p>{verdict.improvements}</p>
          </div>

          <div className="actions">
            <button className="quiet" onClick={copyShare}>
              Copy share text
            </button>
            <span className="notice">{boardStatus}</span>
            <span className="notice">{copied}</span>
          </div>
          <div className="sharebox" style={{ marginTop: 16 }}>
            {shareText}
          </div>
        </section>
      )}

      <section className="card">
        <h2>Leaderboard</h2>
        <p className="sub">Ranked by combined score. Names link to the real profile.</p>
        {board.length === 0 ? (
          <div className="board-empty">No verdicts yet.</div>
        ) : (
          <ol className="board">
            {board.map((e, i) => (
              <li key={e.u}>
                <span className="rank">{i + 1}</span>
                <a
                  href={`https://www.instagram.com/${encodeURIComponent(e.u)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  @{e.u}
                </a>
                <span className="arch">{e.archetype}</span>
                <span className="sc">
                  <strong>{e.aesthetic + e.tuff}</strong> ({e.aesthetic}/{e.tuff})
                </span>
              </li>
            ))}
          </ol>
        )}
        <p className="auditnote">
          Leaderboard entries require a signed verdict from the rating engine, so scores cannot be
          faked.
        </p>
      </section>

      <footer>
        <p>
          Screenshots are compressed in your browser, rated in memory, and never stored. Same rubric
          for everyone.
        </p>
      </footer>
    </div>
  );
}
