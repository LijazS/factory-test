"""Shop helpers."""


def slugify(text):
    """Lowercase text with words joined by single dashes."""
    return "-".join(text.lower().split())
