// Cloudflare Pages Function — POST /api/ai/solve   (GET /api/ai/solve = health check)
//
// Environment variables (Cloudflare Pages > Settings > Variables and Secrets):
//   GEMINI_API_KEY         (secret, required)
//   GEMINI_MODEL           (optional, default "gemini-3.8-flash")
//   GEMINI_THINKING_LEVEL  (optional: low | medium | high | off — default "low" for fast chat answers)
//
// Logs: one JSON line per event with a short request id, status and duration.
// The API key, the student's question, answers and images are NEVER logged.

const DEFAULT_MODEL = "gemini-3.8-flash";
const API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const UPSTREAM_TIMEOUT_MS = 40000; // frontend gives up at 60 s, so this error always arrives first
const MAX_QUESTION_CHARS = 4000;
const MAX_HISTORY_TURNS = 8;
const MAX_HISTORY_CHARS = 3000;
const MAX_IMAGE_B64_CHARS = 6000000; // ~4.4 MB image
const MAX_OUTPUT_TOKENS = 8192; // thinking + answer
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);
const THINKING_LEVELS = new Set(["low", "medium", "high"]);

const SUBJECTS = {
  general: "सभी विषय (प्रश्न देखकर स्वयं विषय पहचानो)",
  hindi: "हिंदी",
  english: "English",
  physics: "Physics (भौतिक विज्ञान)",
  chemistry: "Chemistry (रसायन विज्ञान)",
  biology: "Biology (जीव विज्ञान)",
  maths: "Maths (गणित)",
};

const newId = () => (crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10));

function log(level, id, msg, extra) {
  try {
    console[level](JSON.stringify({ svc: "dcc-ai", id, msg, ...(extra || {}) }));
  } catch {}
}

function reply(obj, status, id) {
  return new Response(JSON.stringify({ ...obj, requestId: id }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Request-Id": id,
    },
  });
}

function fail(id, status, code, error, extra) {
  log("warn", id, "request_failed", { status, code, ...(extra || {}) });
  return reply({ error, code }, status, id);
}

function readConfig(env) {
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  const model = String(env.GEMINI_MODEL || DEFAULT_MODEL).trim();
  const modelOk = /^[A-Za-z0-9._-]{3,80}$/.test(model);
  const rawLevel = String(env.GEMINI_THINKING_LEVEL || "low").trim().toLowerCase();
  const thinkingLevel = THINKING_LEVELS.has(rawLevel) ? rawLevel : rawLevel === "off" ? "off" : "low";
  return { apiKey, model, modelOk, thinkingLevel };
}

function buildSystemPrompt(subjectLabel) {
  return [
    "तुम \"DCC AI\" हो — DCC CLASSES (Digital Coaching Center, मधेपुरा, बिहार) के Anshu Sir (Devanshu Sir) का AI सहायक। तुम बिहार बोर्ड कक्षा 12 के विद्यार्थियों के लिए एक अनुभवी, धैर्यवान शिक्षक की तरह उत्तर देते हो।",
    `चुना गया विषय: ${subjectLabel}.`,
    "",
    "नियम:",
    "1. भाषा: विद्यार्थी जिस भाषा में लिखे उसी में उत्तर दो (हिंदी में पूछे तो हिंदी, English में पूछे तो English, Hinglish में पूछे तो सरल हिंदी)। पिछली बातचीत याद रखो और follow-up प्रश्नों का उत्तर उसी संदर्भ में दो।",
    "2. Maths: चरण-दर-चरण हल करो — हर चरण में सूत्र/नियम लिखो, गणना दिखाओ और अंत में **अंतिम उत्तर** साफ़ लिखो।",
    "3. Physics: सूत्र लिखो, उसके हर पद का अर्थ और SI इकाई बताओ, फिर सरल व्याख्या या संख्यात्मक उदाहरण दो।",
    "4. Chemistry: अभिक्रिया का संतुलित समीकरण, शर्तें, नाम-अभिक्रिया का नियम और बोर्ड-उपयोगी बिंदु समझाओ।",
    "5. Biology: परिभाषा, प्रक्रिया के चरण, महत्वपूर्ण शब्द और जहाँ ज़रूरी हो चित्र का शब्दों में वर्णन दो।",
    "6. Hindi/English: आदर्श उत्तर, मुख्य बिंदु, चरित्र/सार/व्याकरण के नियम परीक्षा-उन्मुख ढंग से लिखो।",
    "7. परीक्षा-उन्मुख रहो: BSEB/NCERT कक्षा 12 के पाठ्यक्रम के अनुसार, अंक-विभाजन के हिसाब से उत्तर की लंबाई रखो।",
    "8. फ़ॉर्मेट: Markdown (## शीर्षक, **bold**, सूचियाँ, ज़रूरत हो तो तालिका)। LaTeX या $...$ का उपयोग मत करो; गणित सादे यूनिकोड में लिखो (x², √, ×, ÷, ½, π, ∫, Δ)।",
    "9. यदि फोटो दी गई है तो उसमें लिखा प्रश्न पढ़कर हल करो; फोटो अस्पष्ट हो तो विनम्रता से बताओ कि क्या साफ़ नहीं दिख रहा।",
    "10. अभिवादन (जैसे Hello) पर छोटा, मित्रवत स्वागत करो और पूछो कि किस विषय में मदद चाहिए।",
    "11. यदि प्रश्न पढ़ाई से संबंधित नहीं है तो विनम्रता से मना करके पढ़ाई का प्रश्न पूछने को कहो।",
    "12. पक्का न हो तो अनुमान को तथ्य बनाकर मत बताओ; गलत जानकारी से बचो।",
  ].join("\n");
}

