# c3_baseline.py
# Block C, part 3: no-retrieval baseline against the tool-using assistant.
# Every QASPER question for our 15 papers is answered twice:
#   baseline  -> the model alone, no tools and no paper text
#   assistant -> the function-calling assistant from c2_assistant.py
# Both answers are saved next to the QASPER gold answers, with a token F1 score.
import csv
import json
import os
import re
import unicodedata
from collections import Counter
from c2_assistant import client, MODEL, ask

OUT = "results_C_baseline_vs_assistant.csv"
COLUMNS = ["paper_id", "question_id", "answer_type", "question", "gold_answers",
           "baseline_answer", "assistant_answer", "tools_called", "cites_right_paper",
           "baseline_f1", "assistant_f1"]

style = ("Answer in one short phrase or sentence. For a yes/no question reply yes or no. "
         "If the paper does not give the answer, reply exactly: unanswerable.")

baseline_instructions = ("You answer questions about NLP research papers from your own knowledge. "
                         "You cannot see the paper text.")


def words(s):
    s = re.sub(r"\[[^\]]*\]", " ", s)          # drop citations like [1902.09666 p.3] before scoring
    s = unicodedata.normalize("NFKC", s).lower()
    s = re.sub(r"[^\w\s]", " ", s)              # every punctuation mark becomes a space, dashes too
    return [w for w in s.split() if w not in ("a", "an", "the")]


def token_f1(prediction, gold):
    p = words(prediction)
    g = words(gold)
    common = sum((Counter(p) & Counter(g)).values())
    if common == 0:
        return 0.0
    precision = common / len(p)
    recall = common / len(g)
    return 2 * precision * recall / (precision + recall)


with open("data/qasper_15.json", encoding="utf-8") as f:
    qasper = json.load(f)

done = set()
if os.path.exists(OUT):
    with open(OUT, encoding="utf-8", newline="") as f:
        done = {row["question_id"] for row in csv.DictReader(f)}
else:
    with open(OUT, "w", encoding="utf-8", newline="") as f:
        csv.writer(f).writerow(COLUMNS)

for paper_id, paper in qasper.items():
    for qa in paper["qas"]:
        if qa["question_id"] in done:        # rerun does not pay twice
            continue
        golds = []
        types = []
        for a in qa["answers"]:              # several annotators per question
            x = a["answer"]
            if x["unanswerable"]:
                golds.append("unanswerable")
                types.append("unanswerable")
            elif x["yes_no"] is not None:
                golds.append("yes" if x["yes_no"] else "no")
                types.append("yes_no")
            elif x["extractive_spans"]:
                golds.append(", ".join(x["extractive_spans"]))
                types.append("extractive")
            else:
                golds.append(x["free_form_answer"])
                types.append("free_form")

        query = f'About the paper "{paper["title"]}" (paper_id {paper_id}): {qa["question"]}\n{style}'

        response = client.responses.create(
            model=MODEL,
            instructions=baseline_instructions,
            input=[{"role": "user", "content": query}],
        )
        baseline_answer = response.output_text
        assistant_answer, calls = ask(query, show=False)

        row = [
            paper_id, qa["question_id"], types[0], qa["question"], " | ".join(golds),
            baseline_answer, assistant_answer, "; ".join(calls),
            "yes" if f"[{paper_id}" in assistant_answer else "no",
            round(max(token_f1(baseline_answer, gold) for gold in golds), 3),
            round(max(token_f1(assistant_answer, gold) for gold in golds), 3),
        ]
        with open(OUT, "a", encoding="utf-8", newline="") as f:
            csv.writer(f).writerow(row)
        print(paper_id, qa["question"][:60], "| baseline", row[9], "| assistant", row[10])

# Score again from the saved answers, so a change to token_f1 needs no new API calls.
with open(OUT, encoding="utf-8", newline="") as f:
    rows = list(csv.DictReader(f))
for row in rows:
    golds = row["gold_answers"].split(" | ")
    row["baseline_f1"] = round(max(token_f1(row["baseline_answer"], gold) for gold in golds), 3)
    row["assistant_f1"] = round(max(token_f1(row["assistant_answer"], gold) for gold in golds), 3)
with open(OUT, "w", encoding="utf-8", newline="") as f:
    writer = csv.DictWriter(f, fieldnames=COLUMNS)
    writer.writeheader()
    writer.writerows(rows)

# Summary: mean token F1 overall and per answer type.

with open("results_C_summary.csv", "w", encoding="utf-8", newline="") as f:
    writer = csv.writer(f)
    writer.writerow(["answer_type", "n_questions", "baseline_mean_f1", "assistant_mean_f1",
                     "assistant_cites_right_paper"])
    for answer_type in ["all", "extractive", "free_form", "yes_no", "unanswerable"]:
        group = [row for row in rows if answer_type in ("all", row["answer_type"])]
        if len(group) == 0:
            continue
        baseline = sum(float(row["baseline_f1"]) for row in group) / len(group)
        assistant = sum(float(row["assistant_f1"]) for row in group) / len(group)
        cited = sum(row["cites_right_paper"] == "yes" for row in group) / len(group)
        writer.writerow([answer_type, len(group), round(baseline, 3), round(assistant, 3), round(cited, 3)])
        print(answer_type, len(group), "baseline", round(baseline, 3), "assistant", round(assistant, 3))
