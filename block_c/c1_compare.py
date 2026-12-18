# c1_compare.py
# Block C, part 1: cross-paper comparison table.
# Puts the 8 extracted fields of all 15 papers (Block A output) into one table.
import glob
import json
import pandas as pd

FIELDS = ["authors", "research_objective", "methodology", "datasets",
          "evaluation_metrics", "key_results", "limitations"]

rows = []
for path in sorted(glob.glob("data/extracted/*.json")):
    with open(path, encoding="utf-8") as f:
        paper = json.load(f)
    for field in ["authors", "datasets", "evaluation_metrics"]:
        paper[field] = "; ".join(paper[field])
    rows.append(paper)
table = pd.DataFrame(rows)


def compare_papers(paper_ids, fields):
    fields = [field for field in fields if field in FIELDS]
    picked = table[table["paper_id"].isin(paper_ids)]
    if len(picked) == 0:
        return "No paper matched these ids. Call list_papers to see the ids."
    return picked[["paper_id", "title"] + fields].to_csv(index=False)


if __name__ == "__main__":
    table.to_csv("results_C_comparison_table.csv", index=False)
    print(table[["paper_id", "datasets", "evaluation_metrics"]].to_string(index=False))
    print("\nSaved results_C_comparison_table.csv")
