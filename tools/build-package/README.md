# Package builder

Builds `origin-engine`, the one npm package a game installs, into `dist/npm/`.

```bash
npm run build:package   # dist/npm/
npm run pack:package    # dist/origin-engine-<version>.tgz
```

TypeScript compiles every module on its own, so a game's bundler keeps only what it
imports and each module exists once. `exports` in the package lists the public paths;
everything under `lib/` is private and may move.

The version is in `tools/build-package/version.json`. Nothing here publishes to npm.

`origin-engine/worker` is a module worker for `GenerationPool`:

```js
const pool = new GenerationPool({
  spawn: () => new Worker(new URL("origin-engine/worker", import.meta.url), { type: "module" }),
});
```

three.js is passed in by the game, never imported, so `three` is an optional peer. The
engine's drawing code is measured on the version in this repository's `package.json`.

Not in the package: the realm server, the networking client, character models, benchmarks
and the developer tools.
