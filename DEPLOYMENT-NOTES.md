# DCC CLASSES – AI update deployment notes

## What changed
- Preserved the existing website HTML, CSS, images, and AI UI.
- Set the default primary model to `gemini-3.1-flash-lite` (the higher RPM model shown in your AI Studio screenshot).
- Set `gemini-3.8-flash` as the single fallback model.
- Limited each student request to at most two upstream model calls (primary + one fallback), instead of up to four calls.
- Reduced the backend request budget to 26 seconds and per-model timeout to 11 seconds to avoid long waits and edge cancellations.
- Reduced maximum generated output tokens to 3072 to control latency and usage.
- Reduced the frontend abort timeout to 35 seconds.

## Cloudflare Pages environment variables
Keep `GEMINI_API_KEY` as a Secret. Do not put it in GitHub or frontend code.
Set these Production variables:
- `GEMINI_MODEL` = `gemini-3.1-flash-lite`
- `GEMINI_FALLBACK_MODELS` = `gemini-3.8-flash`
- `GEMINI_THINKING_LEVEL` = `low`

If `GEMINI_FALLBACK_MODELS` is already present, edit it; do not create a duplicate. After saving variables, create a new Production deployment.

## Important capacity limitation
This update reduces avoidable retries and chooses the higher-RPM model shown in the supplied AI Studio screenshot. It does NOT create a shared global queue or raise Google's quota. With a 15 RPM free-tier limit, 500 students cannot all receive immediate answers if they submit together. A true shared queue needs a shared Cloudflare service (for example Durable Objects/Queues) and its own binding/configuration; API provider quotas still apply. Do not promise 500 simultaneous instant answers on the free tier.

## Validation
Run `node --check functions/api/ai/solve.js` and `node --check assets/index-dccv2.js`. Then test one prompt, two devices at once, a follow-up prompt, and an image prompt. Check Cloudflare Pages Function logs for upstream status and request ID.
