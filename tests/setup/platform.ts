// The test runner is an app (ring 4): like the realm server, it installs the Node platform
// before any test runs (npm test loads this with --import). See spec section 25.1.
import { configurePlatform } from "../../packages/core/src/platform.ts";
import { nodePlatform } from "../../packages/platform/src/node.ts";

configurePlatform(nodePlatform());
