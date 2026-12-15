# Contributing

The repository rules live in [CONTRIBUTING.md](../../CONTRIBUTING.md).

```bash
npm test
node --experimental-strip-types examples/hello-world/main.ts
node --experimental-strip-types tools/developer-studio/main.ts
```

A change is not done until `npm test` passes. Do not mark a slice complete without a running path and a test. Keep `collectiveLearning` off unless the change is about the signed-policy gate.
