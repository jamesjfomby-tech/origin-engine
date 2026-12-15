# Compatibility tests

`config.test.ts` rejects an illegal engine config and selects WebGL when no GPU device is provided.

```bash
node --experimental-strip-types --test tests/compatibility/config.test.ts
```
