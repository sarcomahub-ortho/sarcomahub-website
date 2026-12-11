#!/usr/bin/env python3
"""Turn chatbot conversations into material that makes the chatbot better.

Step 1, download (monthly):
    python3 tools/chat_export.py download
  Saves every kept conversation (only those where the visitor ticked "help improve the answers")
  into review/chats-<date>.csv, with feedback, ready to open in Excel or Google Sheets.
  For each row, fill the columns:
    approved        Y if the conversation can be used for teaching (no identifying details left)
    better_answer   your corrected answer, if the chatbot's last answer was weak or wrong
    add_to_kb       Y to turn this into a new reviewed answer in chatbot/knowledge.json

Step 2, build the knowledge base and training file:
    python3 tools/chat_export.py build review/chats-2027-02-01.csv [clinic_qa.csv ...]
  - Rows with add_to_kb=Y are printed as JSON entries to paste into chatbot/knowledge.json.
  - Rows with approved=Y go into review/train.jsonl, the file used to fine-tune MedGemma (LoRA).
  clinic_qa.csv is optional: your own questions and answers from clinic, with columns
  question,answer (already de-identified by you). They go into train.jsonl too.

Needs Wrangler (npx wrangler) logged in to the Cloudflare account. The folder review/ is
ignored by git and by the website, so patient conversations never end up in the repository.
"""
import csv, datetime, json, pathlib, re, subprocess, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "review"
SYSTEM = ("You are the SarcomaHub assistant. Answer questions about bone and soft tissue tumours in plain, warm, "
          "simple language, without diagnosing, and point to urgent care when needed.")


def scrub(text):
    text = re.sub(r"[\w.+-]+@[\w-]+\.[\w.]+", "[email]", text)
    text = re.sub(r"\b\d{4}\s?\d{4}\s?\d{4}\b", "[id-number]", text)
    text = re.sub(r"\b[A-Z]{5}\d{4}[A-Z]\b", "[id-number]", text)
    return re.sub(r"(\+?\d[\d\s-]{8,}\d)", "[phone]", text)


def wrangler(*args):
    out = subprocess.run(["npx", "wrangler", "kv", *args, "--binding", "CHAT_LOG", "--remote"],
                         cwd=ROOT, capture_output=True, text=True, check=True).stdout
    return out


def download():
    OUT.mkdir(exist_ok=True)
    keys = [k["name"] for k in json.loads(wrangler("key", "list"))]
    feedback = {}
    for k in keys:
        if k.startswith("feedback:"):
            f = json.loads(wrangler("key", "get", k))
            feedback[f["id"]] = f
    rows = []
    for k in sorted(keys):
        if not k.startswith("chat:"):
            continue
        c = json.loads(wrangler("key", "get", k))
        msgs = c["messages"]
        transcript = "\n\n".join(("PATIENT: " if m["role"] == "user" else "BOT: ") + m["content"] for m in msgs)
        fb = feedback.get(c["id"], {})
        rows.append({
            "id": c["id"], "date": c["at"][:16].replace("T", " "), "page": c.get("page", ""),
            "urgent_flag": c.get("flag") or "", "rating": fb.get("rating", ""), "rating_note": fb.get("note", ""),
            "last_question": next((m["content"] for m in reversed(msgs) if m["role"] == "user"), ""),
            "last_answer": msgs[-1]["content"] if msgs and msgs[-1]["role"] == "assistant" else "",
            "transcript": transcript, "approved": "", "better_answer": "", "add_to_kb": "",
        })
    path = OUT / f"chats-{datetime.date.today()}.csv"
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]) if rows else ["id"])
        w.writeheader(); w.writerows(rows)
    print(f"{len(rows)} conversations saved to {path.relative_to(ROOT)}")


def build(files):
    OUT.mkdir(exist_ok=True)
    train, kb = [], []
    for name in files:
        with open(name, newline="", encoding="utf-8-sig") as f:
            for r in csv.DictReader(f):
                if "transcript" not in r:  # clinic_qa.csv: question,answer
                    if r.get("question") and r.get("answer"):
                        train.append([("user", r["question"]), ("assistant", r["answer"])])
                    continue
                q = r["last_question"]
                a = (r.get("better_answer") or "").strip() or r["last_answer"]
                if r.get("add_to_kb", "").strip().upper() == "Y":
                    slug = re.sub(r"[^a-z0-9]+", "-", q.lower()).strip("-")[:40]
                    kb.append({"id": slug, "question": q, "answer": a, "link": "", "reviewed": True})
                if r.get("approved", "").strip().upper() == "Y" and not r.get("urgent_flag"):
                    train.append([("user", q), ("assistant", a)])
    path = OUT / "train.jsonl"
    with path.open("w", encoding="utf-8") as f:
        for turns in train:
            msgs = [{"role": "system", "content": SYSTEM}] + [{"role": r, "content": scrub(t)} for r, t in turns]
            f.write(json.dumps({"messages": msgs}, ensure_ascii=False) + "\n")
    print(f"{len(train)} training examples written to {path.relative_to(ROOT)}")
    if kb:
        print("\nPaste these into the entries list in chatbot/knowledge.json (add a link if one fits):\n")
        print(",\n".join(json.dumps(e, indent=2, ensure_ascii=False) for e in kb))


if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "download":
        download()
    elif len(sys.argv) >= 3 and sys.argv[1] == "build":
        build(sys.argv[2:])
    else:
        print(__doc__)
