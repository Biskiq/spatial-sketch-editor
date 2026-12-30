import { AIM_LISTS_WGSL, AIM_WGSL } from './aim';
import { BINDINGS_WGSL } from './bindings';
import { CAUSTIC_WGSL } from './caustic';
import { FOG_WGSL } from './fog';
import { INTERSECT_WGSL } from './intersect';
import { MATERIALS_WGSL } from './materials';
import { ORDINARY_WGSL } from './ordinary';
import { PATCH_AT_WGSL } from './patch-at';
import { PATCHES_WGSL } from './patches';
import { PROBES_WGSL } from './probes';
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
	FOG_WGSL,
	PATCH_AT_WGSL,
	AIM_WGSL,
];

/** Entry points `addSample`, `probePixel` and `tracePatch`. */
export const VIEW_PROGRAM = [
	...COMMON,
	ORDINARY_WGSL,
	CAUSTIC_WGSL,
	SUMS_WGSL,
	PROBES_WGSL,
	PATCHES_WGSL,
].join('\n');
/** Entry point `aimLists`. */
export const LISTS_PROGRAM = [...COMMON, AIM_LISTS_WGSL].join('\n');