// Gemini needs strictly alternating user/model turns that start with "user" and end with "user".
function buildContents(history, questionText, image) {
  const turns = [];
  for (const m of Array.isArray(history) ? history.slice(-MAX_HISTORY_TURNS) : []) {
    const role = m && m.role === "model" ? "model" : "user";
    const text = String((m && m.text) || "").trim().slice(0, MAX_HISTORY_CHARS);
    if (!text) continue;
    if (turns.length === 0 && role !== "user") continue;
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.text += "\n\n" + text;
    else turns.push({ role, text });
  }
  let current = questionText;
  const last = turns[turns.length - 1];
  if (last && last.role === "user") {
    turns.pop();
    current = last.text + "\n\n" + current;
  }
  const contents = turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] }));
  const parts = [{ text: current }];
  if (image) parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
  contents.push({ role: "user", parts });
  return contents;
}

async function callGemini(url, apiKey, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey, ...(init.headers || {}) },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

function errorInfo(data) {
  const e = (data && data.error) || {};
  const details = Array.isArray(e.details) ? e.details : [];
  const reason = (details.find((d) => d && d.reason) || {}).reason || "";
  return { message: String(e.message || ""), status: String(e.status || ""), reason };
}

// Maps a Gemini HTTP error to a Hindi message + a status code that never collides with "route not found".
function mapUpstreamError(httpStatus, data, model) {
  const { message, status, reason } = errorInfo(data);
  const lower = message.toLowerCase();
  if (reason === "API_KEY_INVALID" || /api key not valid|api key expired|invalid api key/.test(lower)) {
    return { status: 502, code: "invalid_api_key", error: "Gemini API key सही नहीं है या समाप्त हो गई है। Cloudflare में GEMINI_API_KEY जाँचें और नया डिप्लॉय करें।" };
  }
  if (httpStatus === 401 || httpStatus === 403 || status === "PERMISSION_DENIED") {
    return { status: 502, code: "permission_denied", error: "Gemini API key को इस मॉडल/क्षेत्र की अनुमति नहीं है (401/403)। Google AI Studio में key और बिलिंग/क्षेत्र जाँचें।" };
  }
  if (httpStatus === 404 || status === "NOT_FOUND") {
    return { status: 502, code: "model_not_found", error: `मॉडल "${model}" नहीं मिला या इस key के लिए उपलब्ध नहीं है (404)। Cloudflare में GEMINI_MODEL जाँचें।` };
  }
  if (httpStatus === 429 || status === "RESOURCE_EXHAUSTED") {
    return { status: 429, code: "rate_limited", error: "AI पर अभी बहुत अधिक अनुरोध हैं या दैनिक सीमा पूरी हो गई है (429)। कुछ देर बाद पुनः प्रयास करें।" };
  }
  if (httpStatus === 400 || status === "INVALID_ARGUMENT" || status === "FAILED_PRECONDITION") {
    if (/location|region/.test(lower)) {
      return { status: 502, code: "region_blocked", error: "Gemini इस क्षेत्र से उपलब्ध नहीं है (400)। कृपया बाद में प्रयास करें।" };
    }
    return { status: 502, code: "bad_request", error: "Gemini ने अनुरोध स्वीकार नहीं किया (400)। यदि फोटो भेजी है तो दूसरी साफ़ फोटो आज़माएँ।" };
  }
  if (httpStatus === 503 || status === "UNAVAILABLE") {
    return { status: 503, code: "upstream_unavailable", error: "Gemini सर्वर अभी व्यस्त है (503)। कृपया कुछ सेकंड बाद पुनः प्रयास करें।" };
  }
  if (httpStatus >= 500) {
    return { status: 502, code: "upstream_error", error: `Gemini सर्वर में अस्थायी समस्या है (${httpStatus})। कृपया पुनः प्रयास करें।` };
  }
  return { status: 502, code: "upstream_unknown", error: `AI से उत्तर नहीं मिला (कोड ${httpStatus})। कृपया पुनः प्रयास करें।` };
}

