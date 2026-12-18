"""Run a live Block C smoke test on two questions from Block D."""
import argparse
import json
import os
from pathlib import Path
import re

CITATION = re.compile(r"\[(\d{4}\.\d{4,5})(?:\s+p{1,2}\.\s*(\d+(?:[–-]\d+)?))?\]")
STYLE = (
    "Answer yes/no questions with Yes or No. For other questions, give a short "
    "phrase or list. For comparisons, label each paper's answer. If you cannot "
    "answer, say unanswerable."
)


def prediction(question_id, answer):
    if not answer or not answer.strip():
        raise RuntimeError(f"Empty answer for {question_id}")
    citations = [
        {"paper_id": paper, **({"page": page} if page else {})}
        for paper, page in dict.fromkeys(CITATION.findall(answer))
    ]
    clean_answer = CITATION.sub("", answer).strip()
    if not clean_answer:
        raise RuntimeError(f"Only citations returned for {question_id}")
    return {"question_id": question_id, "answer": clean_answer, "citations": citations}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prompts", type=Path, help="Path to Block D prompts.json")
    parser.add_argument("--require-scoped", action="store_true",
                        help="Fail unless scoped searches cover every expected paper")
    args = parser.parse_args()
    prompts = json.loads(args.prompts.read_text(encoding="utf-8"))
    cases = []
    for kind in ("qasper", "comparison"):
        case = next((row for row in prompts if row["kind"] == kind), None)
        if case is None:
            parser.error(f"No {kind} questions in {args.prompts}")
        cases.append(case)

    root = Path(__file__).resolve().parent
    for name in ("c2_assistant.py", "data/blockC_chunks.json", "data/blockC_embeds.npy"):
        if not (root / name).is_file():
            parser.error(f"Missing {name}. Put this script beside c2_assistant.py.")
    if not list((root / "data/extracted").glob("*.json")):
        parser.error("Copy Block A's data/extracted directory into Block C's data folder.")

    os.chdir(root)
    from c2_assistant import MODEL, ask, client, functions

    search = functions["search_papers"]
    searches = []

    def track_search(query, paper_id=""):
        searches.append(paper_id)
        return search(query, paper_id)

    functions["search_papers"] = track_search
    results = {"rag": [], "baseline": []}
    failed_scope = False
    for case in cases:
        key = case["question_id"]
        expected = set(case["paper_ids"])
        query = f'{case["question"]}\n\n{STYLE}'
        searches.clear()
        rag_answer, tool_calls = ask(query, show=False)
        baseline = client.responses.create(
            model=MODEL,
            instructions="Answer using your own knowledge. You cannot see the papers.",
            input=[{"role": "user", "content": query}],
        )
        results["rag"].append(prediction(key, rag_answer))
        results["baseline"].append(prediction(key, baseline.output_text))

        scoped = set(searches) == expected
        failed_scope |= not scoped
        print(f"{case['kind']} {key}: both systems returned an answer")
        print(f"  Tools called: {', '.join(tool_calls) or '(none)'}")
        print(f"  Search paper IDs: {', '.join(paper or '(unscoped)' for paper in searches) or '(none)'}")
        print(f"  Expected: {', '.join(sorted(expected))}")
        print(f"  Scoped retrieval: {'pass' if scoped else 'check required'}")

    out = root / "block_c_smoke_results"
    out.mkdir(exist_ok=True)
    for system, rows in results.items():
        path = out / f"{system}.jsonl"
        path.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows), encoding="utf-8")
        print(f"Saved {path.relative_to(root)}")
    if args.require_scoped and failed_scope:
        parser.exit(1, "Scoped retrieval check failed. Prediction files were saved.\n")


if __name__ == "__main__":
    main()
