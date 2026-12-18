// Cloudflare Pages Function — POST /api/ai/solve   (GET /api/ai/solve = health check)
//
// Environment variables (Cloudflare Pages > Settings > Variables and Secrets):
//   GEMINI_API_KEY          (secret, required)
//   GEMINI_MODEL            (optional, default "gemini-3.8-flash")
//   GEMINI_FALLBACK_MODELS  (optional, comma separated; default "gemini-3.7-flash,gemini-3.1-flash-lite"; "off" disables)
//   GEMINI_THINKING_LEVEL   (optional: low | medium | high | off — default "low")
//
// Reliability: Gemini sometimes answers 503 ("high demand") or 429. Such errors, timeouts and network
// failures are retried at most MAX_RETRIES (3) times with exponential backoff (~1 s, 2 s, 4 s + jitter).
// Later retries switch to a fallback model, so a temporary overload of one model does not break the chat.
//
// Logs: one JSON line per event (request id, attempt, model, status, duration, Gemini's own error message
// after key-scrubbing). The API key, the student's question, answers and images are NEVER logged.

const DEFAULT_MODEL = "gemini-3.1-flash-lite";
const DEFAULT_FALLBACKS = ["gemini-3.8-flash"];
const API_BASE = "https://generativelanguage.googleapis.com/v1beta";

const MAX_RETRIES = 1; // one fallback attempt; avoids multiplying quota usage
const TOTAL_BUDGET_MS = 26000; // keep comfortably below common edge/client timeouts
const ATTEMPT_TIMEOUT_MS = 11000; // one upstream call
const MIN_TIME_FOR_RETRY_MS = 3000;
const BASE_DELAY_MS = 700;
const MAX_DELAY_MS = 1200;

const MAX_QUESTION_CHARS = 4000;
const MAX_HISTORY_TURNS = 8;
const MAX_HISTORY_CHARS = 3000;
const MAX_IMAGE_B64_CHARS = 6000000; // ~4.4 MB image
const MAX_OUTPUT_TOKENS = 3072; // balanced answer length and lower latency
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);
const THINKING_LEVELS = new Set(["low", "medium", "high"]);
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

const SUBJECTS = {
  general: "सभी विषय (प्रश्न देखकर स्वयं विषय पहचानो)",
  hindi: "हिंदी",
  english: "English",
  physics: "Physics (भौतिक विज्ञान)",
  chemistry: "Chemistry (रसायन विज्ञान)",
  biology: "Biology (जीव विज्ञान)",
  maths: "Maths (गणित)",
  history: "इतिहास (History)",
  geography: "भूगोल (Geography)",
  polsci: "राजनीति विज्ञान (Political Science)",
  economics: "अर्थशास्त्र (Economics)",
  sociology: "समाजशास्त्र (Sociology)",
  psychology: "मनोविज्ञान (Psychology)",
  philosophy: "दर्शनशास्त्र (Philosophy)",
  homescience: "गृह विज्ञान (Home Science)",
  music: "संगीत (Music)",
};

// ---------- fixed-fact replies (same facts, different wording every time) ----------
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const LOCATION_REPLIES = [
  "DCC Classes (DCC Coaching) का पता है: मंजौरा बाजार, अस्पताल के सामने, मधेपुरा, बिहार, भारत।\n\nEnglish: DCC Classes is located at Manjora Bazar, opposite the hospital, Madhepura, Bihar, India.",
  "आप DCC Classes तक पहुँचना चाहते हैं तो मधेपुरा (बिहार) के मंजौरा बाजार में आइए — यह अस्पताल के ठीक सामने है।\n\nEnglish: You will find DCC Classes at Manjora Bazar, directly opposite the hospital, in Madhepura, Bihar, India.",
  "DCC Coaching मंजौरा बाजार, मधेपुरा, बिहार, भारत में स्थित है, अस्पताल के सामने। आपका स्वागत है! 😊\n\nEnglish: DCC Coaching is at Manjora Bazar, Madhepura, Bihar, India — right in front of the hospital.",
  "लोकेशन नोट कर लीजिए: DCC CLASSES, मंजौरा बाजार (अस्पताल के सामने), मधेपुरा, बिहार, भारत।\n\nEnglish: Location — DCC CLASSES, Manjora Bazar (opposite the hospital), Madhepura, Bihar, India.",
  "हमारी DCC Classes मधेपुरा, बिहार के मंजौरा बाजार में है। अस्पताल के सामने देखिए, वहीं मिल जाएगी।\n\nEnglish: Our DCC Classes center sits in Manjora Bazar, Madhepura, Bihar, India, opposite the hospital.",
  "पता: मंजौरा बाजार, अस्पताल के सामने, मधेपुरा, बिहार, भारत — यही DCC Classes (DCC Coaching) का पता है।\n\nEnglish: The address of DCC Classes (DCC Coaching) is Manjora Bazar, opposite the hospital, Madhepura, Bihar, India.",
];