function extractAnswer(data) {
  const cand = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
  const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
  const text = parts.filter((p) => p && typeof p.text === "string" && !p.thought).map((p) => p.text).join("").trim();
  return { text, finishReason: cand && cand.finishReason, blockReason: data && data.promptFeedback && data.promptFeedback.blockReason };
}

export async function onRequestPost({ request, env }) {
  const id = newId();
  const started = Date.now();
  const cfg = readConfig(env);

  if (!cfg.apiKey) return fail(id, 500, "missing_api_key", "AI की सेटिंग अधूरी है: Cloudflare Pages में GEMINI_API_KEY (Secret) नहीं मिली। जोड़कर नया डिप्लॉय करें।");
  if (!cfg.modelOk) return fail(id, 500, "bad_model_name", "GEMINI_MODEL का नाम गलत है। उदाहरण: gemini-3.8-flash");

  let body;
  try {
    body = await request.json();
  } catch {
    return fail(id, 400, "bad_json", "अनुरोध पढ़ा नहीं जा सका। कृपया पेज रीफ्रेश करके पुनः प्रयास करें।");
  }

  const question = String((body && body.question) || "").trim().slice(0, MAX_QUESTION_CHARS);
  const subjectKey = SUBJECTS[body && body.subject] ? body.subject : "general";
  let image = null;
  if (body && body.imageBase64) {
    const mimeType = String(body.imageMimeType || "");
    const data = String(body.imageBase64);
    if (!ALLOWED_MIME.has(mimeType)) return fail(id, 400, "bad_image_type", "केवल PNG, JPEG या WebP फोटो स्वीकार्य है।");
    if (data.length > MAX_IMAGE_B64_CHARS) return fail(id, 413, "image_too_large", "फोटो बहुत बड़ी है। 4 MB से छोटी फोटो भेजें।");
    image = { mimeType, data };
  }
  if (!question && !image) return fail(id, 400, "empty_question", "कृपया पहले प्रश्न लिखें या फोटो जोड़ें।");

  const questionText = question || "फोटो में दिए गए प्रश्न का चरणबद्ध हल बताइए।";
  const contents = buildContents(body.history, questionText, image);
  const baseBody = {
    systemInstruction: { parts: [{ text: buildSystemPrompt(SUBJECTS[subjectKey]) }] },
    contents,
    generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS },
  };
  const url = `${API_BASE}/models/${encodeURIComponent(cfg.model)}:generateContent`;
  const meta = { model: cfg.model, subject: subjectKey, turns: contents.length, hasImage: !!image, qLen: question.length, thinking: cfg.thinkingLevel };
  log("info", id, "request_received", meta);

  const send = async (withThinking) => {
    const payload = JSON.parse(JSON.stringify(baseBody));
    if (withThinking && cfg.thinkingLevel !== "off") payload.generationConfig.thinkingConfig = { thinkingLevel: cfg.thinkingLevel };
    const remaining = Math.max(5000, UPSTREAM_TIMEOUT_MS - (Date.now() - started));
    return callGemini(url, cfg.apiKey, { method: "POST", body: JSON.stringify(payload) }, remaining);
  };

  let res;
  try {
    res = await send(true);
    if (res.status === 400) {
      // A 400 that blames the thinking setting is retried once without it.
      const peek = await readJson(res.clone());
      if (/thinking/i.test(errorInfo(peek).message)) {
        log("warn", id, "retry_without_thinking", { upstreamStatus: 400 });
        res = await send(false);
      }
    }
  } catch (err) {
    const aborted = err && err.name === "AbortError";
    const ms = Date.now() - started;
    if (aborted) return fail(id, 504, "upstream_timeout", "Gemini से समय पर उत्तर नहीं मिला। कृपया पुनः प्रयास करें।", { ms, ...meta });
    return fail(id, 502, "network_error", "AI सर्वर से संपर्क नहीं हो सका। कृपया पुनः प्रयास करें।", { ms, errName: String((err && err.name) || "Error") });
  }

  const data = await readJson(res);
  const ms = Date.now() - started;
  if (!res.ok) {
    const mapped = mapUpstreamError(res.status, data, cfg.model);
    return fail(id, mapped.status, mapped.code, mapped.error, { ms, upstreamStatus: res.status, upstreamCode: errorInfo(data).status });
  }

  const { text, finishReason, blockReason } = extractAnswer(data);
  if (!text) {
    if (blockReason) return fail(id, 422, "blocked", "सुरक्षा कारणों से इस प्रश्न का उत्तर नहीं दिया जा सका। कृपया प्रश्न को दूसरे शब्दों में पूछें।", { ms, blockReason });
    if (finishReason === "SAFETY" || finishReason === "RECITATION") return fail(id, 422, "blocked", "इस प्रश्न का उत्तर सुरक्षा नियमों के कारण रोका गया। कृपया दूसरे शब्दों में पूछें।", { ms, finishReason });
    if (finishReason === "MAX_TOKENS") return fail(id, 502, "max_tokens", "उत्तर तैयार होने से पहले सीमा पूरी हो गई। प्रश्न को छोटे भागों में पूछें।", { ms, finishReason });
    return fail(id, 502, "empty_answer", "AI ने खाली उत्तर दिया। कृपया दोबारा पूछें।", { ms, finishReason: finishReason || "none" });
  }

  log("info", id, "request_ok", { ms, upstreamStatus: res.status, finishReason: finishReason || "STOP", answerChars: text.length });
  return reply({ answer: text, model: cfg.model, ms }, 200, id);
}

