# DCC CLASSES

Vite static frontend with Cloudflare Pages Functions AI endpoint.

See `DEPLOYMENT-NOTES.md` for required Production environment variables and deployment/testing instructions.

AI route: `functions/api/ai/solve.js` (`POST /api/ai/solve`). Gemini is primary, with Gemini model fallback and Groq text-only provider fallback.
