export interface MeshSource {
  positions: number[];
  indices: number[];
}

export interface CompiledRegion {
  version: string;
  lodIndices: number[];
  bytes: number;
  lodBytes: number;
  bounds: { min: [number, number, number]; max: [number, number, number] };
}

/** Half the triangles, same bounds. The LOD must be smaller and still cover the mesh. */
export function compileMesh(mesh: MeshSource, version: string): CompiledRegion {
  const lodIndices = mesh.indices.filter((_, index) => Math.floor(index / 3) % 2 === 0);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i]!;
    const y = mesh.positions[i + 1]!;
    const z = mesh.positions[i + 2]!;
    min[0] = Math.min(min[0], x);
    min[1] = Math.min(min[1], y);
    min[2] = Math.min(min[2], z);
    max[0] = Math.max(max[0], x);
    max[1] = Math.max(max[1], y);
    max[2] = Math.max(max[2], z);
  }
  return {
    version,
    lodIndices,
    bytes: mesh.indices.length * 4,
    lodBytes: lodIndices.length * 4,
    bounds: { min, max },
  };
}
