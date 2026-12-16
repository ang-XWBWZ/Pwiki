import unittest
from decimal import Decimal as D

from cost_model import cost


class CostTests(unittest.TestCase):
    def test_comparison_uses_same_uncached_workload(self):
        report = cost(1000, D(".4"), D(".5"), D(".1"), D("2"), D("8"), D("180"),
                      D(".5"), D(".05"), D(".10"), allocated_hardware=D(0))
        self.assertEqual(report["expected_uncached_light_pages"], D(200))
        self.assertEqual(report["expected_deep_pages"], D(20))
        self.assertEqual(report["cloud_equivalent_compute_cny"], D(12))
        self.assertEqual(report["local_energy_cost_cny"], D(".014"))
        self.assertEqual(report["actual_cloud_charge_cny"], 0)

    def test_missing_measurements_are_not_zero(self):
        result = cost(1000, D(".4"), D(".2"), D(".1"), D("2"), None, None, None, D(".05"), None)
        self.assertIsNone(result["active_compute_hours"])
        self.assertIsNone(result["local_energy_cost_cny"])
        self.assertIsNone(result["cloud_equivalent_compute_cny"])

    def test_bad_rates_rejected(self):
        with self.assertRaises(ValueError):
            cost(100, D("1.08"), D(0), D(0), D(0), None, None, None, None, None)
