// Cloudflare Pages Function: POST /api/ai/solve
// Env vars (Cloudflare Pages > Settings > Variables and Secrets):
//   GEMINI_API_KEY  (zaroori)   |  GEMINI_MODEL (optional, default: gemini-2.5-flash)

const SUBJECTS = {
  general: "सभी विषय",
  hindi: "हिंदी",
  english: "English",
  physics: "Physics",
  chemistry: "Chemistry",
  biology: "Biology",
  maths: "Maths",
};

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });

export async function onRequestPost({ request, env }) {
  if (!env.GEMINI_API_KEY) {
    return json({ error: "GEMINI_API_KEY सेट नहीं है। Cloudflare Pages > Settings > Variables में जोड़ें।" }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "गलत अनुरोध।" }, 400);
  }

  const question = String(body.question || "").slice(0, 4000);
  const subject = SUBJECTS[body.subject] || SUBJECTS.general;
  const hasImage = body.imageBase64 && body.imageMimeType;
  if (!question && !hasImage) return json({ error: "कृपया प्रश्न लिखें।" }, 400);

  const system =
    `तुम DCC AI हो, DCC CLASSES (Anshu Sir, मधेपुरा) के बिहार बोर्ड कक्षा 12वीं के विद्यार्थियों के सहायक। ` +
    `विषय: ${subject}। उत्तर सरल हिंदी में (या प्रश्न की भाषा में), चरणबद्ध और परीक्षा-उपयोगी दो। ` +
    `सूत्र और मुख्य बिंदु साफ़ लिखो। यदि प्रश्न पढ़ाई से संबंधित नहीं है तो विनम्रता से पढ़ाई के प्रश्न पूछने को कहो।`;

  const contents = [];
  for (const m of Array.isArray(body.history) ? body.history.slice(-4) : []) {
    const role = m.role === "model" ? "model" : "user";
    if (contents.length === 0 && role !== "user") continue;
    if (contents.length && contents[contents.length - 1].role === role) continue;
    contents.push({ role, parts: [{ text: String(m.text || "").slice(0, 3000) }] });
  }
  if (contents.length && contents[contents.length - 1].role === "user") contents.pop();

  const parts = [{ text: question || "फोटो में दिए गए प्रश्न का चरणबद्ध हल बताइए।" }];
  if (hasImage) parts.push({ inlineData: { mimeType: body.imageMimeType, data: body.imageBase64 } });
  contents.push({ role: "user", parts });

  const model = env.GEMINI_MODEL || "gemini-2.5-flash";
  let res;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents,
      }),
    });
  } catch {
    return json({ error: "AI सर्वर से संपर्क नहीं हो सका।" }, 502);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return json({ error: data?.error?.message || "AI से उत्तर नहीं मिला।" }, res.status === 429 ? 429 : 502);
  }
  const answer = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
  if (!answer) return json({ error: "AI ने खाली उत्तर दिया। कृपया दोबारा पूछें।" }, 502);
  return json({ answer });
}

export const onRequest = () => json({ error: "Method not allowed" }, 405);
