// SarcomaHub chatbot: the logic behind /api/chat.
// 1. Safety check: red-flag messages get a fixed urgent reply and never reach the model.
// 2. Retrieval: find the closest answers Dr Suraj has written in knowledge.json.
// 3. Ask MedGemma (on the endpoint you own) to answer from those, in plain language.
// 4. If the visitor agreed, keep a copy with phone numbers and emails removed, to improve answers later.
import KB from "./knowledge.json";

const SPARSH = "080 61 222 000";
const WHATSAPP = "+91 9111 60 9222";

// ---------- 1. Red flags ----------
// Checked on the visitor's latest message. Order matters: the first match wins.
export const RED_FLAGS = [
  {
    id: "self-harm",
    re: /\b(suicid\w*|kill (myself|me)|end (my|this) life|want to die|don'?t want to live|self[- ]?harm|hurt myself)\b/i,
    reply:
      "I'm really sorry you're feeling this way. You don't have to face this alone. Please talk to someone now: call Tele-MANAS, India's free mental health helpline, on 14416 (24 hours), or call 112 if you are in immediate danger. You can also message our team on WhatsApp " + WHATSAPP + " and we will help you find support.",
  },
  {
    id: "emergency",
    re: /\b(chest pain|can'?t breathe|cannot breathe|difficulty breathing|short(ness)? of breath|breathless|unconscious|fainted|collapsed|not waking|seizure|fits?\b.*(now|started)|(heavy|severe|lot of|lots of|uncontrolled) bleeding|bleeding (heavily|a lot|won'?t stop))\b/i,
    reply:
      "This could be an emergency. Please call 112 or 108 for an ambulance, or go to the nearest hospital emergency department now. You can also call SPARSH Hospital on " + SPARSH + ". Please don't wait for an online reply.",
  },
  {
    id: "cord-compression",
    re: /(\b(sudden(ly)?|new)\b.*\b(weak(ness)?|numb(ness)?|can'?t (walk|stand|move))\b.*\b(leg|legs)\b)|(\b(leg|legs)\b.*\b(weak|numb|paralys\w*)\b)|\b(lost|losing|loss of|no) (control of )?(bladder|bowel|urine|passing urine)\b|\bcan'?t (pass urine|feel my legs)\b/i,
    reply:
      "New weakness or numbness in the legs, or loss of bladder or bowel control, can mean pressure on the spinal cord and needs urgent care today. Please go to the nearest hospital emergency department now, or call SPARSH Hospital on " + SPARSH + ". Don't wait for an online reply.",
  },
  {
    id: "chemo-fever",
    re: /(\b(fever|temperature|shivering|chills)\b[\s\S]*\b(chemo\w*)\b)|(\b(chemo\w*)\b[\s\S]*\b(fever|temperature|shivering|chills)\b)/i,
    reply:
      "A fever during chemotherapy can be an emergency, because chemotherapy lowers the body's ability to fight infection. Please contact your oncology team now or go to the nearest hospital emergency department straight away, without waiting to see if it settles. SPARSH Hospital: " + SPARSH + ".",
  },
  {
    id: "fracture",
    re: /\b(broke|broken|fractured|snapped|cracked)\b[\s\S]*\b(bone|leg|arm|thigh|hip|femur|shoulder|knee|wrist|ankle)\b|\b(bone|leg|arm|thigh|hip|femur)\b[\s\S]*\b(broke|broken|fractured|snapped)\b|\b(has|have|had|got)( a)? fracture\b|\bfracture\b[\s\S]*\b(fall|fell|slipped|injury)\b|\bcan'?t (put|bear) weight\b/i,
    reply:
      "A bone that may have broken needs to be seen today. Keep the limb still and supported, avoid putting weight on it, and go to the nearest hospital, or call SPARSH Hospital on " + SPARSH + ". If you have a known bone tumour or have had cancer, tell the doctors, and please also let our team know on WhatsApp " + WHATSAPP + ".",
  },
];

// Some flags only count when the message is about someone now ("my son has fever after chemo"),
// not a general question ("can chemo cause fever?"). The model is told to flag those too.
const PERSONAL = /\b(i|i'?m|me|my|mine|we|our|he|she|his|her|him|son|daughter|child|baby|kid|mother|mom|mum|father|dad|wife|husband|brother|sister|patient|today|now|yesterday|since)\b/i;
const NEEDS_PERSONAL = new Set(["chemo-fever", "fracture"]);

export function redFlag(text) {
  for (const f of RED_FLAGS) {
    if (!f.re.test(text)) continue;
    if (NEEDS_PERSONAL.has(f.id) && !PERSONAL.test(text)) continue;
    return f;
  }
  return null;
}

// ---------- 2. Retrieval (BM25 over the knowledge base) ----------
const STOP = new Set(
  "a an and are as at be been but by can could do does for from had has have how i if in into is it its me my no not of on or our should so than that the their them then there these they this to up us was we what when where which who why will with would you your yours am did get got please tell about any some also just very much more most".split(" ")
);
export function tokens(text) {
  return (text.toLowerCase().normalize("NFKD").match(/[a-z0-9]+/g) || [])
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => w.replace(/(ies)$/, "y").replace(/(es|s)$/, "").replace(/ing$/, ""));
}

const DOCS = KB.entries.map((e) => {
  // The question counts twice: it is what patients actually type.
  const q = [...tokens(e.question), ...(e.also || []).flatMap(tokens)];
  const t = [...q, ...q, ...tokens(e.answer)];
  const tf = new Map();
  for (const w of t) tf.set(w, (tf.get(w) || 0) + 1);
  return { e, tf, len: t.length, qset: new Set(q), own: new Set(tokens(e.question)) };
});
const AVG = DOCS.reduce((s, d) => s + d.len, 0) / Math.max(DOCS.length, 1);
const DF = new Map();
for (const d of DOCS) for (const w of d.tf.keys()) DF.set(w, (DF.get(w) || 0) + 1);

export function retrieve(query, k = 3) {
  const q = [...new Set(tokens(query))];
  const N = DOCS.length, k1 = 1.4, b = 0.75;
  return DOCS.map((d) => {
    let score = 0;
    for (const w of q) {
      const f = d.tf.get(w);
      if (!f) continue;
      const idf = Math.log(1 + (N - DF.get(w) + 0.5) / (DF.get(w) + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / AVG)));
    }
    // coverage: share of the visitor's words found in the entry's question or its other phrasings
    const coverage = q.length ? q.filter((w) => d.qset.has(w)).length / q.length : 0;
    // closeness to the entry's own question, so "What is osteosarcoma?" beats "survival in osteosarcoma"
    const shared = q.filter((w) => d.own.has(w)).length;
    const close = shared / (q.length + d.own.size - shared || 1);
    return { entry: d.e, score: score * (0.5 + coverage) * (1 + close), coverage };
  })
    .filter((r) => r.score > 1.0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

// ---------- 3. The model ----------
export const SYSTEM_PROMPT = `You are the SarcomaHub assistant on sarcomahub.com, the patient information website of Dr Suraj Hindiskere, an orthopaedic oncology surgeon at SPARSH Hospital, Bengaluru. You answer questions from patients and families about bone and soft tissue tumours (sarcoma, benign bone tumours, bone metastasis, myeloma), their tests, treatment and recovery.

How to answer:
- Use the REVIEWED ANSWERS below as your main source. They were written by Dr Suraj's team. Stay consistent with them and do not contradict them.
- If they do not cover the question, you may give general, well-established information, and say that the SarcomaHub team can advise on the person's own situation.
- Write in plain, warm, simple English for someone without medical training. Explain any medical word you use. Keep answers short: usually 3 to 6 sentences, or a short list.
- If the person writes in Hindi, Kannada or another language, reply in that language.

Limits you must keep:
- You cannot see scans, reports or the patient, so you must never diagnose, never say whether a particular lump or scan is or is not cancer, and never estimate a particular person's survival or prognosis. Explain what tests or specialist review would answer their question instead.
- Never recommend, start, stop or change a specific medicine or dose. Never tell anyone to stop or delay treatment their doctors have planned.
- Never advise cutting out or removing a lump before an MRI and specialist review.
- If anything suggests an emergency (difficulty breathing, chest pain, heavy bleeding, fever during chemotherapy, sudden leg weakness or loss of bladder control, a possible broken bone, thoughts of self-harm), say first and clearly to seek urgent care: call 112 or 108, or SPARSH Hospital on ${SPARSH}.
- Do not ask for or repeat names, phone numbers, addresses or ID numbers.
- For appointments, second opinions or questions about their own reports, invite them to contact the team on WhatsApp ${WHATSAPP} or via the Get in touch page.
- If asked about things unrelated to bone and soft tissue tumours, politely say you can only help with those.
- Never claim to be a doctor or a human.`;

function contextBlock(hits) {
  if (!hits.length) return "REVIEWED ANSWERS: none matched this question closely.";
  return (
    "REVIEWED ANSWERS (closest first):\n" +
    hits.map((h, i) => `[${i + 1}] Q: ${h.entry.question}\nA: ${h.entry.answer}`).join("\n\n")
  );
}

function clean(text) {
  return String(text || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<unused9[45]>[\s\S]*?(<unused95>|$)/g, "") // MedGemma "thinking" tokens, if switched on
    .replace(/^\s*(assistant|model)\s*:\s*/i, "")
    .trim();
}

export async function askModel(env, history, hits) {
  const url = env.MEDGEMMA_URL.replace(/\/+$/, "") + "/v1/chat/completions";
  const messages = [
    { role: "system", content: SYSTEM_PROMPT + "\n\n" + contextBlock(hits) },
    ...history,
  ];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 55000);
  try {
    const r = await fetch(url, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json", authorization: `Bearer ${env.MEDGEMMA_TOKEN || ""}` },
      body: JSON.stringify({
        model: env.MEDGEMMA_MODEL || "google/medgemma-2-e4b-it",
        messages,
        max_tokens: 700,
        temperature: 0.3,
      }),
    });
    if (r.status === 503 || r.status === 502) return { waking: true };
    if (!r.ok) throw new Error(`model endpoint returned ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const data = await r.json();
    const reply = clean(data?.choices?.[0]?.message?.content);
    if (!reply) throw new Error("empty reply from model");
    return { reply };
  } finally {
    clearTimeout(timer);
  }
}

// Free option: Gemma 4 on Cloudflare Workers AI, inside the same Cloudflare account as the site.
// Cloudflare gives 10,000 free "Neurons" a day (about 200 questions). When they run out,
// the call fails and the worker falls back to the reviewed answers until 05:30 IST.
export const FREE_MODEL = "@cf/google/gemma-4-26b-a4b-it";

export async function askWorkersAI(env, history, hits) {
  const messages = [
    { role: "system", content: SYSTEM_PROMPT + "\n\n" + contextBlock(hits) },
    ...history,
  ];
  const data = await env.AI.run(env.FREE_MODEL || FREE_MODEL, {
    messages,
    max_completion_tokens: 1500,
    temperature: 0.3,
    // Gemma 4 can "think" before answering, which made replies take ~20 s. Patient answers
    // are grounded in the reviewed answers, so thinking is switched off for speed.
    chat_template_kwargs: { enable_thinking: false },
  });
  if (env.CHAT_DEBUG) console.log("workers ai usage", JSON.stringify(data?.usage));
  const raw = data?.choices?.[0]?.message?.content ?? data?.response;
  const reply = clean(typeof raw === "string" ? raw : "");
  if (!reply) throw new Error("empty reply from Workers AI");
  return { reply };
}

// ---------- 4. Privacy ----------
// Removes the obvious identifiers before anything is stored. Names are not reliably removable
// by code, so stored conversations must still be read by a person before any training use.
export function scrub(text) {
  return String(text)
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]")
    .replace(/\b\d{4}\s?\d{4}\s?\d{4}\b/g, "[id-number]") // Aadhaar-like
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, "[id-number]") // PAN
    .replace(/(\+?\d[\d\s-]{8,}\d)/g, "[phone]")
    .replace(/\b(UHID|MRN|IP|OP)\s*(no\.?|number|#)?\s*[:\-]?\s*\w*\d\w*/gi, "[hospital-id]");
}
