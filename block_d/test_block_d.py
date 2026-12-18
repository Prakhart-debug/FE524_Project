"""Run offline integration tests for the Block D CLI. Place beside evaluate.py."""
import csv
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent
EXAMPLES = ROOT / "examples"
DATA = ROOT / "data"
PREDICTIONS = ROOT / "predictions"


class BlockDTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.scratch = Path(scratch.name)
        self.out = self.scratch / "results"

    def run_cli(self, *args, error=None):
        result = subprocess.run(
            [sys.executable, str(ROOT / "evaluate.py"), *map(str, args)],
            capture_output=True, text=True,
        )
        if error is None:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        else:
            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
            self.assertIn(error, result.stderr)
        return result.stdout

    def score(self, rag=None, baseline=None, manual=None, questions=None, error=None):
        extra = ["--manual", manual] if manual else []
        return self.run_cli(
            "score", "--questions", *(questions or [EXAMPLES / "questions.synthetic.json"]),
            "--rag", rag or EXAMPLES / "rag.synthetic.jsonl",
            "--baseline", baseline or EXAMPLES / "baseline.synthetic.jsonl",
            "--out", self.out, *extra, error=error,
        )

    def csv_rows(self, name):
        with (self.out / name).open(newline="", encoding="utf-8") as file:
            return list(csv.DictReader(file))

    def summary(self):
        return {(r["system"], r["kind"], r["metric"]): r for r in self.csv_rows("summary.csv")}

    def jsonl(self, name, records):
        path = self.scratch / name
        path.write_text("".join(json.dumps(r) + "\n" for r in records), encoding="utf-8")
        return path

    def test_known_scores_and_manual_rubric(self):
        self.score(manual=EXAMPLES / "manual_scores.synthetic.csv")
        rows = self.summary()
        self.assertEqual(float(rows["rag", "qasper", "exact_match"]["mean"]), 1)
        self.assertAlmostEqual(float(rows["baseline", "qasper", "token_f1"]["mean"]), 0.6667, places=4)
        self.assertEqual(float(rows["baseline", "comparison", "comparison_accuracy"]["mean"]), 0.5)
        self.assertEqual(rows["baseline", "comparison", "citation_accuracy"]["n_scored"], "0")

    def test_missing_predictions_count_as_zero_for_automatic_metrics(self):
        empty = self.jsonl("empty.jsonl", [])
        self.assertIn("baseline: 0/2 answered", self.score(baseline=empty))
        rows = self.summary()
        self.assertEqual(float(rows["baseline", "qasper", "token_f1"]["mean"]), 0)
        self.assertEqual(rows["baseline", "qasper", "token_f1"]["n_answered"], "0")
        self.assertEqual(sum(r["status"] == "missing" for r in self.csv_rows("per_question.csv")), 2)

    def test_duplicate_prediction_ids_are_rejected(self):
        row = {"question_id": "demo-qa-01", "answer": "macro F1"}
        self.score(rag=self.jsonl("duplicate.jsonl", [row, row]), error="duplicate question_id")

    def test_unknown_prediction_ids_are_rejected(self):
        row = {"question_id": "does-not-exist", "answer": "macro F1"}
        self.score(rag=self.jsonl("unknown.jsonl", [row]), error="unknown question IDs")

    def test_invalid_manual_scores_are_rejected(self):
        path = self.scratch / "invalid.csv"
        path.write_text("question_id,system,correctness\ndemo-qa-01,rag,0.8\n", encoding="utf-8")
        self.score(manual=path, error="must be blank, 0, 0.5 or 1")

    def test_inline_citation_does_not_change_exact_match(self):
        row = {"question_id": "demo-qa-01", "answer": "Macro F1 [1902.09666 p.3]"}
        self.score(rag=self.jsonl("citations.jsonl", [row]))
        self.assertEqual(float(self.summary()["rag", "qasper", "exact_match"]["mean"]), 1)

    def test_project_prompt_export_has_all_ids_and_excludes_answer_keys(self):
        path = self.scratch / "prompts.json"
        inputs = [DATA / "qasper_subset.json", DATA / "comparison_questions.json"]
        self.run_cli("export-prompts", "--questions", *inputs, "--out", path)
        prompts = json.loads(path.read_text(encoding="utf-8"))
        ids = [row["question_id"] for row in prompts]
        expected = {row["question_id"] for source in inputs for row in json.loads(source.read_text(encoding="utf-8"))}
        self.assertEqual(len(ids), 38)
        self.assertEqual(set(ids), expected)
        self.assertTrue(all(set(r) == {"question_id", "kind", "question", "paper_ids"} for r in prompts))

    def test_saved_qasper_run_is_reproducible(self):
        output = self.score(
            rag=PREDICTIONS / "rag.qasper.jsonl",
            baseline=PREDICTIONS / "baseline.qasper.jsonl",
            questions=[DATA / "qasper_subset.json"],
        )
        self.assertIn("rag: 30/30 answered", output)
        self.assertIn("baseline: 30/30 answered", output)
        self.assertEqual(len(self.csv_rows("per_question.csv")), 60)
        rows = self.summary()
        self.assertAlmostEqual(float(rows["rag", "qasper", "token_f1"]["mean"]), 0.4406, places=4)
        self.assertAlmostEqual(float(rows["baseline", "qasper", "token_f1"]["mean"]), 0.3395, places=4)


if __name__ == "__main__":
    unittest.main(verbosity=2)
