# Block B hand-off: chunks, retrieval, Precision@k / Recall@k

Block B splits the Block A page text (`data/text/*.json`) into chunks, embeds them, and retrieves the top-k chunks for a question. Use `retrieve()` from `block_b.py` as the retrieval step of your RAG pipeline.

## Files
| Path | What it is | Main users |
|---|---|---|
| `block_b.py` | chunking, embedding, `retrieve()`, and the retrieval scoring | B; C and D import `retrieve` |
| `data/chunks.duckdb` | all chunks with their embeddings (`text-embedding-3-small`, 1536 numbers) | `retrieve()` reads it |
| `data/chunks.json` | the same chunks as plain JSON, without embeddings (to read or inspect) | FYI |
| `results_b_summary.csv` | average Precision@k / Recall@k per hit rule, chunker and k | everyone (report) |
| `results_b_detail.csv` | the same scores for every question | FYI |
| `test_retrieve.py` | a 4-line example of calling `retrieve()` | C, D |

## Setup
Python packages: `openai python-dotenv duckdb`.
Put your OWN key in a `.env` file in the `blockA` folder: `OPENAI_API_KEY=...`. `retrieve()` calls OpenAI to embed your question.
Run your scripts from the `blockA` folder, because the paths in `block_b.py` (`data/...`) are relative to it.

`data/chunks.duckdb` must exist. If it is missing, run `uv run block_b.py` once to build it. The embeddings are only created when the file is missing, so running it again does not pay for them twice. The same run also redoes the scoring and rewrites the `results_b_*.csv` files.

## Use retrieve()
```python
from block_b import retrieve

chunks = retrieve("What models are used in the experiment?", "1902.09666", k=5)
for chunk_id, page, text in chunks:
    print(page, text[:200])
```
- Arguments: `retrieve(question, paper_id, k=5, chunker="fixed")`
- Returns: a list of `(chunk_id, page, text)` tuples, ordered from most to least similar (cosine similarity).
- `page` is the page the chunk starts on, so you can cite it.
- `chunker="fixed"` is the default because it scored best. Use `chunker="section"` for the other chunker.
- It only searches chunks from the `paper_id` you pass. QASPER questions do not name their paper, so searching all 15 papers would mix them up.
  For a cross-paper comparison question, call `retrieve()` once per paper and combine the results.

Importing `block_b` prints the chunk counts, which is normal. The scoring is inside `if __name__ == "__main__":`, so it only runs with `uv run block_b.py`, not when you import the file.

Building a RAG prompt from the results:
```python
context = ""
for chunk_id, page, text in retrieve(question, paper_id, k=5):
    context += f"[page {page}]\n{text}\n\n"
# send context + question to the model; compare with the no-retrieval baseline (no context)
```

## How the chunks were made
- **fixed:** 200-word windows that move forward 150 words at a time (50-word overlap). 504 chunks, 198 words on average.
- **section:** reads the text line by line and starts a new chunk at a section heading, or when the chunk would go over 250 words. A heading is a line of 15 words or fewer that starts with a section number (`3`, `2.1`) followed by a word, or is Abstract, Introduction, Conclusion(s), Related Work or References. 486 chunks, 155 words on average.

## How retrieval was scored
124 QASPER questions with usable evidence (answerable, with at least one non-`FLOAT SELECTED` evidence paragraph; evidence from all annotators combined).
For each question, the top 5 chunks are retrieved from that question's paper, and scores are computed for k = 1, 3 and 5.

Hit rule: a chunk is a hit for an evidence paragraph if at least 50% of the evidence's units (after `clean`) appear in the chunk. Both versions are scored, so the team can pick one:
- **words:** single words (the rule proposed in README_blockA)
- **bigrams:** pairs of consecutive words (stricter; common words like "the" and "of" matching alone don't count)

- **Precision@k** = hit chunks in the top k / k
- **Recall@k** = evidence paragraphs found in the top k / the question's evidence paragraphs

## Results (`results_b_summary.csv`)
| Hit rule | Chunker | P@1 | P@3 | P@5 | R@1 | R@3 | R@5 |
|---|---|---|---|---|---|---|---|
| words | fixed | 0.363 | 0.333 | 0.306 | 0.247 | 0.479 | 0.617 |
| words | section | 0.355 | 0.290 | 0.281 | 0.227 | 0.443 | 0.621 |
| bigrams | fixed | 0.218 | 0.188 | 0.171 | 0.134 | 0.300 | 0.421 |
| bigrams | section | 0.226 | 0.156 | 0.156 | 0.118 | 0.238 | 0.408 |

For comparison, random chunks score about 0.15-0.18 precision under the words rule and about 0.08 under the bigrams rule.

## Known limitations
- `data/text` was extracted with `sort=True`, which puts the two PDF columns side by side on the same line. This scrambles some sentences, which hurts both the embeddings and the hit matching.
- For the same reason, the section chunker only finds headings at the start of a line (mostly the left column). Some page headers and footnotes that start with a number are also treated as headings.
- An evidence paragraph split across two chunks may not reach 50% in either one, so it counts as missed.
