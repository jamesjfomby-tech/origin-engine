# Visual tests

`coverage.test.ts` runs the visual validator. A clean route passes. A known hole does not.

```bash
node --experimental-strip-types --test tests/visual/coverage.test.ts
```
