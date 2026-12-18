# FE524 Block D evaluation

Requires Python 3.9 or later and uses only the standard library. Run commands from this directory.

## Smoke test

```bash
python3 evaluate.py score --questions examples/questions.synthetic.json \
  --rag examples/rag.synthetic.jsonl --baseline examples/baseline.synthetic.jsonl \
  --manual examples/manual_scores.synthetic.csv --out smoke_results
```

The examples are synthetic. Use them to check the file formats and the scoring workflow.

## Project evaluation set

- `data/paper_manifest.json` mirrors Block A's 15 arXiv IDs.
- `data/qasper_subset.json` contains 30 annotated QASPER questions, two from each paper. The script chooses by sorted question ID within each paper after filtering for answerable annotations with text evidence. Figure and table placeholders are excluded, and the original wording and qualifying references are preserved. Block A combined QASPER v0.3 development and test records, so report this as a project subset of the supplied corpus.
- `data/comparison_questions.json` contains eight questions with reference answers verified against Block A's source PDFs. Evidence notes are paraphrases, with 1-based PDF page numbers and search anchors.
- `data/prompts.json` contains the 38 questions to give Blocks B and C. Both systems should answer every question under the same question ID.

The question sets and prompts are ready to use. To regenerate the QASPER subset with the Block A ZIP extracted beside this directory, run:

```bash
python3 evaluate.py prepare-qasper ../blockA/data/qasper_15.json data/paper_manifest.json \
  --text-only --limit 30 --out data/qasper_subset.json
```

## Run the same questions through both systems

```bash
python3 evaluate.py export-prompts --questions data/qasper_subset.json data/comparison_questions.json \
  --out data/prompts.json
```

Send the same exported questions and paper titles in the question text to the RAG assistant and baseline. The export includes paper titles in the question text for both systems. Use the same model and generation settings where possible. The baseline should get the question and paper titles only, with document retrieval, extracted fields, and lookup tools disabled. The RAG assistant can use the project corpus and its normal tools. Keep the references and gold evidence files out of both model inputs. Ask both to use `unanswerable` when they cannot answer.

Save one JSON object per line in `rag.jsonl` and `baseline.jsonl`. Fields are `question_id`, `answer`, and optional `citations`. See the examples. The scorer works from saved predictions so you can revise scores without calling the model again.

## Score and review

```bash
python3 evaluate.py score --questions data/qasper_subset.json data/comparison_questions.json \
  --rag rag.jsonl --baseline baseline.jsonl --out results
```

Read answers and evidence in `results/per_question.csv`. Copy `results/manual_scores_template.csv` to `manual_scores.csv` and review the cases against the original papers. Use the same set of questions for both systems when reporting a manual metric. Leave cells blank when unreviewed or inapplicable.

| Manual score | 1 | 0.5 | 0 |
|---|---|---|---|
| Correctness | All required facts are right | Some required facts are right | Core answer is wrong or absent |
| Factual support | Source papers support all material claims | Papers support some material claims | Papers support none of the core claims |
| Citation accuracy | Citations substantiate all material claims | Citations support some material claims | Citations fail to support core claims or RAG omits them when required |
| Comparison accuracy | Each required fact is attributed to the right paper | Some attributions are correct | Core facts are assigned to the wrong papers or omitted |

Leave baseline citation accuracy blank when citations were not requested. Leave comparison accuracy blank on QASPER rows. Treat justified abstention as correct on unanswerable questions and leave factual support and citation accuracy blank when there are no claims or citations to verify.

Pass `--manual manual_scores.csv` to the same score command to include those ratings. The template is created once per output folder to preserve edits. Use a fresh output folder for a different question set.

The summary reports normalized exact match and best reference token F1 for QASPER. Missing responses count as zero for automated metrics and appear in the answer coverage count. Manual averages include scored rows only. Use `n_scored`, `n_questions`, and `n_answered` when reporting results. Compare the two systems by question set and include a concrete error example in the report. Block B owns Precision@k and Recall@k.

QASPER data and official evaluator
https://github.com/allenai/qasper-led-baseline/blob/main/scripts/evaluator.py

## Run status and remaining comparison questions

The included `predictions/*.qasper.jsonl` files came from the saved Block C CSV. The `rag` file represents the integrated Block C assistant using tools. Block B's CSV is retrieval-only. The import matched the paper, original wording and question ID for all 30 selected questions. Recognized arXiv citations are retained for manual review and removed from answer text during automated scoring.

`results_qasper/` holds the real 30-question score. To gather the remaining eight responses per system, put `blockA/`, `blockC/`, and this `block_d/` directory next to one another. Extract the contents of the Block C ZIP into `blockC/`. Run these commands inside `block_d/` using your own course API credentials in Block C's local `.env` or environment.

```bash
mkdir -p ../blockC/data/extracted
cp ../blockA/data/extracted/*.json ../blockC/data/extracted/
uv run --with-requirements ../blockC/requirements_blockC.txt python run_comparisons.py --block-c ../blockC --limit 1
uv run --with-requirements ../blockC/requirements_blockC.txt python run_comparisons.py --block-c ../blockC
python3 evaluate.py score --questions data/qasper_subset.json data/comparison_questions.json \
  --rag predictions/rag.jsonl --baseline predictions/baseline.jsonl --out results
```

The first command with the runner checks one comparison. The second resumes and fills in the rest. Both systems receive the same comparison prompts. The runner preserves the cached QASPER answers and records the new comparison answers in the combined JSONL files. The comparison metrics require the manual review described above.
