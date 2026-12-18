import argparse
import csv
import json
import re
import string
from collections import Counter
from pathlib import Path
from statistics import mean


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def write_csv(path, fields, rows):
    with path.open("w", encoding="utf-8", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def arxiv_id(value):
    value = value.strip().rstrip("/").removesuffix(".pdf")
    value = re.sub(r"^https?://(?:www\.)?arxiv\.org/(?:abs|pdf)/|^arxiv:", "", value, flags=re.I)
    return re.sub(r"v\d+$", "", value)


def reference(annotation):
    if annotation.get("unanswerable"):
        return "unanswerable"
    if annotation.get("extractive_spans"):
        return ", ".join(annotation["extractive_spans"])
    if annotation.get("free_form_answer"):
        return annotation["free_form_answer"]
    if annotation.get("yes_no") is not None:
        return "yes" if annotation["yes_no"] else "no"
    raise ValueError("QASPER annotation is missing an answer")


def prepare(args):
    if args.limit < 1:
        raise ValueError("--limit must be positive")
    manifest = load_json(args.manifest)
    corpus = {arxiv_id(paper["arxiv_id"]): paper for paper in manifest}
    by_paper = []
    for source_id, paper in sorted(load_json(args.qasper).items()):
        if arxiv_id(source_id) not in corpus:
            continue
        questions = []
        for qa in sorted(paper["qas"], key=lambda row: row["question_id"]):
            annotations = [item["answer"] for item in qa["answers"]]
            if args.text_only:
                annotations = [
                    a for a in annotations
                    if not a["unanswerable"] and any(
                        passage.strip() and "FLOAT SELECTED" not in passage
                        for passage in a["evidence"]
                    )
                ]
            if not annotations:
                continue
            paper_id = corpus[arxiv_id(source_id)]["paper_id"]
            questions.append({
                "question_id": qa["question_id"],
                "kind": "qasper",
                "paper_ids": [paper_id],
                "question": qa["question"],
                "reference_answers": list(dict.fromkeys(reference(a) for a in annotations)),
                "evidence": [
                    {"paper_id": paper_id, "text": passage}
                    for passage in dict.fromkeys(p for a in annotations for p in a.get("evidence", []))
                    if not args.text_only or (passage.strip() and "FLOAT SELECTED" not in passage)
                ],
                "arxiv_id": source_id,
                "paper_title": paper["title"],
            })
        if questions:
            by_paper.append(questions)
    selected = []
    for index in range(max(map(len, by_paper), default=0)):
        selected.extend(group[index] for group in by_paper if index < len(group))
        if len(selected) >= args.limit:
            break
    if not selected:
        raise ValueError("No annotated questions matched the corpus manifest in this QASPER split")
    write_json(args.out, selected[:args.limit])
    print(f"Saved {len(selected[:args.limit])} questions from {len({row['arxiv_id'] for row in selected[:args.limit]})} indexed papers")


def keyed(rows, label, field="question_id"):
    result = {}
    for row in rows:
        key = row[field]
        if not key or key in result:
            raise ValueError(f"{label}: missing or duplicate {field} {key!r}")
        result[key] = row
    return result


def questions(paths):
    rows = keyed([row for path in paths for row in load_json(path)], "Evaluation set")
    if not rows:
        raise ValueError("Evaluation set is empty")
    for key, row in rows.items():
        if row["kind"] not in {"qasper", "comparison"} or not row["question"].strip():
            raise ValueError(f"{key}: expected a question and kind qasper or comparison")
        if not row["reference_answers"] or any(not ref.strip() for ref in row["reference_answers"]):
            raise ValueError(f"{key}: add verified reference answers before evaluation")
        minimum = 2 if row["kind"] == "comparison" else 1
        if len(set(row["paper_ids"])) < minimum or any(not p.strip() for p in row["paper_ids"]):
            raise ValueError(f"{key}: expected at least {minimum} distinct paper IDs")
        if row["kind"] == "comparison":
            evidence_papers = {item["paper_id"] for item in row["evidence"] if item["text"].strip()}
            if not set(row["paper_ids"]) <= evidence_papers:
                raise ValueError(f"{key}: add supporting evidence for each comparison paper")
    return rows


CITATION = re.compile(r"\[(\d{4}\.\d{4,5})(?:\s+p{1,2}\.\s*(\d+(?:[–-]\d+)?))?\]")


def prediction_record(question_id, answer):
    citations = [
        {"paper_id": paper, **({"page": page} if page else {})}
        for paper, page in dict.fromkeys(CITATION.findall(answer))
    ]
    return {"question_id": question_id, "answer": answer, "citations": citations}


def normalize(answer):
    answer = CITATION.sub(" ", answer)
    answer = answer.lower().translate(str.maketrans("", "", string.punctuation))
    return re.sub(r"\b(a|an|the)\b", " ", answer).split()


def token_f1(prediction, reference_answer):
    pred = normalize(prediction)
    gold = normalize(reference_answer)
    if not pred or not gold:
        return 0.0
    overlap = sum((Counter(pred) & Counter(gold)).values())
    return 2 * overlap / (len(pred) + len(gold))


def export(args):
    rows = questions(args.questions)
    prompts = []
    for row in rows.values():
        prompt = {key: row[key] for key in ("question_id", "kind", "question", "paper_ids")}
        if row.get("paper_title"):
            prompt["question"] = f'Paper: {row["paper_title"]}\nQuestion: {row["question"]}'
        prompts.append(prompt)
    write_json(args.out, prompts)


MANUAL = ("correctness", "factual_support", "citation_accuracy", "comparison_accuracy")


def predictions(path):
    return keyed([json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()], str(path))


def evaluate(args):
    gold = questions(args.questions)
    systems = {"rag": predictions(args.rag), "baseline": predictions(args.baseline)}
    for system, rows in systems.items():
        unknown = rows.keys() - gold.keys()
        if unknown:
            raise ValueError(f"{system}: unknown question IDs: {', '.join(sorted(unknown))}")
    reviews = {}
    if args.manual:
        with args.manual.open(encoding="utf-8-sig", newline="") as file:
            for row in csv.DictReader(file):
                key = (row["question_id"], row["system"])
                if key in reviews or key[1] not in systems or key[0] not in gold:
                    raise ValueError(f"Invalid or duplicate manual score row {key}")
                reviews[key] = row

    details = []
    for system, rows in systems.items():
        for key, question in gold.items():
            prediction = rows.get(key, {})
            answer = prediction.get("answer", "")
            if not isinstance(answer, str):
                raise ValueError(f"{system}/{key}: answer must be a string")
            answered = bool(answer.strip())
            row = {
                "question_id": key, "system": system, "kind": question["kind"],
                "status": "answered" if answered else "missing",
                "question": question["question"],
                "reference_answers": json.dumps(question["reference_answers"], ensure_ascii=False),
                "evidence": json.dumps(question["evidence"], ensure_ascii=False),
                "answer": answer,
                "citations": json.dumps(prediction.get("citations", []), ensure_ascii=False),
            }
            refs = question["reference_answers"]
            if question["kind"] == "qasper":
                row["exact_match"] = int(answered and any(normalize(answer) == normalize(ref) for ref in refs))
                row["token_f1"] = max(token_f1(answer, ref) for ref in refs) if answered else 0
            review = reviews.get((key, system), {})
            for metric in MANUAL:
                value = review.get(metric, "").strip()
                if not value:
                    continue
                if value not in {"0", "0.0", "0.5", "1", "1.0"}:
                    raise ValueError(f"{system}/{key}: {metric} must be blank, 0, 0.5 or 1")
                if not answered or (metric == "comparison_accuracy" and question["kind"] != "comparison"):
                    raise ValueError(f"{system}/{key}: {metric} does not apply to this row")
                row[metric] = float(value)
            row["notes"] = review.get("notes", "")
            details.append(row)

    summary = []
    for system in systems:
        for kind in sorted({row["kind"] for row in details}):
            group = [row for row in details if row["system"] == system and row["kind"] == kind]
            metrics = MANUAL
            if kind == "qasper":
                metrics = ("exact_match", "token_f1") + MANUAL[:-1]
            for metric in metrics:
                scores = [row[metric] for row in group if metric in row]
                summary.append({
                    "system": system, "kind": kind, "metric": metric,
                    "mean": round(mean(scores), 4) if scores else "",
                    "n_scored": len(scores), "n_questions": len(group),
                    "n_answered": sum(row["status"] == "answered" for row in group),
                })

    args.out.mkdir(parents=True, exist_ok=True)
    fields = ["question_id", "system", "kind", "status", "question", "reference_answers",
              "evidence", "answer", "citations", "exact_match", "token_f1", *MANUAL, "notes"]
    write_csv(args.out / "per_question.csv", fields, details)
    write_csv(args.out / "summary.csv", list(summary[0]), summary)
    review_path = args.out / "manual_scores_template.csv"
    if not review_path.exists():
        write_csv(review_path, ["question_id", "system", *MANUAL, "notes"], [
            {"question_id": row["question_id"], "system": row["system"]}
            for row in details if row["status"] == "answered"
        ])
    for system, rows in systems.items():
        print(f"{system}: {sum(bool(row.get('answer', '').strip()) for row in rows.values())}/{len(gold)} answered")
    print(f"Saved scores in {args.out}")


def main():
    parser = argparse.ArgumentParser(description="FE524 Block D evaluation")
    commands = parser.add_subparsers(dest="command", required=True)
    prep = commands.add_parser("prepare-qasper")
    prep.add_argument("qasper", type=Path)
    prep.add_argument("manifest", type=Path)
    prep.add_argument("--limit", type=int, default=30)
    prep.add_argument("--text-only", action="store_true")
    prep.add_argument("--out", type=Path, required=True)
    prep.set_defaults(run=prepare)
    prompts = commands.add_parser("export-prompts")
    score = commands.add_parser("score")
    for command in (prompts, score):
        command.add_argument("--questions", type=Path, nargs="+", required=True)
        command.add_argument("--out", type=Path, required=True)
    prompts.set_defaults(run=export)
    score.add_argument("--rag", type=Path, required=True)
    score.add_argument("--baseline", type=Path, required=True)
    score.add_argument("--manual", type=Path)
    score.set_defaults(run=evaluate)
    args = parser.parse_args()
    try:
        args.run(args)
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(2, f"Error: {error}\n")


if __name__ == "__main__":
    main()
