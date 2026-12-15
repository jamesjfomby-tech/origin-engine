# Security policy

Origin Engine 0.1 does not collect telemetry. `collectiveLearning: false` is the default, and the runtime does not open a network connection for learning, policy download, or crash reporting.

## Reporting

Report a vulnerability privately to the maintainer, Dr. James Fomby, through GitHub Security Advisories on [jamesjfomby-tech/origin-engine](https://github.com/jamesjfomby-tech/origin-engine). Do not open a public issue for an unfixed security defect.

## What this release does not do

- No credentials, player accounts, or private OrigOath content belong in this repository.
- Do not commit tokens, `.env` files, or production world data.
- Dependency additions need a license that allows commercial distribution. Apache-2.0, MIT, BSD, and similarly permissive licenses are the expected set. Copyleft dependencies need an explicit review before they land.
- Learned strategy recommendations stay local. Nothing in 0.1 distributes an unverified policy into a running engine.

## Scope

This file is the reporting policy. Slice 28 (dependency scanning, secret scanning, signed releases) is not certified in 0.1. See [docs/SLICE_STATUS.md](docs/SLICE_STATUS.md).
