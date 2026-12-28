// While the site is being built, the public domain shows a "coming soon" page.
// The full site stays viewable on the workers.dev preview address.
// To launch: set PUBLIC_LAUNCH to true.
// The worker also answers the chatbot at /api/chat (see chatbot/README.md).
import { redFlag, retrieve, askModel, askWorkersAI, scrub } from "./chatbot/brain.js";

const PUBLIC_LAUNCH = false;
const PUBLIC_HOSTS = new Set(["sarcomahub.com", "www.sarcomahub.com"]);
const SHARED = ["/assets/logo-96.png", "/assets/logo-sh.svg", "/assets/logo-800.webp", "/assets/logo-800.jpg", "/assets/letter-s.svg", "/assets/letter-h.svg", "/assets/favicon-32.png", "/assets/apple-touch-icon.png", "/assets/og-image.jpg"];

// The chat-only page (/chat/, short link /ask) is open on the public domain even before launch,
// so it can be forwarded to patients while the rest of the site shows "coming soon".
const CHAT_OPEN = new Set(["/chat", "/chat/", "/chat/index.html", "/chat/manifest.webmanifest", "/ask", "/ask/",
  "/assets/style.css", "/assets/chat.js", "/assets/icon-192.png", "/assets/icon-512.png"]);

const LIMITS = { message: 1000, turns: 10, turnChars: 3000 };
const KEEP_DAYS = 365; // how long consented conversations are kept, then deleted automatically

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

function sameOrigin(request, url) {
  const origin = request.headers.get("origin");
  return !origin || new URL(origin).host === url.host;
}

async function keep(env, id, record) {
  if (!env.CHAT_LOG) return;
  await env.CHAT_LOG.put(`chat:${new Date().toISOString().slice(0, 10)}:${id}`, JSON.stringify(record), {
    expirationTtl: KEEP_DAYS * 86400,
  });
}

async function chat(request, env, ctx) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Bad request" }, 400); }

  // History from the browser: [{role:"user"|"assistant", content}], latest user message last.
  const history = (Array.isArray(body.messages) ? body.messages : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-LIMITS.turns)
    .map((m) => ({ role: m.role, content: m.content.slice(0, LIMITS.turnChars) }));
  const last = history[history.length - 1];
  if (!last || last.role !== "user" || !last.content.trim()) return json({ error: "Please type a question." }, 400);
  if (last.content.length > LIMITS.message) return json({ error: `Please keep your question under ${LIMITS.message} characters.` }, 400);
  while (history.length && history[0].role !== "user") history.shift(); // models expect a user turn first

  if (env.CHAT_RATE) {
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    const { success } = await env.CHAT_RATE.limit({ key: ip });
    if (!success) return json({ error: "You've sent a lot of questions in a short time. Please wait a minute and try again." }, 429);
  }

  const id = crypto.randomUUID();
  const consent = body.consent === true && body.adult === true;
  const flag = redFlag(last.content);
  const hits = flag ? [] : retrieve(scrub(last.content));
  const sources = hits.map((h) => ({ id: h.entry.id, question: h.entry.question, link: h.entry.link }));

  let reply, kind = "answer";
  if (flag) {
    reply = flag.reply;
    kind = "urgent";
  } else if (!env.MEDGEMMA_URL) {
    // No MedGemma server: use free Gemma on Cloudflare Workers AI if it is switched on
    // (CHAT_ENGINE = "free"), and fall back to the reviewed answers if that fails or the
    // free daily allowance has run out.
    let free = null;
    if (env.AI && env.CHAT_ENGINE === "free") {
      try { free = await askWorkersAI(env, history, hits); }
      catch (e) { console.error("workers ai error", e && e.message); }
    }
    if (free) {
      reply = free.reply;
      kind = "free";
    } else {
      // Reviewed-answers mode: show the closest reviewed answer, only when it clearly matches.
      kind = "demo";
      const best = hits[0];
      const sure = best && best.coverage >= 0.5 && best.score >= 3;
      reply = sure
        ? best.entry.answer
        : "I don't have a reviewed answer to that question yet. Please message our team on WhatsApp +91 9111 60 9222 or use the Get in touch page, and we will reply.";
      if (!sure) sources.length = 0;
    }
  } else {
    try {
      const out = await askModel(env, history, hits);
      if (out.waking) return json({ error: "The assistant is starting up. Please try again in about a minute.", retry: true }, 503);
      reply = out.reply;
    } catch (e) {
      console.error("chat model error", e && e.message);
      return json({ error: "Sorry, the assistant could not answer just now. Please try again, or message us on WhatsApp +91 9111 60 9222." }, 502);
    }
  }

  if (consent) {
    ctx.waitUntil(
      keep(env, id, {
        id, at: new Date().toISOString(), kind, flag: flag?.id || null,
        page: String(body.page || "").slice(0, 200),
        messages: [...history, { role: "assistant", content: reply }].map((m) => ({ role: m.role, content: scrub(m.content) })),
        sources: sources.map((s) => s.id),
      }).catch((e) => console.error("chat log error", e && e.message))
    );
  }
  return json({ id, reply, kind, sources, kept: consent && !!env.CHAT_LOG });
}

async function feedback(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Bad request" }, 400); }
  const id = String(body.id || "");
  if (!/^[0-9a-f-]{36}$/.test(id) || !["up", "down"].includes(body.rating)) return json({ error: "Bad request" }, 400);
  if (env.CHAT_LOG && body.consent === true) {
    await env.CHAT_LOG.put(`feedback:${id}`, JSON.stringify({ id, rating: body.rating, note: scrub(String(body.note || "").slice(0, 500)), at: new Date().toISOString() }), { expirationTtl: KEEP_DAYS * 86400 });
  }
  return json({ ok: true });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/api/chat" || url.pathname === "/api/chat/feedback") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      if (!sameOrigin(request, url)) return json({ error: "Forbidden" }, 403);
      return url.pathname === "/api/chat" ? chat(request, env, ctx) : feedback(request, env);
    }

    if (PUBLIC_LAUNCH || !PUBLIC_HOSTS.has(url.hostname)) return env.ASSETS.fetch(request);
    if (SHARED.includes(url.pathname) || CHAT_OPEN.has(url.pathname)) return env.ASSETS.fetch(request);
    if (url.pathname === "/robots.txt") {
      return new Response("User-agent: *\nDisallow: /\n", { headers: { "content-type": "text/plain" } });
    }
    const page = await env.ASSETS.fetch(new Request(new URL("/coming-soon/", url), request));
    return new Response(page.body, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
    });
  },
};
