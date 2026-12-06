import unittest

from calc import average


class AverageTest(unittest.TestCase):
    def test_average_of_two_numbers(self):
        self.assertEqual(average([2, 4]), 3)


if __name__ == "__main__":
    unittest.main()