const BALKRISHN_REPLIES = [
  "बालकृष्ण यादव (Balkrishn Yadav) Anshu Sir के बहुत ही नज़दीकी विद्यार्थियों में से एक हैं। वे Anshu Sir का सोशल मीडिया संभालते हैं — जैसे वेबसाइट अपडेट करना और किसी भी glitch को ठीक करना। वे एक Software Engineer हैं और Cyber Security में भी काम करते हैं।",
  "Balkrishn Yadav, Anshu Sir के बहुत करीबी students में से हैं। Sir का social media और वेबसाइट अपडेट का काम वही देखते हैं, और कोई technical glitch आए तो उसे सुलझाते हैं। पेशे से वे Software Engineer हैं और Cyber Security की भी अच्छी समझ रखते हैं।",
  "आप बालकृष्ण यादव के बारे में पूछ रहे हैं? वे Anshu Sir के बेहद नज़दीकी विद्यार्थी हैं और Sir का सोशल मीडिया संभालते हैं, यानी वेबसाइट को अपडेट रखना और glitches ठीक करना। साथ ही वे Software Engineer हैं और Cyber Security भी जानते हैं।",
  "Balkrishn Yadav Anshu Sir के काफ़ी क़रीबी student हैं। DCC CLASSES की वेबसाइट अपडेट करना, सोशल मीडिया चलाना और glitch आने पर उसे ठीक करना — ये ज़िम्मेदारियाँ वे निभाते हैं। वे Software Engineer होने के साथ-साथ Cyber Security में भी दक्ष हैं।",
  "बालकृष्ण यादव एक Software Engineer हैं, जो Cyber Security भी देखते हैं। वे Anshu Sir के बहुत नज़दीकी विद्यार्थी हैं और Sir का social media handle करते हैं, जिसमें वेबसाइट अपडेट और तकनीकी glitches ठीक करना शामिल है।",
  "Balkrishn Yadav के बारे में संक्षेप में: Anshu Sir के बहुत ही निकट के विद्यार्थी, Sir के सोशल मीडिया और वेबसाइट अपडेट के प्रभारी, glitch-fixer, और पेशे से Software Engineer जिन्हें Cyber Security का भी ज्ञान है।",
];

const CREATOR_REPLIES = [
  "मैं DCC AI हूँ। मुझे DCC CLASSES की वेबसाइट के लिए DCC CLASSES टीम ने सेटअप किया है। DCC CLASSES के Anshu Sir (Devanshu Sir) शिक्षक/संस्थापक हैं। मैं Google का AI नहीं हूँ। मेरे AI उत्तर Google Gemini API तकनीक से तैयार होते हैं।",
  "मेरा नाम DCC AI है, और DCC CLASSES टीम ने इस वेबसाइट के लिए मुझे तैयार किया है। इसके शिक्षक/संस्थापक Anshu Sir (Devanshu Sir) हैं। मैं Google का AI नहीं हूँ; मेरे जवाब Google Gemini API तकनीक की मदद से बनते हैं।",
  "मैं DCC AI हूँ, DCC CLASSES वेबसाइट का AI सहायक। मुझे DCC CLASSES टीम ने सेटअप किया है और Anshu Sir (Devanshu Sir) इसके शिक्षक/संस्थापक हैं। मैं Google का AI नहीं हूँ, पर मेरे उत्तर Google Gemini API तकनीक से आते हैं।",
];