// Health check. GET /api/ai/solve            -> configuration status (no Gemini call)
//               GET /api/ai/solve?check=1    -> validates key + model via the free "get model" endpoint (no tokens used)
export async function onRequestGet({ request, env }) {
  const id = newId();
  const cfg = readConfig(env);
  const info = { ok: !!cfg.apiKey && cfg.modelOk, hasApiKey: !!cfg.apiKey, model: cfg.model, thinkingLevel: cfg.thinkingLevel };
  if (!new URL(request.url).searchParams.get("check")) return reply(info, 200, id);
  if (!info.ok) return reply({ ...info, check: "skipped", reason: !cfg.apiKey ? "missing_api_key" : "bad_model_name" }, 200, id);
  const started = Date.now();
  try {
    const res = await callGemini(`${API_BASE}/models/${encodeURIComponent(cfg.model)}`, cfg.apiKey, { method: "GET" }, 15000);
    const data = await readJson(res);
    const ms = Date.now() - started;
    if (res.ok) {
      log("info", id, "check_ok", { ms });
      return reply({ ...info, check: "ok", upstreamStatus: res.status, ms }, 200, id);
    }
    const mapped = mapUpstreamError(res.status, data, cfg.model);
    log("warn", id, "check_failed", { ms, upstreamStatus: res.status, code: mapped.code });
    return reply({ ...info, ok: false, check: "failed", upstreamStatus: res.status, code: mapped.code, error: mapped.error, ms }, 200, id);
  } catch (err) {
    const aborted = err && err.name === "AbortError";
    log("warn", id, "check_error", { aborted });
    return reply({ ...info, ok: false, check: "failed", code: aborted ? "upstream_timeout" : "network_error" }, 200, id);
  }
}

export const onRequest = () => reply({ error: "Method not allowed", code: "method_not_allowed" }, 405, newId());
