// Minimal typings for d3-force-3d (the package ships none): only what shared/galaxy/layout.ts uses.
declare module 'd3-force-3d' {
  type Fn<T, R> = (d: T, i: number) => R;
  interface Force {
    (alpha: number): void;
  }
  interface LinkForce extends Force {
    strength(s: number | Fn<any, number>): LinkForce;
    distance(d: number | Fn<any, number>): LinkForce;
    iterations(n: number): LinkForce;
  }
  interface ManyBodyForce extends Force {
    strength(s: number | Fn<any, number>): ManyBodyForce;
    theta(t: number): ManyBodyForce;
    distanceMax(d: number): ManyBodyForce;
  }
  interface Simulation {
    randomSource(f: () => number): Simulation;
    alphaDecay(d: number): Simulation;
    alpha(a: number): Simulation;
    force(name: string, f: Force | ((alpha: number) => void) | null): Simulation;
    stop(): Simulation;
    tick(n?: number): Simulation;
  }
  export function forceSimulation(nodes: object[], dims?: number): Simulation;
  export function forceLink(links: object[]): LinkForce;
  export function forceManyBody(): ManyBodyForce;
}
