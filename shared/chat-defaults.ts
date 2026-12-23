import type { Labels } from "./modules";

/** The parts a chat without a `plaza.skip` label leaves out: none. */
export const chatDefaults = (_labels: Labels): readonly string[] => [];
