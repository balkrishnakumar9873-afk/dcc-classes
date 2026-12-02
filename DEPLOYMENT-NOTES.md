# DCC CLASSES — AI backend deployment

## API route
- `POST /api/ai/solve` — asks the AI and returns `{ answer, model, provider, fallback, requestId }`.
- `GET /api/ai/solve` — reports which provider keys are configured (never returns key values).
- `GET /api/ai/solve?check=1` — checks configured Gemini model availability without generating tokens.

## Provider order
1. Gemini primary model: `GEMINI_MODEL` (default `gemini-3.1-flash-lite`).
2. Gemini fallback model(s): `GEMINI_FALLBACK_MODELS` (default `gemini-3.8-flash`).
3. Groq text fallback: `GROQ_MODEL` (default `llama-3.3-70b-versatile`).

Groq is attempted only after Gemini fails and only for text questions. The configured Groq model is text-only, so image questions remain on Gemini. Provider quotas and rate limits still apply; fallback does not guarantee uninterrupted service or 500 simultaneous instant answers.

## Cloudflare Pages → Settings → Variables and secrets → Production
Keep these as **Secret**:
- `GEMINI_API_KEY`
- `GROQ_API_KEY`

Optional **Text** variables:
- `GEMINI_MODEL` = `gemini-3.1-flash-lite`
- `GEMINI_FALLBACK_MODELS` = `gemini-3.8-flash`
- `GEMINI_THINKING_LEVEL` = `low`
- `GROQ_MODEL` = `llama-3.3-70b-versatile`

Do not put API keys in frontend JavaScript, HTML, GitHub, or screenshots.

## Important Cloudflare token note
`CLOUDFLARE_API_TOKEN` is an account-management/deployment credential. This Pages runtime backend does not need it. Do **not** store a Pages Write token as a production application variable. Remove `CLOUDFLARE_API_TOKEN` from this Pages project's Variables and secrets. If using CI/CD later, store a narrowly scoped token in the CI provider's encrypted secrets instead. `CLOUDFLARE_ACCOUNT_ID` is also not needed by this AI route.

## Deploy and test
1. Commit/upload this ZIP's project files to the `dcc-classes` GitHub repository, preserving the existing project root.
2. Ensure Cloudflare Pages builds the Vite project as configured (output directory `dist`) and deploys the `functions/` directory from the repository root.
3. Confirm `GEMINI_API_KEY` and `GROQ_API_KEY` are set as Secrets in the Production environment; save and trigger a new deployment.
4. Open `/api/ai/solve` on the live site. It should return JSON with `hasApiKey` and `hasGroqApiKey` booleans, not the secrets.
5. Test a normal text question, a follow-up question, and an image question. Check Pages → Logs/Functions for request IDs and provider events.

## Capacity note
This is provider fallback, not a shared request queue. Actual concurrency depends on Cloudflare limits and the Gemini/Groq account quotas. Do not promise 500 concurrent instant responses on free tiers.
