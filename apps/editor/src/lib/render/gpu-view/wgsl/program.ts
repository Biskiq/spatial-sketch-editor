import { AIM_LISTS_WGSL, AIM_WGSL } from './aim';
import { BINDINGS_WGSL } from './bindings';
import { CAUSTIC_WGSL } from './caustic';
import { INTERSECT_WGSL } from './intersect';
import { MATERIALS_WGSL } from './materials';
import { ORDINARY_WGSL } from './ordinary';
import { RANDOM_WGSL } from './random';
import { SCATTER_WGSL } from './scatter';
import { SPECTRUM_WGSL } from './spectrum';
import { SUMS_WGSL } from './sums';
import { WORLD_WGSL } from './world';

/** What both programs of the GPU view share. */
const COMMON = [
	BINDINGS_WGSL,
	INTERSECT_WGSL,
	MATERIALS_WGSL,
	RANDOM_WGSL,
	SPECTRUM_WGSL,
	SCATTER_WGSL,
	WORLD_WGSL,
	AIM_WGSL,
];

/** Entry point `addSample`. */
export const VIEW_PROGRAM = [...COMMON, ORDINARY_WGSL, CAUSTIC_WGSL, SUMS_WGSL].join('\n');
/** Entry point `aimLists`. */
export const LISTS_PROGRAM = [...COMMON, AIM_LISTS_WGSL].join('\n');
