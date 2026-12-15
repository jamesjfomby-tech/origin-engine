# Security tests

`secrets.test.ts` checks secret scanning, the license allow-list, and telemetry that stays empty without consent.

```bash
node --experimental-strip-types --test tests/security/secrets.test.ts
```
