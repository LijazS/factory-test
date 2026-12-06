---
name: test-first
description: How to write tests before code from acceptance criteria. Use at the start of every slice and whenever a test is failing.
---

# Test first

1. Take each acceptance criterion the slice covers. Turn it into one or more tests that state the expected behaviour in plain names.
2. Run them before writing code. They must fail, and the failure must say the behaviour is missing. A test that fails on a typo or import error proves nothing.
3. Write the least code that makes them pass. Then run the whole suite, not just the new tests.
4. A failing test means the code is wrong, not the test. Change a test only when the spec changed, and say so in the summary.
5. Never delete, skip (`skip`, `xit`, `@Disabled`), comment out or loosen an existing test or assertion.
6. Test behaviour through the public interface. Avoid asserting on internals that will change.
7. Use the repo's existing framework and style. Add no test dependency unless a slice asks for it.
