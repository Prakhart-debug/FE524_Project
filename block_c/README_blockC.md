# Block C hand-off: comparison, function calling, no-retrieval baseline

Block C runs on the Block A data as it is (same folder layout, same 15 papers). Nothing in Block A was changed.

## Files
| Path | What it is | Main users |
|---|---|---|
| `c1_compare.py` | builds one table of the 8 extracted fields for all 15 papers; `compare_papers(paper_ids, fields)` | C, D |
| `c2_assistant.py` | the function-calling assistant (4 tools) the demo runs on; `ask(query)` returns the answer and the tools called | everyone (demo) |
| `c3_baseline.py` | answers every QASPER question twice: model alone (baseline) and assistant with tools; scores both | D |
| `c4_app.py` + `app/` | web page for the whole project: overview of blocks A to D, assistant, comparison, results. Shows any `results_B_*.csv` / `results_D_*.csv` file placed in the project folder | everyone (demo) |
| `NOTES_for_blockD.md` | step-by-step breakdown of Block D using the Block C result files | D |
| `results_C_comparison_table.csv` | the comparison table, one row per paper | D, report |
| `results_C_baseline_vs_assistant.csv` | one row per QASPER question: gold answers, both answers, tools called, token F1 | D, report |
| `results_C_summary.csv` | mean token F1 per answer type, baseline against assistant | report |
| `data/blockC_chunks.json`, `data/blockC_embeds.npy` | page text cut into 200-token chunks (50 overlap) and their embeddings | C only |
| `app/shots/` | screenshots of the demo page | slides |

## Setup
Python packages: `pip install -r requirements_blockC.txt` (openai, python-dotenv, numpy, pandas, tiktoken, flask).
Put your OWN key in a `.env` file next to the scripts: `OPENAI_API_KEY=...`
Run everything from the project folder (the one that holds `data/`).

## Run
```
python c1_compare.py      # writes results_C_comparison_table.csv (no API call)
python c2_assistant.py    # 3 demo questions, then type your own
python c3_baseline.py     # 132 questions x 2 answers, about 30 minutes; rerun skips finished questions
python c4_app.py          # then open http://127.0.0.1:5524 (do not open app/index.html as a file)
```
The chunk and embedding files are included, so `c2_assistant.py` does not embed again.

## Vercel visit dashboard

For a Vercel Flask deployment, set the project Root Directory to `block_c`. The `pyproject.toml` entry point loads `c4_app:app`. Keep `OPENAI_API_KEY` configured for the existing demo.

1. Connect hosted Postgres. The first recorded visit creates the table using `visits.sql`. If the connection role lacks permission to create tables, run `visits.sql` once with the database owner before deploying.
2. Set `VISITS_DATABASE_URL` to the database connection string and `VISITS_ADMIN_PASSWORD` to a strong, unique password in Vercel's Production environment. Keep both values server-side.
3. Redeploy. Open `/admin/visits` on the production site and sign in with username `admin` and the configured password.

The tracker records new home-page requests in production. It shows timestamps in New York time and retains 30 days of history. Expired rows are removed on the next recorded visit.

## The four tools (function calling)
| Tool | What it returns |
|---|---|
| `list_papers()` | paper_id and title of the 15 papers |
| `get_paper_info(paper_id)` | the 8 extracted fields of one paper (`data/extracted`) |
| `compare_papers(paper_ids, fields)` | the comparison table for the chosen papers and fields |
| `search_papers(query, paper_id="")` | the 5 best passages by embedding similarity, each with paper_id and page |

The model decides which tool to call (same loop as the HW07 pattern: `responses.create` with `tools`, run each
`function_call`, send back `function_call_output`, repeat until there is no tool call). Answers cite the source
like `[1902.09666 p.3]`.

## Use it from your own code
```python
from c2_assistant import ask, search_papers
from c1_compare import table, compare_papers

answer, calls = ask("Compare the datasets of 1902.09666 and 1910.12574.", show=False)
print(compare_papers(["1902.09666", "1910.12574"], ["datasets", "evaluation_metrics"]))
```

## Notes for B and D
- **B:** `search_papers` is a small built-in search so the assistant works on its own. To use Block B retrieval in the
  demo, replace the body of `search_papers` in `c2_assistant.py` with a call to your search function and return the
  passages in the same `<retrieved_knowledge paper_id=... page=...>` form. Nothing else changes.
- **D:** the baseline is the same question with no tools and no paper text. Both systems get the paper title and the same
  answer-style line. `results_C_baseline_vs_assistant.csv` keeps the raw answers, so you can score them with any rule.
  The token F1 in the file is a first score (citations removed, best match over the annotators); replace it if we agree
  on another rule. `answer_type` is the type given by the first annotator.
- **D:** for the cross-paper comparison questions, call `ask(question, show=False)` for the assistant answer; the same
  question sent with `baseline_instructions` (see `c3_baseline.py`) gives the baseline answer.
- `data/extracted` is model output (Block A scored it). The comparison table inherits its errors.

## Results of the Dec 18 run (132 QASPER questions, mean token F1)
| Answer type | Questions | Baseline (no retrieval) | Assistant (tools) |
|---|---|---|---|
| All | 132 | 0.289 | 0.488 |
| Extractive | 76 | 0.241 | 0.510 |
| Free form | 31 | 0.221 | 0.342 |
| Yes/no | 16 | 0.625 | 0.530 |
| Unanswerable | 9 | 0.328 | 0.741 |

The assistant scored higher on 91 questions, lower on 22, equal on 19. It cited the right paper in 125 of 132 answers
and made 301 tool calls (204 search_papers, 97 get_paper_info). Answers change a little between runs.
