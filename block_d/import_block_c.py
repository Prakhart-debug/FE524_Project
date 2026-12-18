"""Export Block C's saved QASPER predictions for the selected question IDs."""
import argparse
import csv
import json
from pathlib import Path

from evaluate import keyed, load_json, prediction_record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file", type=Path)
    parser.add_argument("--questions", type=Path, default=Path("data/qasper_subset.json"))
    parser.add_argument("--out", type=Path, default=Path("predictions"))
    args = parser.parse_args()

    with args.csv_file.open(encoding="utf-8-sig", newline="") as file:
        saved = keyed(csv.DictReader(file), "Block C CSV")
    records = {"rag": [], "baseline": []}
    for question in load_json(args.questions):
        key = question["question_id"]
        row = saved.get(key)
        if not row or row["paper_id"] != question["paper_ids"][0] or row["question"] != question["question"]:
            parser.error(f"Saved prediction does not match the evaluation question {key}")
        for system, column in (("rag", "assistant_answer"), ("baseline", "baseline_answer")):
            if not row[column].strip():
                parser.error(f"Missing {system} answer for {key}")
            records[system].append(prediction_record(key, row[column]))

    args.out.mkdir(parents=True, exist_ok=True)
    for system, rows in records.items():
        (args.out / f"{system}.qasper.jsonl").write_text(
            "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows), encoding="utf-8"
        )
    print(f"Imported {len(records['rag'])} matched QASPER questions for both systems")


if __name__ == "__main__":
    main()
