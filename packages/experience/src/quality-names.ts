/**
 * The governor's levels under the names a game already uses (slice 65). The governor counts from 0
 * (richest) up; a game has its own words, for example high, medium, low and essential, and often
 * not the same number of them. Names are given richest first and spread evenly over the levels, so
 * the richest name is always the richest level and the plainest the plainest.
 */
export interface QualityNames {
  readonly names: readonly string[];
  readonly levels: number;
  /** The game's name for a governor level (levels outside the range count as the nearest). */
  nameOf(level: number): string;
  /** The richest governor level a name stands for. Throws for a name the game did not give. */
  levelOf(name: string): number;
}

export function qualityNames(names: readonly string[], levels = 5): QualityNames {
  if (!names.length || new Set(names).size !== names.length) throw new Error("Give each quality name once, richest first.");
  if (!(levels >= 1)) throw new Error("A governor has at least one level.");
  const last = Math.max(1, levels - 1);
  // More names than levels: the names in between stand for the nearest level, and levelOf still answers.
  const at = (level: number) => Math.round((Math.max(0, Math.min(levels - 1, Math.round(level))) * (names.length - 1)) / last);
  return {
    names: [...names],
    levels,
    nameOf: (level) => names[at(level)]!,
    levelOf(name) {
      const i = names.indexOf(name);
      if (i < 0) throw new Error(`"${name}" is not one of this game's quality names: ${names.join(", ")}.`);
      for (let l = 0; l < levels; l++) if (at(l) >= i) return l;
      return levels - 1;
    },
  };
}
