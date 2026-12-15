# Developer studio

Headless control report for a Canopyrest walk. It is a completed tool. It is not a reserved directory.

From the repository root:

```bash
node --experimental-strip-types tools/developer-studio/main.ts
node --experimental-strip-types tools/developer-studio/main.ts --adaptive
```

The report lists real service times, the active terrain strategy, the six-stage decision, and a frame replay. Adaptation stays off unless you pass `--adaptive`. Collective learning stays off. The browser walk with grass, water, and the keep is the preview app, not this folder.
