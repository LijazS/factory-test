def add(a, b):
    return a + b


def parse(value):
    try:
        return int(value)
    except ValueError:
        raise ValueError(f"not a number: {value}")
