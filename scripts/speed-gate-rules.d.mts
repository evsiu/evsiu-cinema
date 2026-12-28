export declare const WHOLE_WALK: string;
export declare const LIMITS: Record<string, { share: number; amount: number; unit: string; label: string }>;
export declare const median: (xs: number[]) => number;
export declare function compare(base: Record<string, object[]>, head: Record<string, object[]>): { step: string; what: string; before: string; after: string }[];