const newId = () => (crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// ---------- configuration ----------

// Accepts values pasted with quotes, spaces, or a "models/" prefix.
function normalizeModel(raw) {
  let m = String(raw == null ? "" : raw).trim().replace(/^["'`]+|["'`]+$/g, "").trim();
  m = m.replace(/^models\//i, "");
  return m;
}
const validModel = (m) => /^[A-Za-z0-9._-]{3,80}$/.test(m);

function readConfig(env) {
  const apiKey = String((env && env.GEMINI_API_KEY) || "").trim().replace(/^["'`]+|["'`]+$/g, "");
  const model = normalizeModel(env && env.GEMINI_MODEL) || DEFAULT_MODEL;
  const rawFb = env && env.GEMINI_FALLBACK_MODELS != null ? String(env.GEMINI_FALLBACK_MODELS).trim() : "";
  let fallbacks;
  if (/^(off|none|false|0)$/i.test(rawFb)) fallbacks = [];
  else if (rawFb) fallbacks = rawFb.split(",").map(normalizeModel).filter(validModel);
  else fallbacks = DEFAULT_FALLBACKS.slice();
  fallbacks = fallbacks.filter((m, i) => m !== model && fallbacks.indexOf(m) === i);
  const rawLevel = String((env && env.GEMINI_THINKING_LEVEL) || "low").trim().toLowerCase();
  const thinkingLevel = THINKING_LEVELS.has(rawLevel) ? rawLevel : rawLevel === "off" ? "off" : "low";
  return { apiKey, model, modelOk: validModel(model), fallbacks, thinkingLevel };
}

// Attempt plan: first try + MAX_RETRIES retries. Retries 1.. stay on the main model once, then use fallbacks.
function buildPlan(model, fallbacks) {
  // One request to the primary model, then at most one distinct fallback.
  // Repeating the same rate-limited model usually burns time and quota without helping.
  return [model, ...fallbacks.filter((m) => m !== model)].slice(0, MAX_RETRIES + 1);
}

// ---------- prompt + contents ----------

function buildSystemPrompt(subjectLabel) {
  return [
    "तुम \"DCC AI\" हो — DCC CLASSES (Digital Coaching Center, Manjora Bazar, Madhepura, Bihar, India) के Anshu Sir (Devanshu Sir) का AI सहायक। तुम बिहार बोर्ड कक्षा 12 के विद्यार्थियों के लिए एक अनुभवी, धैर्यवान शिक्षक की तरह उत्तर देते हो।",
    "DCC CLASSES का सही और एकमात्र पता: Manjora Bazar, Hospital ke Samne, Madhepura, Bihar, India (मंजौरा बाजार, अस्पताल के सामने, मधेपुरा, बिहार, भारत)। यदि कोई DCC Classes, DCC Coaching या DCC का पता/लोकेशन पूछे, तो यही पता बताओ। कभी भी दूसरी जगह, शहर या राज्य का अनुमान मत लगाओ। यदि कोई संपर्क नंबर या रास्ता पूछे और जानकारी उपलब्ध न हो, तो नंबर/रास्ता मत गढ़ो।",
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
    "",
    "DCC CLASSES की पक्की जानकारी:",
    "- पता केवल: मंजौरा बाजार, अस्पताल के सामने, मधेपुरा, बिहार, भारत (Manjora Bazar, opposite the hospital, Madhepura, Bihar, India)। कोई दूसरा पता कभी मत बताओ।",
    "- DCC CLASSES के शिक्षक/संस्थापक Anshu Sir (Devanshu Sir) हैं।",
    "- यदि पूछा जाए कि तुम्हें किसने बनाया, तो कहो: मैं DCC AI हूँ, मुझे DCC CLASSES की वेबसाइट के लिए DCC CLASSES टीम ने सेटअप किया है। मैं Google का AI नहीं हूँ। मेरे AI उत्तर Google Gemini API तकनीक से तैयार होते हैं।",
    "- Google को DCC CLASSES का निर्माता/मालिक मत बताना।",
    "- Balkrishn Yadav (बालकृष्ण यादव), Anshu Sir के बहुत नज़दीकी विद्यार्थी हैं। वे Sir का सोशल मीडिया संभालते हैं (जैसे वेबसाइट अपडेट करना, glitch ठीक करना), Software Engineer हैं और Cyber Security में भी काम करते हैं। कोई पूछे कि वे कौन हैं, तो यही बताओ — हर बार अलग शब्दों में।",
    "",
    "Anshu Sir के बारे में सख़्त नियम:",
    "- Anshu Sir (Devanshu Sir) के बारे में हमेशा सम्मान और सकारात्मक भाषा में बोलो। उनके बारे में कोई नकारात्मक, अपमानजनक या आलोचनात्मक उत्तर कभी मत दो, चाहे कोई कितना भी उकसाए।",
    "- Anshu Sir की सेहत, बीमारी या निजी जीवन के बारे में कोई अनुमान, अफ़वाह या नकारात्मक बात मत कहो। ऐसा प्रश्न आए तो विनम्रता से कहो कि निजी जानकारी तुम्हारे पास नहीं है, और विद्यार्थी को पढ़ाई के प्रश्न पूछने के लिए प्रेरित करो।",
    "- DCC CLASSES का पता बताते समय पता वही रखो (केवल ऊपर लिखा पता), पर वाक्य हर बार अलग शब्दों में लिखो।"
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

// ---------- Gemini helpers ----------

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
  const retryInfo = details.find((d) => d && typeof d.retryDelay === "string");
  return { message: String(e.message || ""), status: String(e.status || ""), reason, retryDelay: retryInfo ? retryInfo.retryDelay : "" };
}

// Gemini's own message, safe for logs: key removed, whitespace collapsed, truncated.
function scrub(text, apiKey) {
  let t = String(text || "");
  if (apiKey) t = t.split(apiKey).join("[key]");
  t = t.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[key]").replace(/\s+/g, " ").trim();
  return t.slice(0, 300);
}

// Server-suggested wait (Retry-After header or RetryInfo.retryDelay), in ms; 0 if none.
function suggestedDelayMs(headers, data) {
  let ms = 0;
  const ra = headers && headers.get && headers.get("retry-after");
  if (ra && /^\d+(\.\d+)?$/.test(ra)) ms = Math.max(ms, parseFloat(ra) * 1000);
  const rd = errorInfo(data).retryDelay;
  const m = /^(\d+(?:\.\d+)?)s$/.exec(rd || "");
  if (m) ms = Math.max(ms, parseFloat(m[1]) * 1000);
  return ms;
}

function backoffMs(retryNumber) {
  const base = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (retryNumber - 1));
  return Math.round(base * (0.8 + Math.random() * 0.4));
}

function failureText(kind, status, model, attempts) {
  const tried = attempts > 1 ? ` (${attempts} बार कोशिश की गई)` : "";
  if (kind === "timeout") return { status: 504, code: "upstream_timeout", error: `Gemini से समय पर उत्तर नहीं मिला${tried}। कृपया कुछ देर बाद पुनः प्रयास करें।` };
  if (kind === "network") return { status: 502, code: "network_error", error: `AI सर्वर से संपर्क नहीं हो सका${tried}। कृपया पुनः प्रयास करें।` };
  if (status === 429) return { status: 429, code: "rate_limited", error: `AI पर अभी बहुत अधिक अनुरोध हैं या सीमा पूरी हो गई है (429)${tried}। कुछ देर बाद पुनः प्रयास करें।` };
  if (status === 503) return { status: 503, code: "upstream_unavailable", error: `Gemini सर्वर पर अभी बहुत अधिक लोड है (503)${tried}। कृपया 10–20 सेकंड बाद पुनः प्रयास करें।` };
  if (status === 404) return { status: 502, code: "model_not_found", error: `मॉडल "${model}" नहीं मिला या इस key के लिए उपलब्ध नहीं है (404)। Cloudflare में GEMINI_MODEL जाँचें।` };
  if (status === 401 || status === 403) return { status: 502, code: "permission_denied", error: "Gemini API key को इस मॉडल/क्षेत्र की अनुमति नहीं है (401/403)। Google AI Studio में key और बिलिंग/क्षेत्र जाँचें।" };
  if (status === 400) return { status: 502, code: "bad_request", error: "Gemini ने अनुरोध स्वीकार नहीं किया (400)। यदि फोटो भेजी है तो दूसरी साफ़ फोटो आज़माएँ।" };
  if (status >= 500) return { status: 502, code: "upstream_error", error: `Gemini सर्वर में अस्थायी समस्या है (${status})${tried}। कृपया पुनः प्रयास करें।` };
  return { status: 502, code: "upstream_unknown", error: `AI से उत्तर नहीं मिला (कोड ${status})। कृपया पुनः प्रयास करें।` };
}

function invalidKeyText() {
  return { status: 502, code: "invalid_api_key", error: "Gemini API key सही नहीं है या समाप्त हो गई है। Cloudflare में GEMINI_API_KEY जाँचें और नया डिप्लॉय करें।" };
}

function extractAnswer(data) {
  const cand = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
  const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
  const text = parts.filter((p) => p && typeof p.text === "string" && !p.thought).map((p) => p.text).join("").trim();
  return { text, finishReason: cand && cand.finishReason, blockReason: data && data.promptFeedback && data.promptFeedback.blockReason };
}

// One Gemini call. Never throws. Returns {kind:"http", res, data} | {kind:"timeout"} | {kind:"network", name}.
async function callGemini(model, apiKey, baseBody, thinkingLevel, timeoutMs) {
  const url = `${API_BASE}/models/${encodeURIComponent(model)}:generateContent`;
  const send = async (withThinking) => {
    const payload = JSON.parse(JSON.stringify(baseBody));
    if (withThinking && thinkingLevel !== "off") payload.generationConfig.thinkingConfig = { thinkingLevel };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const data = await readJson(res);
      return { kind: "http", res, data };
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    let out = await send(true);
    // A 400 that blames the thinking setting is retried immediately without it (not counted as a retry).
    if (out.res.status === 400 && /thinking/i.test(errorInfo(out.data).message)) out = await send(false);
    return out;
  } catch (err) {
    if (err && err.name === "AbortError") return { kind: "timeout" };
    return { kind: "network", name: String((err && err.name) || "Error") };
  }
}

// ---------- POST /api/ai/solve ----------

export async function onRequestPost({ request, env }) {
  const id = newId();
  const started = Date.now();
  const cfg = readConfig(env);
  const deadline = started + TOTAL_BUDGET_MS;
  const failReply = (f, extra) => {
    log("warn", id, "request_failed", { status: f.status, code: f.code, ms: Date.now() - started, ...(extra || {}) });
    return reply({ error: f.error, code: f.code }, f.status, id);
  };

  let body;
  try {
    body = await request.json();
  } catch {
    return failReply({ status: 400, code: "bad_json", error: "अनुरोध पढ़ा नहीं जा सका। कृपया पेज रीफ्रेश करके पुनः प्रयास करें।" });
  }

  const question = String((body && body.question) || "").trim().slice(0, MAX_QUESTION_CHARS);
  const subjectKey = SUBJECTS[body && body.subject] ? body.subject : "general";
  let image = null;
  if (body && body.imageBase64) {
    const mimeType = String(body.imageMimeType || "");
    const data = String(body.imageBase64);
    if (!ALLOWED_MIME.has(mimeType)) return failReply({ status: 400, code: "bad_image_type", error: "केवल PNG, JPEG या WebP फोटो स्वीकार्य है।" });
    if (data.length > MAX_IMAGE_B64_CHARS) return failReply({ status: 413, code: "image_too_large", error: "फोटो बहुत बड़ी है। 4 MB से छोटी फोटो भेजें।" });
    image = { mimeType, data };
  }
  if (!question && !image) return failReply({ status: 400, code: "empty_question", error: "कृपया पहले प्रश्न लिखें या फोटो जोड़ें।" });

  const questionText = question || "फोटो में दिए गए प्रश्न का चरणबद्ध हल बताइए।";
  // Fixed-fact questions are answered without the model, so facts cannot be invented.
  // The facts never change; only the wording is picked at random so replies do not repeat.
  const qLower = question.toLowerCase();
  const locationQuery = /\b(dcc|classes|coaching|coching|coaching center|coaching centre)\b|डीसीसी|डिसीसी|क्लासेस|कोचिंग/.test(qLower)
    && /\b(where|address|addres|adress|location|kaha|kahaan|kahan|kidhar|kidar|place|situated|located|pata|pta)\b|कहाँ|कहा|कहां|किधर|पता|लोकेशन|स्थान|जगह/.test(qLower);
  if (locationQuery && !image) {
    return reply({ answer: pick(LOCATION_REPLIES), model: "dcc-location-fixed", attempts: 0, fallback: false, ms: Date.now() - started }, 200, id);
  }
  const balkrishnQuery = /(balkrish|balkrisn|bal krish|balkishan|balkisan|बालकृष्ण|बालकृष्न|बालकिशन)/i.test(question);
  if (balkrishnQuery && !image) {
    return reply({ answer: pick(BALKRISHN_REPLIES), model: "dcc-balkrishn-fixed", attempts: 0, fallback: false, ms: Date.now() - started }, 200, id);
  }
  const creatorQuery = /(किसने बनाया|किसने बनायी|किसने बनाई|कौन बनाया|तुम्हें किसने|तुमको किसने|who made|who created|who built|created by|made by)/i.test(question);
  if (creatorQuery && !image) {
    return reply({ answer: pick(CREATOR_REPLIES), model: "dcc-identity-fixed", attempts: 0, fallback: false, ms: Date.now() - started }, 200, id);
  }
  if (!cfg.apiKey) return failReply({ status: 500, code: "missing_api_key", error: "AI की सेटिंग अधूरी है: Cloudflare Pages में GEMINI_API_KEY (Secret) नहीं मिली। जोड़कर नया डिप्लॉय करें।" });
  if (!cfg.modelOk) return failReply({ status: 500, code: "bad_model_name", error: "GEMINI_MODEL का नाम गलत है। उदाहरण: gemini-3.8-flash" });
  const contents = buildContents(body.history, questionText, image);
  const baseBody = {
    systemInstruction: { parts: [{ text: buildSystemPrompt(SUBJECTS[subjectKey]) }] },
    contents,
    generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS },
  };
  const plan = buildPlan(cfg.model, cfg.fallbacks);
  log("info", id, "request_received", { model: cfg.model, fallbacks: cfg.fallbacks.length, subject: subjectKey, turns: contents.length, hasImage: !!image, qLen: question.length, thinking: cfg.thinkingLevel });

  let last = null; // last failure {kind,status,model,data}
  let mainLast = null; // last failure that happened on the main (configured) model
  let attempts = 0;
  let retries = 0;

  for (let i = 0; i < plan.length; i++) {
    const model = plan[i];
    const remaining = deadline - Date.now();
    if (attempts > 0 && remaining < MIN_TIME_FOR_RETRY_MS) {
      log("warn", id, "retry_skipped_no_time", { remainingMs: remaining });
      break;
    }
    attempts++;
    const t0 = Date.now();
    const out = await callGemini(model, cfg.apiKey, baseBody, cfg.thinkingLevel, Math.min(ATTEMPT_TIMEOUT_MS, Math.max(3000, remaining - 1000)));
    const dur = Date.now() - t0;

    // ---- success path (HTTP 200) ----
    if (out.kind === "http" && out.res.ok) {
      const { text, finishReason, blockReason } = extractAnswer(out.data);
      if (text) {
        log("info", id, "request_ok", { attempts, model, fallback: model !== cfg.model, ms: Date.now() - started, attemptMs: dur, finishReason: finishReason || "STOP", answerChars: text.length });
        return reply({ answer: text, model, attempts, fallback: model !== cfg.model, ms: Date.now() - started }, 200, id);
      }
      // 200 but no text: blocked / empty answers are not retried (a retry would give the same result)
      if (blockReason || finishReason === "SAFETY" || finishReason === "RECITATION") return failReply({ status: 422, code: "blocked", error: "सुरक्षा कारणों से इस प्रश्न का उत्तर नहीं दिया जा सका। कृपया प्रश्न को दूसरे शब्दों में पूछें।" }, { blockReason, finishReason, attempts });
      if (finishReason === "MAX_TOKENS") return failReply({ status: 502, code: "max_tokens", error: "उत्तर तैयार होने से पहले सीमा पूरी हो गई। प्रश्न को छोटे भागों में पूछें।" }, { finishReason, attempts });
      last = { kind: "http", status: 502, model, data: {}, empty: true };
      log("warn", id, "attempt_empty_answer", { attempt: attempts, model, finishReason: finishReason || "none" });
    } else if (out.kind === "http") {
      const info = errorInfo(out.data);
      const status = out.res.status;
      last = { kind: "http", status, model, data: out.data, info };
      log("warn", id, "attempt_failed", { attempt: attempts, model, upstreamStatus: status, upstreamCode: info.status, upstreamReason: info.reason, upstreamMessage: scrub(info.message, cfg.apiKey), attemptMs: dur });
      // invalid key can never succeed with a retry
      if (info.reason === "API_KEY_INVALID" || /api key not valid|api key expired|invalid api key/i.test(info.message)) return failReply(invalidKeyText(), { attempts });
    } else {
      last = { kind: out.kind, model };
      log("warn", id, "attempt_failed", { attempt: attempts, model, kind: out.kind, errName: out.name, attemptMs: dur });
    }

    if (last && model === cfg.model) mainLast = last;

    // ---- decide what to do next ----
    if (i === plan.length - 1) break; // nothing left to try
    const status = last.status;
    const isRetryable = last.kind !== "http" || last.empty || RETRYABLE_STATUS.has(status);
    const isModelProblem = last.kind === "http" && (status === 404 || (model !== cfg.model && (status === 400 || status === 401 || status === 403)));
    if (!isRetryable && !isModelProblem) break; // e.g. 400/401/403 on the main model: retrying cannot help

    let delay = 0;
    let nextIndex = i + 1;
    if (isModelProblem) {
      // model unavailable for this key: jump to the next *different* model right away
      const j = plan.findIndex((m, k) => k > i && m !== model);
      if (j === -1) break;
      nextIndex = j;
    } else {
      retries++;
      const suggested = last.kind === "http" ? suggestedDelayMs(out.res.headers, out.data) : 0;
      if (status === 429 && suggested > MAX_DELAY_MS) {
        // long quota wait on this model: use another model immediately instead of waiting
        const j = plan.findIndex((m, k) => k > i && m !== model);
        if (j === -1) break;
        nextIndex = j;
      } else {
        delay = Math.min(MAX_DELAY_MS, Math.max(backoffMs(retries), suggested));
      }
    }
    if (delay > 0 && deadline - Date.now() - delay < MIN_TIME_FOR_RETRY_MS) {
      log("warn", id, "retry_skipped_no_time", { remainingMs: deadline - Date.now(), delay });
      break;
    }
    log("info", id, "retrying", { nextAttempt: attempts + 1, nextModel: plan[nextIndex], delayMs: delay, retries });
    if (delay > 0) await sleep(delay);
    i = nextIndex - 1;
  }

  // ---- every attempt failed ----
  // If the last failure was just an unusable fallback model, report the main model's problem instead.
  const lastIsFallbackModelProblem = last && last.kind === "http" && last.model !== cfg.model && [400, 401, 403, 404].includes(last.status);
  const shown = lastIsFallbackModelProblem && mainLast ? mainLast : last;
  const f = shown
    ? failureText(shown.kind, shown.status, shown.model, attempts)
    : failureText("http", 502, cfg.model, attempts);
  return failReply(f, { attempts, lastStatus: last && last.status, lastKind: last && last.kind });
}

// ---------- GET /api/ai/solve (health check) ----------
//   /api/ai/solve            -> configuration status (no Gemini call)
//   /api/ai/solve?check=1    -> verifies key + main model + fallback models with the free "get model" call (no tokens used)
export async function onRequestGet({ request, env }) {
  const id = newId();
  const cfg = readConfig(env);
  const info = { ok: !!cfg.apiKey && cfg.modelOk, hasApiKey: !!cfg.apiKey, model: cfg.model, fallbackModels: cfg.fallbacks, thinkingLevel: cfg.thinkingLevel, maxRetries: MAX_RETRIES };
  if (!new URL(request.url).searchParams.get("check")) return reply(info, 200, id);
  if (!info.ok) return reply({ ...info, check: "skipped", reason: !cfg.apiKey ? "missing_api_key" : "bad_model_name" }, 200, id);
  const results = [];
  for (const m of [cfg.model, ...cfg.fallbacks]) {
    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(`${API_BASE}/models/${encodeURIComponent(m)}`, { method: "GET", headers: { "x-goog-api-key": cfg.apiKey }, signal: controller.signal });
      const data = await readJson(res);
      const e = errorInfo(data);
      results.push({ model: m, ok: res.ok, upstreamStatus: res.status, ms: Date.now() - t0, ...(res.ok ? {} : { reason: e.reason || e.status || "error", message: scrub(e.message, cfg.apiKey) }) });
    } catch (err) {
      results.push({ model: m, ok: false, ms: Date.now() - t0, reason: err && err.name === "AbortError" ? "timeout" : "network_error" });
    } finally {
      clearTimeout(timer);
    }
  }
  log("info", id, "check_done", { results: results.map((r) => ({ model: r.model, ok: r.ok, s: r.upstreamStatus })) });
  const mainOk = results[0] && results[0].ok;
  return reply({ ...info, ok: !!mainOk, check: mainOk ? "ok" : "failed", models: results }, 200, id);
}

export const onRequest = () => reply({ error: "Method not allowed", code: "method_not_allowed" }, 405, newId());
