
// ============================================
// DCC CLASSES - DCC AI
// Cloudflare Pages Function
// POST /api/ai/solve
// ============================================

// Cloudflare Environment Variables:
// GEMINI_API_KEY  = Your Gemini API Key (Secret)
// GEMINI_MODEL    = gemini-3.8-flash (Text)

// Subjects
const SUBJECTS = {
  general: "सभी विषय",
  hindi: "हिंदी",
  english: "English",
  physics: "Physics",
  chemistry: "Chemistry",
  biology: "Biology",
  maths: "Maths",
};

// JSON Response
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

// Main AI Function
export async function onRequestPost({ request, env }) {
  // Check API Key
  if (!env.GEMINI_API_KEY) {
    return json({
      error: "Gemini API Key सेट नहीं है। Cloudflare Settings में GEMINI_API_KEY जोड़ें।"
    }, 500);
  }

  // Read Request
  let body;

  try {
    body = await request.json();
  } catch {
    return json({ error: "गलत अनुरोध। कृपया दोबारा प्रयास करें।" }, 400);
  }

  // User Question
  const question = String(body.question || "").slice(0, 4000);

  const subject = SUBJECTS[body.subject] || SUBJECTS.general;

  // Image Support
  const hasImage = Boolean(body.imageBase64 && body.imageMimeType);

  if (!question && !hasImage) {
    return json({ error: "कृपया अपना प्रश्न लिखें।" }, 400);
  }

  // AI Instructions
  const system =
    `तुम DCC AI हो, DCC CLASSES (Anshu Sir, मधेपुरा) के बिहार बोर्ड कक्षा 12वीं के विद्यार्थियों के सहायक।

    तुम्हारा काम विद्यार्थियों को पढ़ाई में मदद करना है।

    विषय: ${subject}

    नियम:
    1. उत्तर सरल और स्पष्ट हिंदी में दो।
    2. विद्यार्थी जिस भाषा में प्रश्न पूछे, उसी भाषा में उत्तर दो।
    3. गणित और Physics के प्रश्नों को चरणबद्ध हल करो।
    4. सभी जरूरी सूत्र स्पष्ट लिखो।
    5. Chemistry और Biology में वैज्ञानिक शब्दों का सही प्रयोग करो।
    6. हिंदी और English में परीक्षा उपयोगी उत्तर दो।
    7. उत्तर को व्यवस्थित और समझने योग्य बनाओ।
    8. जरूरत पड़ने पर उदाहरण भी दो।
    9. बिहार बोर्ड कक्षा 12वीं के स्तर के अनुसार उत्तर दो।
    10. यदि प्रश्न पढ़ाई से संबंधित नहीं है तो विनम्रता से पढ़ाई का प्रश्न पूछने को कहो।

    तुम DCC CLASSES के विद्यार्थियों के लिए एक भरोसेमंद AI शिक्षक हो।`;

  // Conversation History
  const contents = [];

  for (const m of Array.isArray(body.history)
    ? body.history.slice(-4)
    : []) {

    const role = m.role === "model" ? "model" : "user";

    if (contents.length === 0 && role !== "user") continue;

    if (
      contents.length &&
      contents[contents.length - 1].role === role
    ) continue;

    contents.push({
      role,
      parts: [{
        text: String(m.text || "").slice(0, 3000)
      }]
    });
  }

  // Remove duplicate current question
  if (
    contents.length &&
    contents[contents.length - 1].role === "user"
  ) {
    contents.pop();
  }

  // Current Message
  const parts = [{
    text: question ||
      "फोटो में दिए गए प्रश्न का चरणबद्ध हल बताइए।"
  }];

  // Add Image if available
  if (hasImage) {
    parts.push({
      inlineData: {
        mimeType: body.imageMimeType,
        data: body.imageBase64
      }
    });
  }

  contents.push({
    role: "user",
    parts
  });

  // Gemini Model
  const model = env.GEMINI_MODEL || "gemini-3.8-flash";

  // Gemini API URL
  const apiUrl =
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  let res;

  try {
    res = await fetch(apiUrl, {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": env.GEMINI_API_KEY
      },

      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: system }]
        },

        contents,

        generationConfig: {
          maxOutputTokens: 1024,

          thinkingConfig: {
            thinkingLevel: "LOW"
          }
        }
      })
    });

  } catch (error) {
    return json({
      error: "AI सर्वर से संपर्क नहीं हो सका। कृपया दोबारा प्रयास करें।"
    }, 502);
  }

  // Read API Response
  let data;

  try {
    data = await res.json();
  } catch {
    return json({
      error: "Gemini API से सही Response नहीं मिला।"
    }, 502);
  }

  // API Error Handling
  if (!res.ok) {
    return json({
      error:
        data?.error?.message ||
        "Gemini API में समस्या आई है।"
    }, res.status === 429 ? 429 : 502);
  }

  // Extract Answer
  const candidate = data.candidates?.[0];

  const answer = (
    candidate?.content?.parts || []
  )
    .map(p => p.text || "")
    .join("")
    .trim();

  // Empty Answer
  if (!answer) {
    return json({
      error:
        candidate?.finishReason === "MAX_TOKENS"
          ? "उत्तर की सीमा पूरी हो गई। कृपया छोटा प्रश्न पूछें।"
          : "AI ने खाली उत्तर दिया। कृपया दोबारा प्रयास करें।"
    }, 502);
  }

  // Success
  return json({
    answer,
    model,
    success: true
  });
}

// Reject Other Methods
export const onRequest = () =>
  json({
    error: "Method not allowed"
  }, 405);
