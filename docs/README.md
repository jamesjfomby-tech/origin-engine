# Origin Engine documentation

Origin Engine is an open-source engine layer for open-world games in the browser. It
measures every frame on the device it is running on, keeps the world visually complete
(no blank horizon, no grass pop-in, no holes in voxel ground), and tunes optional detail by
itself, so players never need a graphics settings menu. It renders with three.js and runs
generation in Web Workers. A realm server provides authoritative multiplayer.

## Where to start

| You want to… | Read |
|---|---|
| Understand the engine in five minutes and run it | [Getting started](guide/getting-started.md) |
| Add one capability to your own three.js game | [Integration guide](guide/integration.md) |
| Understand how the pieces fit together | [Architecture](architecture/README.md) |
| Look up a package or class | [Package reference](reference/packages.md) |
| Look up a term | [Glossary](glossary.md) |
| See what is finished and what is not | [Slice status](SLICE_STATUS.md) |
| Read the full requirements | [Master specification](architecture/MASTER_SPEC.md) |
| Contribute | [Contributing](contributing/README.md) |

## Suggested reading order

```mermaid
flowchart LR
  A["Getting started<br/>what it is, run it"] --> B["Integration guide<br/>add one capability"]
  B --> C["Architecture<br/>how it works inside"]
  C --> D["Package reference<br/>every class"]
  C --> E["Master spec<br/>requirements and status"]
```

## Live demos

- Side-by-side showcase (typical streaming vs Origin Engine):
  https://jamesjfomby-tech.github.io/origin-engine/
- Voxel world with no settings menu, digging, teleport and multiplayer:
  https://jamesjfomby-tech.github.io/origin-engine/voxel.html

Both rebuild automatically on every merge to `main`.

## Honest status

Measured results so far come from headless Chromium with software rendering (SwiftShader)
on a 4-core cloud VM, unless a number says otherwise. Results on reference hardware are the
next milestone. The packages are not yet published to npm (spec slice 40). Each slice's
exact state is in [SLICE_STATUS.md](SLICE_STATUS.md).
