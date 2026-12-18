"""Offline tests for evaluate_v2.py. The version 1 tests stay in test_block_d.py."""
import csv
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import evaluate
import evaluate_v2 as v2

ROOT = Path(__file__).resolve().parent


class ScoringTests(unittest.TestCase):
    def test_punctuation_no_longer_glues_words_together(self):
        answer = "BiLSTM + CNN with grapheme-level representations. [1908.05828]"
        gold = "BiLSTM+CNN(grapheme-level) and BiLSTM+CNN(G)+POS "
        self.assertEqual(evaluate.token_f1(answer, gold), 0)
        self.assertAlmostEqual(v2.token_f1(answer, gold), 0.533, places=3)

    def test_grouped_citations_are_read(self):
        self.assertEqual(v2.citations("x [1909.13104 p.4; 1910.12574 pp.4–6] y [1911.01214 pp.4, 6] z [1708.01065]"), [
            {"paper_id": "1909.13104", "page": "4"}, {"paper_id": "1910.12574", "page": "4–6"},
            {"paper_id": "1911.01214", "page": "4"}, {"paper_id": "1911.01214", "page": "6"},
            {"paper_id": "1708.01065"}])
        self.assertEqual(v2.normalize("Yes [1909.13104 p.4; 1910.12574 pp.4–6]"), ["yes"])

    def test_first_word_match(self):
        self.assertEqual(v2.first_word_match("Yes, because it helps.", ["yes"]), 1)
        self.assertEqual(v2.first_word_match("No.", ["yes"]), 0)
        self.assertEqual(v2.first_word_match("unanswerable", ["unanswerable", "no"]), 1)
        self.assertEqual(v2.first_word_match("Three", ["three"]), 0)


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.scratch = Path(scratch.name)

    def run_cli(self, command, code=0):
        result = subprocess.run(
            [sys.executable, str(ROOT / "evaluate_v2.py"), command, "--no-demo",
             "--qasper-out", str(self.scratch / "all.json"),
             "--predictions", str(self.scratch / "predictions"), "--out", str(self.scratch / "out")],
            capture_output=True, text=True)
        self.assertEqual(result.returncode, code, result.stdout + result.stderr)
        return result

    def rows(self, name):
        with (self.scratch / "out" / name).open(encoding="utf-8", newline="") as file:
            return list(csv.DictReader(file))

    def test_build_score_and_manual_sheet(self):
        self.run_cli("build")
        self.run_cli("score")
        details = self.rows("per_question.csv")
        self.assertEqual(len(details), 132)
        overall = self.rows("summary.csv")[0]
        self.assertEqual((overall["assistant"], overall["baseline"]), ("0.488", "0.289"))

        # Every score matches the one Block C published, except one answer that mentions the
        # [CLS] token: Block C removes it as if it were a citation, version 2 keeps it.
        different = []
        with (ROOT / "../block_c/results_C_baseline_vs_assistant.csv").open(encoding="utf-8", newline="") as file:
            block_c = {row["question_id"]: row for row in csv.DictReader(file)}
        for row in details:
            for ours, theirs in (("rag_f1", "assistant_f1"), ("baseline_f1", "baseline_f1")):
                if abs(float(row[ours]) - float(block_c[row["question_id"]][theirs])) > 0.00051:
                    different.append((ours, "[CLS]" in row["rag_answer"]))
        self.assertEqual(different, [("rag_f1", True)])

        sheet = self.rows("scoring_sheet.csv")
        self.assertEqual(len(sheet), 16)
        self.assertTrue(all(not row[metric] for row in sheet for metric in evaluate.MANUAL))
        path = self.scratch / "out/scoring_sheet.csv"
        sheet[0]["correctness"] = "0.5"
        evaluate.write_csv(path, list(sheet[0]), sheet)
        self.run_cli("score")
        self.assertEqual(self.rows("scoring_sheet.csv")[0]["correctness"], "0.5")
        self.assertEqual(self.rows("manual_summary.csv")[0]["assistant_mean"], "0.5")

        sheet[0]["correctness"] = "0.8"
        evaluate.write_csv(path, list(sheet[0]), sheet)
        self.assertIn("must be blank, 0, 0.5 or 1", self.run_cli("score", code=2).stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
