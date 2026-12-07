import os
import sys
import unittest

sys.path.insert(0, os.environ["APP_DIR"])
from cart import total_with_coupon


class CouponTests(unittest.TestCase):
    def test_valid_coupon(self):
        self.assertEqual(total_with_coupon(100, "TEN"), 90)

    def test_unknown_coupon(self):
        with self.assertRaises(ValueError):
            total_with_coupon(100, "NOPE")
