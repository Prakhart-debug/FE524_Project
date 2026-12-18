import glob
import json
import os
import re
import duckdb
import csv
import unicodedata
from dotenv import load_dotenv
from openai import OpenAI

load_dotenv()
client = OpenAI()

def openai_embed(texts, batch_size=100):
    embeddings = []
    for i in range(0, len(texts), batch_size):
        response = client.embeddings.create(model="text-embedding-3-small", input=texts[i:i + batch_size])
        for d in response.data:
            embeddings.append(d.embedding)
    return embeddings

db_path = "data/chunks.duckdb"

HEADING = re.compile(r"^\s*(\d{1,2}(\.\d{1,2})*\.?\s+[A-Z][a-z]|abstract\s*$|introduction\s*$|conclusions?\s*$|related work\s*$|references\s*$)", re.IGNORECASE)

def is_heading(line):
    return len(line.split()) <= 15 and HEADING.match(line) is not None

def fixed_chunks(pages, size=200, overlap=50):
    words = []
    word_pages = []
    for page_num, text in enumerate(pages, start=1):
        for w in text.split():
            words.append(w)
            word_pages.append(page_num)

    chunks = []
    for start in range(0, len(words), size - overlap):
        chunks.append({"page": word_pages[start], "text": " ".join(words[start:start + size])})
        if start + size >= len(words):
            break
    return chunks

def section_chunks(pages, max_words=250):
    chunks = []
    current = []
    current_page = 1
    current_words = 0
    for page_num, text in enumerate(pages, start=1):
        for line in text.split("\n"):
            if not line.strip():
                continue
            n = len(line.split())
            if current and (is_heading(line) or current_words + n > max_words):
                chunks.append({"page": current_page, "text": "\n".join(current)})
                current = []
                current_words = 0
            if not current:
                current_page = page_num
            current.append(line.strip())
            current_words += n
    if current:
        chunks.append({"page": current_page, "text": "\n".join(current)})
    return chunks

all_chunks = []
for path in sorted(glob.glob("data/text/*.json")):
    pid = os.path.basename(path)[:-5]
    with open(path, encoding="utf-8") as f:
        pages = json.load(f)["pages"]
    for i, c in enumerate(fixed_chunks(pages)):
        all_chunks.append({"paper_id": pid, "chunker": "fixed", "chunk_id": i, "page": c["page"], "text": c["text"]})
    for i, c in enumerate(section_chunks(pages)):
        all_chunks.append({"paper_id": pid, "chunker": "section", "chunk_id": i, "page": c["page"], "text": c["text"]})

with open("data/chunks.json", "w", encoding="utf-8") as f:
    json.dump(all_chunks, f, ensure_ascii=False)

for chunker in ["fixed", "section"]:
    sizes = [len(c["text"].split()) for c in all_chunks if c["chunker"] == chunker]
    print(chunker, len(sizes), "chunks, average", round(sum(sizes) / len(sizes)), "words")
    
if not os.path.exists(db_path):
    embeddings = openai_embed([c["text"] for c in all_chunks])
    rows = []
    for c, e in zip(all_chunks, embeddings):
        rows.append([c["paper_id"], c["chunker"], c["chunk_id"], c["page"], c["text"], e])

    with duckdb.connect(db_path) as db:
        db.execute("""
            CREATE TABLE chunks (
                paper_id VARCHAR,
                chunker VARCHAR,
                chunk_id INTEGER,
                page INTEGER,
                text VARCHAR,
                embedding FLOAT[1536]
            )
        """)
        db.executemany("INSERT INTO chunks VALUES (?, ?, ?, ?, ?, ?)", rows)

with duckdb.connect(db_path, read_only=True) as db:
    print(db.execute("SELECT chunker, COUNT(*) FROM chunks GROUP BY chunker").fetchall())
    
def clean(s):
    return unicodedata.normalize("NFKC", s).lower()


def words(s):
    return re.findall(r"\w+", clean(s))


def grams(word_list, n):
    out = set()
    for i in range(len(word_list) - n + 1):
        out.add(tuple(word_list[i:i + n]))
    return out


def is_hit(evidence, chunk_text, n):
    ev = grams(words(evidence), n)
    if not ev:
        return False
    ch = grams(words(chunk_text), n)
    return len(ev & ch) / len(ev) >= 0.5


def search(query_emb, paper_id, chunker, k):
    with duckdb.connect(db_path, read_only=True) as db:
        return db.execute("""
            SELECT chunk_id, page, text
            FROM chunks
            WHERE paper_id = ? AND chunker = ?
            ORDER BY array_cosine_similarity(embedding, ?::FLOAT[1536]) DESC
            LIMIT ?
        """, [paper_id, chunker, query_emb, k]).fetchall()


def retrieve(question, paper_id, k=5, chunker="fixed"):
    return search(openai_embed([question])[0], paper_id, chunker, k)

if __name__ == "__main__":
    qasper = json.load(open("data/qasper_15.json", encoding="utf-8"))

    questions = []
    for pid, paper in qasper.items():
        for qa in paper["qas"]:
            evidence = []
            for a in qa["answers"]:
                x = a["answer"]
                if x["unanswerable"]:
                    continue
                for e in x["evidence"]:
                    if not e.startswith("FLOAT SELECTED") and e not in evidence:
                        evidence.append(e)
            if evidence:
                questions.append({"paper_id": pid, "question": qa["question"], "evidence": evidence})
    print(len(questions), "questions with evidence")

    question_embs = openai_embed([q["question"] for q in questions])

    detail = []
    for q, q_emb in zip(questions, question_embs):
        for chunker in ["fixed", "section"]:
            top = search(q_emb, q["paper_id"], chunker, 5)
            for rule, n in [("words", 1), ("bigrams", 2)]:
                for k in [1, 3, 5]:
                    top_k = top[:k]
                    chunk_hits = 0
                    for chunk in top_k:
                        if any(is_hit(e, chunk[2], n) for e in q["evidence"]):
                            chunk_hits += 1
                    evidence_found = 0
                    for e in q["evidence"]:
                        if any(is_hit(e, chunk[2], n) for chunk in top_k):
                            evidence_found += 1
                    detail.append({
                        "paper_id": q["paper_id"], "question": q["question"], "chunker": chunker,
                        "rule": rule, "k": k,
                        "precision": chunk_hits / k,
                        "recall": evidence_found / len(q["evidence"]),
                    })

    with open("results_b_detail.csv", "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=detail[0].keys())
        writer.writeheader()
        writer.writerows(detail)

    summary = []
    for rule in ["words", "bigrams"]:
        for chunker in ["fixed", "section"]:
            for k in [1, 3, 5]:
                rows = [d for d in detail if d["rule"] == rule and d["chunker"] == chunker and d["k"] == k]
                summary.append({
                    "rule": rule, "chunker": chunker, "k": k,
                    "precision": round(sum(r["precision"] for r in rows) / len(rows), 3),
                    "recall": round(sum(r["recall"] for r in rows) / len(rows), 3),
                })

    with open("results_b_summary.csv", "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=summary[0].keys())
        writer.writeheader()
        writer.writerows(summary)

    for s in summary:
        print(s["rule"], s["chunker"], f"k={s['k']}", "P", s["precision"], "R", s["recall"])