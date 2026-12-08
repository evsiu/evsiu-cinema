declare module '*/postcss-compat.mjs' { const compat: () => import('postcss').Plugin; export default compat; export function gateHover(selector: string): string; }
