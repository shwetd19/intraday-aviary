// The live bot already scans the whole market every 3 minutes. We keep the result in memory so the
// paper experiments can reuse it without making any extra Zerodha calls.
export type ScanRow = { s: string; p: number; chg: number; vol: number; tcr: number; nearCircuit: boolean; avg?: number; dimb?: number; spr?: number };
export type Scan = { at: number; rows: ScanRow[]; core: string[]; losers: string[]; tokens: Map<string, number> };

const g = globalThis as unknown as { __scan?: Scan };
export const setScan = (s: Scan) => { g.__scan = s; };
export const getScan = (): Scan | undefined => g.__scan;
