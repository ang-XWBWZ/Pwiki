import unittest
from stage2 import validate


class ValidatorTest(unittest.TestCase):
    def test_allowlisted_unique_bounded(self):
        checks = {"a": "approved", "b": "approved"}
        self.assertEqual(validate('["a","b"]', checks), ["a", "b"])
        self.assertEqual(validate('[]', checks), [])
        for raw in ('["a","a"]','["a","b","a"]','["a","bad"]','[{}]','"a"','[] secret','{"id":"a"}'):
            self.assertEqual(validate(raw, checks), [], raw)
