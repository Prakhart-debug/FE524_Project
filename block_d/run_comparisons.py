"""Run the eight new comparison prompts through Block C and its baseline."""
import argparse
import json
import os
from pathlib import Path
import sys

from evaluate import load_json, prediction_record, predictions

ROOT = Path(__file__).resolve().parent
BASELINE_INSTRUCTIONS = (
    "You answer questions about NLP research papers from your own knowledge. "
    "You cannot see the paper text."
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--block-c", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=ROOT / "predictions")
    parser.add_argument("--limit", type=int, choices=range(1, 9), default=8)
    args = parser.parse_args()
    block_c = args.block_c.resolve()
    out = args.out.resolve()
    required = ("c2_assistant.py", "data/blockC_chunks.json", "data/blockC_embeds.npy")
    for name in required:
        if not (block_c / name).is_file():
            parser.error(f"Missing Block C file: {block_c / name}")
    if not list((block_c / "data/extracted").glob("*.json")):
        parser.error("Copy Block A data/extracted into Block C's data directory.")
    prompts = [r for r in load_json(ROOT / "data/prompts.json") if r["kind"] == "comparison"]
    sources = {system: out / f"{system}.qasper.jsonl" for system in ("rag", "baseline")}
    destinations = {system: out / f"{system}.jsonl" for system in sources}
    answered = {}
    for system, source in sources.items():
        cached = predictions(source)
        destination = destinations[system]
        if not destination.exists():
            destination.write_bytes(source.read_bytes())
        answered[system] = predictions(destination)
        valid_ids = cached.keys() | {r["question_id"] for r in prompts}
        if answered[system].keys() - valid_ids or any(
            answered[system].get(k) != row for k, row in cached.items()
        ):
            parser.error(f"{destination} does not match the cached QASPER predictions.")

    os.chdir(block_c)
    sys.path.insert(0, str(block_c))
    from c2_assistant import MODEL, ask, client

    for prompt in prompts[:args.limit]:
        key = prompt["question_id"]
        question = prompt["question"]
        for system, destination in destinations.items():
            if key in answered[system] and answered[system][key]["answer"].strip():
                continue
            if key in answered[system]:
                raise ValueError(f"Remove the empty row for {key} from {destination} before retrying.")
            if system == "rag":
                answer, calls = ask(question, show=False)
                row = {**prediction_record(key, answer), "tools_called": calls}
            else:
                answer = client.responses.create(
                    model=MODEL,
                    instructions=BASELINE_INSTRUCTIONS,
                    input=[{"role": "user", "content": question}],
                ).output_text
                row = prediction_record(key, answer)
            if not answer.strip():
                raise RuntimeError(f"{system} returned an empty answer for {key}. Run again to retry.")
            with destination.open("a", encoding="utf-8") as file:
                file.write(json.dumps(row, ensure_ascii=False) + "\n")
            print(f"Saved {system} answer for {key}", flush=True)


if __name__ == "__main__":
    main()
