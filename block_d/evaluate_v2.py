"""Block D scoring, version 2. The original evaluate.py and its outputs are left unchanged.

Differences from version 1:
  - punctuation becomes a space before token F1 (same rule as Block C), so
    "BiLSTM+CNN(grapheme-level)" is not glued into one word
  - all 132 QASPER questions are scored; the original 30 are reported as a subset
  - yes/no and unanswerable questions also get a first-word match
  - results are split by answer type, with wins/losses/ties and a 95% bootstrap interval
  - grouped citations such as [1909.13104 p.4; 1910.12574 pp.4-6] are read in full

Usage (from this directory, standard library only, no API calls):
  python3 evaluate_v2.py build    # question file and predictions from the saved answers
  python3 evaluate_v2.py score    # results_v2/ and the demo table in ../block_c
"""
import argparse
import csv
import json
import random
import re
import unicodedata
from collections import Counter
from pathlib import Path
from statistics import mean

from evaluate import MANUAL, keyed, load_json, predictions, questions, reference, write_csv, write_json

ROOT = Path(__file__).resolve().parent
SYSTEMS = ("rag", "baseline")
TYPES = ("extractive", "free_form", "yes_no", "unanswerable")
FIRST_WORD_TYPES = ("yes_no", "unanswerable")
PAPER = r"\d{4}\.\d{4,5}"
CITATION_GROUP = re.compile(rf"\[[^\[\]]*{PAPER}[^\[\]]*\]")


def citations(answer):
    found = []
    for group in CITATION_GROUP.findall(answer):
        parts = re.split(rf"({PAPER})", group)
        for paper, rest in zip(parts[1::2], parts[2::2]):
            pages = re.findall(r"\d+(?:[–-]\d+)?", rest)
            found += [{"paper_id": paper, "page": page} for page in pages] or [{"paper_id": paper}]
    return [dict(item) for item in dict.fromkeys(tuple(c.items()) for c in found)]


def normalize(text):
    text = unicodedata.normalize("NFKC", CITATION_GROUP.sub(" ", text)).lower()
    return [w for w in re.sub(r"[^\w\s]", " ", text).split() if w not in ("a", "an", "the")]


def token_f1(prediction, gold):
    p, g = normalize(prediction), normalize(gold)
    if not p or not g:
        return 0.0
    return 2 * sum((Counter(p) & Counter(g)).values()) / (len(p) + len(g))


def first_word_match(prediction, golds):
    """1 if the answer opens with yes, no or unanswerable and any annotator gave that answer."""
    first = normalize(prediction)[:1]
    allowed = [[word] for word in ("yes", "no", "unanswerable")]
    return int(first in allowed and any(normalize(gold) == first for gold in golds))


def answer_type(annotation):
    if annotation["unanswerable"]:
        return "unanswerable"
    if annotation["yes_no"] is not None:
        return "yes_no"
    return "extractive" if annotation["extractive_spans"] else "free_form"


def bootstrap(differences, rounds=10000):
    """95% interval for the mean paired difference (assistant minus baseline)."""
    rng = random.Random(0)
    means = sorted(mean(rng.choices(differences, k=len(differences))) for _ in range(rounds))
    return means[int(rounds * 0.025)], means[int(rounds * 0.975)]


def build(args):
    with args.block_c_csv.open(encoding="utf-8-sig", newline="") as file:
        saved = keyed(csv.DictReader(file), "Block C CSV")
    rows = []
    records = {system: [] for system in SYSTEMS}
    for paper_id, paper in load_json(args.qasper).items():
        for qa in paper["qas"]:
            key = qa["question_id"]
            annotations = [item["answer"] for item in qa["answers"]]
            answer = saved.get(key)
            if not answer or answer["paper_id"] != paper_id or answer["question"] != qa["question"]:
                raise ValueError(f"No matching saved answer for question {key}")
            rows.append({
                "question_id": key, "kind": "qasper", "answer_type": answer_type(annotations[0]),
                "paper_ids": [paper_id], "paper_title": paper["title"], "question": qa["question"],
                "reference_answers": list(dict.fromkeys(reference(a) for a in annotations)),
                "evidence": [{"paper_id": paper_id, "text": text}
                             for text in dict.fromkeys(e for a in annotations for e in a["evidence"])],
            })
            for system, column in (("rag", "assistant_answer"), ("baseline", "baseline_answer")):
                records[system].append({"question_id": key, "answer": answer[column],
                                        "citations": citations(answer[column])})
    comparison = [row["question_id"] for row in load_json(args.comparison)]
    write_json(args.qasper_out, rows)
    args.predictions.mkdir(parents=True, exist_ok=True)
    for system in SYSTEMS:
        old = predictions(args.old_predictions / f"{system}.jsonl")
        for key in comparison:
            records[system].append({**old[key], "citations": citations(old[key]["answer"])})
        text = "".join(json.dumps(record, ensure_ascii=False) + "\n" for record in records[system])
        (args.predictions / f"{system}.jsonl").write_text(text, encoding="utf-8")
    print(f"Built {len(rows)} QASPER and {len(comparison)} comparison questions for each system")


