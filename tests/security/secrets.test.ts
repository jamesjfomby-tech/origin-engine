import assert from "node:assert/strict";
import test from "node:test";
import { findSecrets, licenseAllowed, telemetryPayload } from "../../packages/sdk/src/index.ts";

test("secrets, licenses, and telemetry stay closed without consent", () => {
  assert.equal(findSecrets("key AKIAIOSFODNN7EXAMPLE later").length, 1);
  assert.equal(findSecrets("ordinary note").length, 0);
  assert.equal(licenseAllowed("Apache-2.0", new Set(["Apache-2.0", "MIT"])), true);
  assert.equal(licenseAllowed("unknown", new Set(["Apache-2.0"])), false);
  assert.equal(telemetryPayload(false, { x: 1, z: 2 }), null);
});
