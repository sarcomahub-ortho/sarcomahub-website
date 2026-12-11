# SarcomaHub chatbot ("Ask a question")

A chat box on every page of sarcomahub.com that answers patients' questions about bone and soft tissue tumours, using MedGemma running on a server you rent and control.

## How it works

```
Visitor's browser ──> sarcomahub.com/api/chat (worker.js, Cloudflare)
                         1. Red-flag check: emergencies get a fixed "seek care now" reply, never the AI
                         2. Finds the 3 closest reviewed answers in chatbot/knowledge.json
                         3. Sends the question + those answers to your MedGemma endpoint
                         4. If the visitor ticked "help improve the answers": keeps a copy
                            (phones, emails, ID numbers removed) for 12 months in Cloudflare KV
```

| File | What it is |
| --- | --- |
| `assets/chat.js` | The chat box (button, consent screen, messages). Loaded on every page by `tools/build.py`. |
| `assets/style.css` | Chat styles, at the end of the file. |
| `worker.js` | The `/api/chat` and `/api/chat/feedback` routes. |
| `chatbot/brain.js` | Red flags, the search over reviewed answers, the instructions given to MedGemma (`SYSTEM_PROMPT`), and the scrubbing of phone numbers and emails. |
| `chatbot/knowledge.json` | **Your reviewed answers.** The most important file: the chatbot answers from these. |
| `tools/chat_export.py` | Downloads kept conversations for review and builds the fine-tuning file. |
| `privacy/` | The privacy page the consent box links to. |

Until the MedGemma endpoint is connected, the chat runs in **test mode**: it replies with the closest reviewed answer from `knowledge.json`, so you can try it on the preview address now.

## 1. Review the starter answers

`chatbot/knowledge.json` has 126 starter answers, written from the website text and general medical knowledge. Read each one, correct it, and change `"reviewed": false` to `true`. Add new entries as you notice questions patients ask. Each entry:

```json
{ "id": "short-name", "question": "The question as a patient would ask it", "also": ["other ways patients say it"], "answer": "Your answer in plain language", "link": "/understanding-sarcoma/#learn-biopsy", "reviewed": true }
```

## 2. Start a MedGemma endpoint (Hugging Face)

1. Sign in at huggingface.co with the account that accepted the MedGemma licence (the same one used in the Colab notebook).
2. Open the model page `google/medgemma-2-e4b-it` and choose **Deploy → Inference Endpoints**.
3. Settings: GPU **NVIDIA L4 (1 GPU, 24 GB)**; container **vLLM** (it gives the OpenAI-style `/v1/chat/completions` address the website expects); security **Protected** (needs a token); **scale to zero after 15 minutes** of no use to save money; add a monthly spending limit in Billing.
4. When it shows *Running*, copy the endpoint URL (it ends in `.endpoints.huggingface.cloud`).
5. Create a **fine-grained token** at huggingface.co/settings/tokens with permission only to call your Inference Endpoints.

Any server that offers the same OpenAI-style chat address works the same way: Google Cloud Vertex AI (Model Garden, Mumbai region), Cloud Run with a GPU, or your own GPU machine running vLLM. Only the URL and token change.

## 3. Connect it to the website

From this folder, with Wrangler logged in to the Cloudflare account:

```sh
npx wrangler secret put MEDGEMMA_URL      # paste the endpoint URL
npx wrangler secret put MEDGEMMA_TOKEN    # paste the Hugging Face token
npx wrangler deploy
```

The model name sent to the endpoint is set in `wrangler.jsonc` (`MEDGEMMA_MODEL`). If your endpoint serves a fine-tuned copy under another name, change it there.

When the endpoint has scaled to zero, the first question of the day gets "The assistant is starting up, please try again in about a minute" while the GPU wakes up (usually 1 to 5 minutes).

## 4. Keep consented conversations (optional, recommended)

```sh
npx wrangler kv namespace create CHAT_LOG
```

Paste the `kv_namespaces` block it prints into `wrangler.jsonc` (there is a commented example), then `npx wrangler deploy`. Only conversations where the visitor ticked the box are kept, and each is deleted automatically after 365 days (`KEEP_DAYS` in `worker.js`).

## 5. Improve it every month

```sh
python3 tools/chat_export.py download                  # review/chats-<date>.csv
# open the CSV, fill approved / better_answer / add_to_kb
python3 tools/chat_export.py build review/chats-<date>.csv clinic_qa.csv
```

- New reviewed answers → paste into `knowledge.json`, deploy. The chatbot uses them immediately. This is the main way it gets better.
- `review/train.jsonl` collects approved, de-identified examples. When it has a few hundred good ones, fine-tune MedGemma with LoRA (a small add-on to the model that you own) and point the endpoint at it.
- `review/` is ignored by git and never uploaded to the website.

## Safety rules built in

- Emergency, self-harm, spinal cord compression, fever during chemotherapy and possible fracture messages get a fixed reply with 112 / 108, SPARSH 080 61 222 000 and Tele-MANAS 14416, and are never sent to the AI. Edit them in `RED_FLAGS` in `chatbot/brain.js`.
- MedGemma is told never to diagnose, read reports, give a prognosis for a person, change medicines, or advise removing a lump before an MRI and specialist review.
- At most 15 questions per minute per visitor (`ratelimits` in `wrangler.jsonc`); questions over 1,000 characters are refused.
- Only the website itself can call `/api/chat`.

## Free option: Gemma on Cloudflare Workers AI

With `CHAT_ENGINE` set to `"free"` in wrangler.jsonc (the default now), and no `MEDGEMMA_URL` secret,
the chat answers with Google's Gemma 4 (`@cf/google/gemma-4-26b-a4b-it`) on Cloudflare Workers AI,
in the same Cloudflare account as the site. There is no key to create and no card needed.
Cloudflare's free allowance is 10,000 Neurons a day, roughly 200 questions; it resets at 05:30 IST.
When it runs out, or Workers AI fails, the chat falls back to the reviewed answers automatically.
Red-flag messages never reach the model. Set `CHAT_ENGINE` to anything else to switch the AI off.
