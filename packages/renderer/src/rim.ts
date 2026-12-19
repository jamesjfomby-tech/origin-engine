/**
 * A thin edge of sky light on people and animals, so that they stand out from what is behind them.
 * Full sun needs almost none of it; moonlight, a cave and deep haze need the most.
 */
import type { SkyState } from "../../lighting/src/index.ts";

/** How strong the edge is: 0.05 under a high sun to 0.5 in the dark. */
export function rimStrength(elevation: number, cave = 0): number {
  const dark = Math.min(1, Math.max(0, (14 - elevation) / 22));
  return 0.05 + 0.45 * Math.max(dark * dark * (3 - 2 * dark), Math.min(1, Math.max(0, cave)));
}

export const RIM_PARS = "uniform vec3 uRim;\n";
export const RIM_LIGHT = /* glsl */ `
{ float rimEdge = 1. - clamp(dot(normalize(normal), normalize(vViewPosition)), 0., 1.);
  outgoingLight += uRim * rimEdge * rimEdge * rimEdge * (.35 + .65 * diffuseColor.rgb / max(max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b)), .05)); }
#include <opaque_fragment>`;

export class RimLight {
  /** Shared by every material that wears it. */
  readonly uniform: { value: any };
  /** The game's own measure: 0 none, 1 as made. */
  amount = 1;
  private worn = new Map<any, { hook: any; key: any }>();
  constructor(T: any) {
    this.uniform = { value: new T.Color(0, 0, 0) };
  }

  /** The sky's own colour, made as bright as the hour needs. */
  frame(sky: SkyState, cave = 0): void {
    const c = this.uniform.value.set(sky.hemi.sky), top = Math.max(c.r, c.g, c.b, 0.05);
    c.multiplyScalar((rimStrength(sky.elevation, cave) * this.amount) / top);
  }

  /** A lit material of the game's own. Call again after copying one: a copy keeps the edge and is left as it is. */
  wear(material: any): boolean {
    if (this.worn.has(material) || !(material.isMeshStandardMaterial || material.isMeshLambertMaterial || material.isMeshPhongMaterial)) return false;
    const hook = material.onBeforeCompile, key = material.customProgramCacheKey, uniform = this.uniform;
    this.worn.set(material, { hook, key });
    material.onBeforeCompile = function (s: any, r: any) {
      hook?.call(this, s, r);
      s.uniforms.uRim = uniform;
      if (!s.fragmentShader.includes("uniform vec3 uRim")) s.fragmentShader = RIM_PARS + s.fragmentShader.replace("#include <opaque_fragment>", RIM_LIGHT);
    };
    material.customProgramCacheKey = function () { return `${key.call(this)}|rim`; };
    material.needsUpdate = true;
    return true;
  }

  /** Every material as the game gave it. */
  dispose(): void {
    for (const [m, was] of this.worn) {
      m.onBeforeCompile = was.hook;
      m.customProgramCacheKey = was.key;
      m.needsUpdate = true;
    }
    this.worn.clear();
  }
}
