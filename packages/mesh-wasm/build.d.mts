export interface BuiltMeshWasm {
  iroh: string;
  wasmBindgen: string;
  rust: string;
  wasmBytes: number;
  wasmGzipBytes: number;
  wasmBrotliBytes: number;
  glueBytes: number;
}

export const pkgDirectory: string;
export function buildMeshWasm(options?: { quiet?: boolean }): BuiltMeshWasm;