def read_sheet(path, expected):
    """Read the review sheet. Blank cells mean not reviewed."""
    scores = {}
    with path.open(encoding="utf-8-sig", newline="") as file:
        for row in csv.DictReader(file):
            key = (row["question_id"], row["system"])
            if key not in expected or key in scores:
                raise ValueError(f"Unknown or duplicate row in {path.name}: {key}")
            scores[key] = {}
            for metric in MANUAL:
                value = row[metric].strip()
                if value and value not in {"0", "0.0", "0.5", "1", "1.0"}:
                    raise ValueError(f"{key}: {metric} must be blank, 0, 0.5 or 1")
                if value:
                    scores[key][metric] = float(value)
    return scores


def score(args):
    qasper = questions([args.qasper_out])
    subset = questions([args.subset])
    comparison = questions([args.comparison])
    systems = {system: predictions(args.predictions / f"{system}.jsonl") for system in SYSTEMS}
    expected = qasper.keys() | comparison.keys()
    for system, rows in systems.items():
        if rows.keys() != expected:
            raise ValueError(f"{system}: predictions do not match the questions. Run build first.")
    if not subset.keys() <= qasper.keys():
        raise ValueError("The 30-question subset is not part of the full set")

    args.out.mkdir(parents=True, exist_ok=True)
    details = []
    for key, question in qasper.items():
        golds = question["reference_answers"]
        row = {"question_id": key, "paper_id": question["paper_ids"][0],
               "answer_type": question["answer_type"],
               "in_original_30": "yes" if key in subset else "no",
               "question": question["question"], "reference_answers": " | ".join(golds)}
        for system in SYSTEMS:
            answer = systems[system][key]["answer"]
            row[f"{system}_answer"] = answer
            row[f"{system}_f1"] = max(token_f1(answer, gold) for gold in golds)
            row[f"{system}_first_word"] = (
                first_word_match(answer, golds) if question["answer_type"] in FIRST_WORD_TYPES else "")
        details.append(row)
    write_csv(args.out / "per_question.csv", list(details[0]), details)

    summary = []

    def add(group, metric, rag, baseline):
        gaps = [a - b for a, b in zip(rag, baseline)]
        low, high = bootstrap(gaps)
        summary.append({
            "question_set": group, "metric": metric, "n": len(gaps),
            "assistant": round(mean(rag), 3), "baseline": round(mean(baseline), 3),
            "gap": round(mean(gaps), 3), "ci_low": round(low, 3), "ci_high": round(high, 3),
            "assistant_better": sum(g > 0 for g in gaps), "baseline_better": sum(g < 0 for g in gaps),
            "ties": sum(g == 0 for g in gaps),
        })

    add("QASPER all", "token F1", *[[r[f"{s}_f1"] for r in details] for s in SYSTEMS])
    for kind in TYPES:
        group = [r for r in details if r["answer_type"] == kind]
        add(f"QASPER {kind}", "token F1", *[[r[f"{s}_f1"] for r in group] for s in SYSTEMS])
        if kind in FIRST_WORD_TYPES:
            add(f"QASPER {kind}", "first word", *[[r[f"{s}_first_word"] for r in group] for s in SYSTEMS])
    # The original 30 keep their original references, so only the scorer differs from version 1.
    add("QASPER original 30", "token F1", *[
        [max(token_f1(systems[s][key]["answer"], gold) for gold in row["reference_answers"])
         for key, row in subset.items()] for s in SYSTEMS])
    write_csv(args.out / "summary.csv", list(summary[0]), summary)

    sheet = args.out / "scoring_sheet.csv"
    if not sheet.exists():                       # never overwrite entered scores
        rows = []
        for key, question in comparison.items():
            for system in SYSTEMS:
                record = systems[system][key]
                rows.append({
                    "question_id": key, "system": system, "question": question["question"],
                    "reference_answer": " | ".join(question["reference_answers"]),
                    "evidence": "\n".join(f'{e["paper_id"]} p.{e["page"]}: {e["text"]}'
                                          for e in question["evidence"]),
                    "answer": record["answer"],
                    "citations": "; ".join(f'{c["paper_id"]} p.{c["page"]}' if "page" in c else c["paper_id"]
                                           for c in record["citations"]),
                    **dict.fromkeys(MANUAL, ""), "notes": "", "scored_by": "",
                })
        write_csv(sheet, list(rows[0]), rows)
    manual = read_sheet(sheet, {(key, system) for key in comparison for system in SYSTEMS})
    with sheet.open(encoding="utf-8-sig", newline="") as file:
        reviewers = sorted({row.get("scored_by", "").strip() for row in csv.DictReader(file)} - {""})
    manual_summary = []
    for metric in MANUAL:
        line = {"metric": metric, "n_questions": len(comparison)}
        for system, label in zip(SYSTEMS, ("assistant", "baseline")):
            values = [v[metric] for (_, s), v in manual.items() if s == system and metric in v]
            line[f"{label}_mean"] = round(mean(values), 3) if values else ""
            line[f"{label}_scored"] = len(values)
        line["scored_by"] = "; ".join(reviewers)
        manual_summary.append(line)
    write_csv(args.out / "manual_summary.csv", list(manual_summary[0]), manual_summary)

    # The demo page shows the first 8 rows of any results_D_*.csv in the Block C folder.
    if args.demo:
        rows = [{"questions": s["question_set"].replace("_", " "), "metric": s["metric"], "n": s["n"],
                 "assistant": s["assistant"], "baseline": s["baseline"],
                 "gap_95%_interval": f'{s["ci_low"]} to {s["ci_high"]}'} for s in summary]
        write_csv(args.demo, list(rows[0]), rows)

    for s in summary:
        print(f'{s["question_set"]:22} {s["metric"]:10} n={s["n"]:<4} assistant {s["assistant"]:.3f}  '
              f'baseline {s["baseline"]:.3f}  gap {s["gap"]:+.3f} ({s["ci_low"]:+.3f} to {s["ci_high"]:+.3f})')
    reviewed = sum("correctness" in v for v in manual.values())
    print(f"Comparison answers reviewed: {reviewed}/{2 * len(comparison)} "
          f"by {'; '.join(reviewers) or 'nobody yet'} ({sheet})")


