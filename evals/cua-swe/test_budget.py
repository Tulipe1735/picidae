import unittest
from unittest.mock import patch

from adapter import Budget


class BudgetTest(unittest.TestCase):
    def setUp(self):
        self.spec = {
            "max_steps": 80,
            "max_gui_actions": 120,
            "max_test_runs": 20,
            "wall_time_sec": 1800,
        }

    def test_limits_include_exact_boundary(self):
        for key, maximum in {
            "steps": 80,
            "gui": 120,
            "tests": 20,
            "tokens": 200000,
        }.items():
            with self.subTest(key=key):
                budget = Budget(self.spec, 200000)
                budget.charge(**{key: maximum})
                with self.assertRaisesRegex(RuntimeError, key):
                    budget.charge(**{key: 1})

    def test_clock(self):
        with patch("adapter.time.monotonic", side_effect=[0, 1801]):
            with self.assertRaisesRegex(RuntimeError, "seconds"):
                Budget(self.spec, 200000).charge()


if __name__ == "__main__":
    unittest.main()
