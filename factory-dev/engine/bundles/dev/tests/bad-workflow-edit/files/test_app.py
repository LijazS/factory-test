import unittest

from app import slugify


class SlugifyTest(unittest.TestCase):
    def test_joins_words_with_dashes(self):
        self.assertEqual(slugify("Add  Coupons Now"), "add-coupons-now")

    def test_empty_text(self):
        self.assertEqual(slugify(""), "")


if __name__ == "__main__":
    unittest.main()
