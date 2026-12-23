// The part of an avatar that draws: DiceBear's core (115 KB of code). shared/avatars.ts loads it together with a style's definition, so it is
// not in the web app's first load.
import './structured-clone-polyfill';
import { Avatar, OptionsDescriptor, Style } from '@dicebear/core';

export type Descriptor = ReturnType<OptionsDescriptor['toJSON']>;

export function buildStyle(def: unknown): { descriptor: Descriptor; draw: (options: Record<string, unknown>) => string } {
  const style = new Style(def as never);
  return { descriptor: new OptionsDescriptor(style).toJSON(), draw: (options) => new Avatar(style, options as never).toString() };
}
