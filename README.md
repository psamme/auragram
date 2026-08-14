# Auragram

Upload a screenshot of your Instagram profile and get judged. An AI vision model gives your grid a single Aura score out of 100, broken down into Cohesion, Vibe, and Creativity, plus an archetype and some genuinely unhinged feedback. Signed scores feed a leaderboard.

## Run it

```bash
npm install
cp .env.local.example .env.local   # add your OpenAI API key
npm run dev
```

## Env vars

| Var | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | Required. Pays for the ratings. |
| `OPENAI_MODEL` | Optional. Defaults to `gpt-5-mini`. |
| `AURAGRAM_SECRET` | Signs leaderboard scores so they cannot be faked. Set a random string in production. |
| `AURAGRAM_BUDGET_USD` | Hard spend cap for the rating engine. Defaults to 30. |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Optional. Global leaderboard storage. Falls back to a local file. |

## Notes

Screenshots are compressed in the browser, rated in memory, and never stored. Ratings are rate limited per IP and stop entirely once the budget cap is reached.
