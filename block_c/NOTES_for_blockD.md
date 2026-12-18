# Block D breakdown: evaluation set + QA scoring

Block D owns three things from the split: the QASPER question subset, about 8 cross-paper comparison questions
with verified answers, and scoring RAG against the no-retrieval baseline. Block C already produced most of the
raw material, so D is mainly choosing, checking and scoring.

## What is already done for you (from Block C)
- `results_C_baseline_vs_assistant.csv`: all 132 QASPER questions for our 15 papers, one row each, with
  `gold_answers` (all annotators, joined with " | "), `baseline_answer` (model alone, no retrieval),
  `assistant_answer` (function-calling assistant with search), `tools_called`, `cites_right_paper`,
  and a first-pass token F1 for both.
- `results_C_summary.csv`: mean token F1 per answer type (first pass: baseline 0.289, assistant 0.488 overall).
- `results_C_comparison_table.csv`: the 8 extracted fields for all 15 papers in one table. Use it to draft the
  comparison questions quickly, then check against the PDFs.
- `c2_assistant.py` gives `ask(question, show=False)` for new questions. `c3_baseline.py` shows the baseline call.

## Step 1. Pick the question subset (about 30 min)
Open `results_C_baseline_vs_assistant.csv` and choose 40 to 60 questions. Suggested rule: keep questions where the
annotators agree on the answer type, keep a mix of extractive, free form, yes/no and unanswerable, and keep at least
2 questions per paper. Save `d_question_subset.csv` with `paper_id, question_id`. No API call is needed: the answers
are already in the file.

## Step 2. Fix the scoring rule (decide with the team, about 15 min)
Suggested:
- yes/no and unanswerable: exact match on the first word of the answer.
- extractive: token F1 (already in the file).
- free form: manual correct / partly correct / incorrect (2 / 1 / 0), reading `gold_answers` next to each answer.
  There are 31 free-form questions in total, so this is about 30 to 40 minutes by hand.
Add your scores as new columns, for example `baseline_manual`, `assistant_manual`.
Note: on yes/no, token F1 punishes an answer that adds a reason after "yes". First-word match is fairer
(both systems get 10 of 16 right on the full set).

## Step 3. Write about 8 cross-paper comparison questions (about 1 hour)
Draft from `results_C_comparison_table.csv`, then verify every answer in the PDFs (`data/pdfs`), because the table is
model output. Groups in our corpus that make good questions:
- offensive language / hate speech / harassment: 1902.09666, 1909.13104, 1910.12574
- Twitter data: 1605.05156, 1910.06592, 1901.05389, 1902.09666, 1909.13104, 1910.12574
- papers that introduce a new dataset or corpus: 1708.01065, 1911.01214, 2004.03090, 1902.09666, 1908.05828
- low-resource languages: 1908.05828 (Nepali NER), 1911.07555 (language identification)
Question stems to adapt (answers are yours to verify):
1. Which datasets do the three offensive-language papers use, and do any share a dataset?
2. Which of these three papers report macro-F1 and which report weighted F1?
3. Which papers in the collection build their own dataset, and how large is each?
4. Which papers evaluate with ROUGE or BLEU instead of F1?
5. Compare the model types used in 1909.13104 and 1910.12574.
6. Which papers use Twitter data, and what is each one classifying?
7. Compare the limitations stated in 1908.05828 and 1911.07555.
8. Which papers use pre-trained word embeddings or BERT, and which do not?
Save `d_comparison_questions.csv` with `question, paper_ids, verified_answer`.

## Step 4. Run the comparison questions (about 10 min, needs an API key)
```python
import csv
from c2_assistant import ask, client, MODEL

baseline_instructions = ("You answer questions about NLP research papers from your own knowledge. "
                         "You cannot see the paper text.")
with open("d_comparison_questions.csv", encoding="utf-8", newline="") as f:
    questions = list(csv.DictReader(f))
for q in questions:
    answer, calls = ask(q["question"], show=False)
    baseline = client.responses.create(model=MODEL, instructions=baseline_instructions,
                                       input=[{"role": "user", "content": q["question"]}]).output_text
    print(q["question"], "\nASSISTANT:", answer, "\nBASELINE:", baseline, "\n")
```

## Step 5. Score the comparison answers by hand (about 30 min)
For each answer, three checks, each yes or no: the right papers are named, the attributes (datasets, metrics,
methods) are correct, and the citations point to the right papers. Report the count out of 8 for each check,
for the assistant and for the baseline.

## Step 6. Hand back
- `d_question_subset.csv`, `d_comparison_questions.csv`, and one results file with your scores.
- Two small tables for the report: QA accuracy by answer type (baseline against RAG), and the 3 checks on the
  comparison questions.
- If Block B has its own RAG answers, score them with the same rule so all three systems sit in one table.