def main():
    parser = argparse.ArgumentParser(description="FE524 Block D evaluation, version 2")
    parser.add_argument("command", choices=("build", "score"))
    parser.add_argument("--qasper", type=Path, default=ROOT / "../block_A/data/qasper_15.json")
    parser.add_argument("--block-c-csv", type=Path,
                        default=ROOT / "../block_c/results_C_baseline_vs_assistant.csv")
    parser.add_argument("--comparison", type=Path, default=ROOT / "data/comparison_questions_v2.json")
    parser.add_argument("--subset", type=Path, default=ROOT / "data/qasper_subset.json")
    parser.add_argument("--old-predictions", type=Path, default=ROOT / "predictions")
    parser.add_argument("--qasper-out", type=Path, default=ROOT / "data/qasper_all.json")
    parser.add_argument("--predictions", type=Path, default=ROOT / "predictions_v2")
    parser.add_argument("--out", type=Path, default=ROOT / "results_v2")
    parser.add_argument("--demo", type=Path, default=ROOT / "../block_c/results_D_summary.csv")
    parser.add_argument("--no-demo", dest="demo", action="store_const", const=None)
    args = parser.parse_args()
    try:
        {"build": build, "score": score}[args.command](args)
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(2, f"Error: {error}\n")


if __name__ == "__main__":
    main()
