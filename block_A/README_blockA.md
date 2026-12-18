# Block A hand-off: 15 papers, page text, extracted fields, QASPER questions

Everyone works on the SAME 15 QASPER papers. QASPER paper_id = arXiv id.

## Files
| Path | What it is | Main users |
|---|---|---|
| `corpus.csv` | the 15 papers: paper_id, title, n_questions, pdf_url | everyone |
| `data/pdfs/<id>.pdf` | original PDFs | B (if you want to re-parse) |
| `data/text/<id>.json` | `{paper_id, title, pages: [text of page 1, page 2, ...]}` from PyMuPDF | B, C |
| `data/extracted/<id>.json` | 8 fields extracted by `gpt-6-luna`: title, authors, research_objective, methodology, datasets, evaluation_metrics, key_results, limitations | C, D |
| `data/qasper_15.json` | QASPER entries for the 15 papers: questions, answers, evidence (132 questions) | B, D |
| `gold.py`, `step3_score.py`, `results_*.csv` | Block A scoring (A only, FYI) | A |
| `step1_corpus.py`, `step1b_save_qasper.py`, `step2_extract.py` | how Block A data was made (rerun not needed) | FYI |

`data/extracted` is MODEL OUTPUT, not ground truth. Block A scored it: see `results_summary.csv`. Do not use it as gold answers unless you checked them against the paper.

## Setup
Python packages: `openai pydantic python-dotenv pymupdf`.
Put your OWN key in a `.env` file next to your script: `OPENAI_API_KEY=...` (never commit it or paste it in chat).
Pattern from class homework: `load_dotenv(); client = OpenAI()`, model `"gpt-6-luna"`.

## Load the data
```python
import json, unicodedata

pages = json.load(open("data/text/1902.09666.json", encoding="utf-8"))["pages"]      # list of page strings
fields = json.load(open("data/extracted/1902.09666.json", encoding="utf-8"))          # fields["datasets"], ...
qasper = json.load(open("data/qasper_15.json", encoding="utf-8"))                     # dict: paper_id -> paper

def clean(s):                                      # PDF text has ligatures (fi, fl) -> normalise before matching
    return unicodedata.normalize("NFKC", s).lower()

for qa in qasper["1902.09666"]["qas"]:
    question = qa["question"]
    for a in qa["answers"]:                        # several annotators per question
        x = a["answer"]    # keys: unanswerable, yes_no, extractive_spans, free_form_answer, evidence
        # x["evidence"] = list of paragraph texts; skip entries starting with "FLOAT SELECTED" (tables/figures)
```
Questions with a usable answer: `x["unanswerable"]` is False and `x["evidence"]` has at least one non-FLOAT entry.

## Suggested use per block (owners decide the details)
- **B (chunking + RAG + retrieval scoring):** chunk `data/text/*.json`, embed, retrieve top-k for each QASPER question, score Precision@k / Recall@k against `evidence`.
  PDF text does not match QASPER text exactly (two-column mixing, ligatures), so agree ONE hit rule for everybody.
  Proposal: a chunk is a hit if at least 50% of the evidence's word tokens (after `clean`) appear in the chunk.
- **C (comparison + function calling + no-retrieval baseline):** compare papers using `data/extracted/*.json`;
  function-calling pattern is in the HW07/HW08 code. Baseline = same question answered with no retrieved text.
- **D (QASPER subset + comparison questions + QA scoring):** choose the question subset from `data/qasper_15.json`,
  write about 8 cross-paper comparison questions (datasets, metrics, methods) and check their answers against the papers yourself.
  Agree how QA is scored: yes/no and unanswerable can be exact match; extractive/free-form needs a rule (manual correct/incorrect, or token F1).

Reminder: AI tools are fine for code, NOT for the write-up or the presentation.
