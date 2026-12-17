/**
 * Compatibility re-export (spec section 25.1). The orchestrator lives in packages/engine
 * (ring 2); this old path keeps working. Code inside the engine imports packages/engine.
 */
export { OriginEngine } from "../../engine/src/engine.ts";
