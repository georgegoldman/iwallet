declare module 'circomlibjs' {
  export interface PoseidonHash {
    (inputs: Array<bigint | number | string | Uint8Array>): unknown;
    F: {
      toObject(val: unknown): bigint;
    };
  }

  export function buildPoseidon(): Promise<PoseidonHash>;
}

declare module 'snarkjs' {
  export interface Groth16Proof {
    pi_a: string[];
    pi_b: string[][];
    pi_c: string[];
    protocol?: string;
    curve?: string;
  }

  export const groth16: {
    fullProve(
      input: Record<string, string | number | bigint | Array<string | number | bigint>>,
      wasmFile: string | Uint8Array,
      zkeyFileName: string | Uint8Array
    ): Promise<{
      proof: Groth16Proof;
      publicSignals: string[];
    }>;
    verify(
      verificationKey: Record<string, unknown>,
      publicSignals: string[],
      proof: Groth16Proof
    ): Promise<boolean>;
  };
}
