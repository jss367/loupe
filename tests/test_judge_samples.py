import unittest

from loupe_core.formats.record_builder import combined_score, judge_summary
from loupe_core.server.record_search import score_filter
from loupe_core.tools.evalstats import assessment


class JudgeSamplesTest(unittest.TestCase):
    def test_summary_keeps_the_sample_scores(self):
        summary = judge_summary({"score": 0.9, "samples": [0.1, {"score": 0.5, "reasoning": "x"}, {"valid": False},
                                                           {"score": True}, "high"]})
        self.assertEqual(summary, {"verdict": None, "score": 0.9, "samples": [0.1, 0.5, None, None, None]})
        self.assertEqual(judge_summary({"samples": [0.2]}), {"verdict": None, "score": None, "samples": [0.2]})
        self.assertIsNone(judge_summary({"samples": []}))
        self.assertEqual(judge_summary({"samples": list(range(150))})["samples"], list(range(100)))

    def test_parallel_lists_read_as_samples(self):
        summary = judge_summary({"score": 0.8, "sampled_scores": [0.7, 0.2, 0.9], "sampled_valid": [True, False, True],
                                 "sampled_cut_off": [False, False, True]})
        self.assertEqual(summary["samples"], [0.7, None, 0.9])
        self.assertEqual(judge_summary({"samples": [1], "sampled_scores": [2]})["samples"], [1])

    def test_combined_score(self):
        judge = {"score": 0.95, "samples": [0.1, None, 0.9, 0.5]}
        self.assertEqual(combined_score(judge), 0.5)
        self.assertEqual(combined_score(judge, "median"), 0.5)
        self.assertEqual(combined_score(judge, "1"), 0.1)
        self.assertIsNone(combined_score(judge, "2"))
        self.assertIsNone(combined_score(judge, "7"))
        self.assertEqual(combined_score(judge, "score"), 0.95)
        self.assertEqual(combined_score({"samples": [4, 1, 3, 2]}, "median"), 2.5)
        self.assertEqual(combined_score({"score": 0.4}, "median"), 0.4)
        self.assertIsNone(combined_score({"samples": [None]}))
        self.assertIsNone(combined_score(None))
        # Added in order as the browser adds them, so the mean matches the reader's to the last bit.
        self.assertEqual(combined_score({"samples": [0.1, 0.2, 0.3]}), (0.1 + 0.2 + 0.3) / 3)

    def test_score_filter_combines_samples(self):
        summaries = [{"id": "a", "judges": {"m": {"samples": [0.9, 0.1, 0.2]}}},
                     {"id": "b", "judges": {"m": {"samples": [0.2, 0.9, 0.9]}}}]
        query = {"score_min": ["0.5"], "score_judge": ["m"]}
        self.assertEqual([s["id"] for s in summaries if score_filter(query)(s)], ["b"])
        query["score_combine"] = ["1"]
        self.assertEqual([s["id"] for s in summaries if score_filter(query)(s)], ["a"])

    def test_covariate_breakdown_reads_the_mean(self):
        summary = {"judges": {"m": {"score": 0.9, "samples": [0.2, 0.4]}}}
        self.assertAlmostEqual(assessment(summary, "m")["score"], 0.3)
        self.assertEqual(assessment({"judge": {"score": 0.6}}, "")["score"], 0.6)


if __name__ == "__main__":
    unittest.main()
