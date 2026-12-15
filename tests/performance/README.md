# Performance tests

`budget.test.ts` profiles a short walk. Coverage must stay complete and the CPU time must stay inside the loose Node bound. This is not a physical device lab.

```bash
node --experimental-strip-types --test tests/performance/budget.test.ts
```
