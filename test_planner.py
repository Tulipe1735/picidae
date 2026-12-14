import json
import unittest
from evaluate import PILOT, optimal, replay
from policy import select


class PlannerTest(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(PILOT.read_text())
        self.checks = self.data["checks"]

    def test_known_costs(self):
        for mode, expected in [("full",552), ("exact",100), ("greedy",103)]:
            self.assertEqual(replay(self.data, mode)["cost"], expected)

    def test_under_specified_regression(self):
        result = replay(self.data,"exact")
        self.assertEqual((result["caught"], result["failing_prs"]), (4,5))
        self.assertEqual(result["rows"][-1]["status"], "missed")

    def test_docs_and_native(self):
        rows = replay(self.data,"exact")["rows"]
        self.assertEqual(rows[0]["plan"], ["lint"])
        self.assertEqual(rows[4]["plan"], ["desktop","lint"])

    def test_uncovered_is_not_success(self):
        case = {"must":[],"requires":["unknown"]}
        for choose in (select, optimal):
            self.assertIsNone(choose(self.checks, case))

    def test_mandatory(self):
        case = {"must":["unit"],"requires":["persisted"]}
        self.assertEqual(optimal(self.checks, case), {"api","unit"})

    def test_no_defects(self):
        self.data["cases"] = self.data["cases"][:1]
        self.assertIsNone(replay(self.data,"exact")["recall"])
