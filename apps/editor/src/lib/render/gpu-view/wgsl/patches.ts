import { LIFT_M, ROW } from '../../g4/caustic-closure';
import { PATCH_LINKS } from './caustic';

/** Rows of four of one path of a patch: light + what became of it, scale + cell + links, the links. */
export const PATCH_ROWS = 2 + PATCH_LINKS;
/** What became of a path: its patch is covered there, it is good, the CPU has to trace it. */
/** Zero is what a kernel leaves that never ran. */
export const PATCH_PATH = { covered: 1, good: 2, undecided: 3 } as const;
/** A path in the list: patch, number of the path, power of two that its patch takes of them. */
export const patchPath = (patch: number, k: number, log2: number) =>
	(patch | (k << 20) | (log2 << 26)) >>> 0;
/** A cluster of the aim lists has 20 bits for its node, and a tree has two nodes for a patch. */
export const MOST_PATCHES = 1 << 19;

/** WS8 · the paths of `g4/caustic-closure.ts`: from the patches, with the same draws. */
export const PATCHES_WGSL = /* wgsl */ `
/** \`u.sample\`: what to write down, as \`keeps\` has it. */
@compute @workgroup_size(64) fn tracePatch(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= u.count) { return; }
	let patch_ = pixels[g.x] & 0xfffffu;
	let k = (pixels[g.x] >> 20u) & 63u;
	let block = 1u << (pixels[g.x] >> 26u);
	let at = ${PATCH_ROWS}u * g.x;
	sums[at] = vec4f(0., 0., 0., ${PATCH_PATH.covered}.);
	sums[at + 1u] = vec4f(0., -1., 0., 0.);
	aimsAt(1u);
	let z = spreadBits(patch_ % ${ROW}u) + 2u * spreadBits(patch_ / ${ROW}u);
	p.draws = Draws(u.seed, z * block + k, 0u, 0u);
	let a = next(); let b = next(); let c = next();
	let up = bitcast<vec3f>(patches[u.targets + 2u * patch_ + 1u].xyz);
	let start = Start(pointOf(patch_, a, b, c) + ${LIFT_M} * up, vec3f(0.), NONE, 0u);
	let first = nearestHit(start, -up);
	if (overflowed) { sums[at].w = ${PATCH_PATH.undecided}.; return; }
	if (first.t >= FAR || patchAt(first, surfacePoint(first, start, -up).position) != patch_) { return; }
	restart(-up, next(), k);
	p.from_ = start;
	p.neeOrigin = start.position;
	p.depthOfMedia = 0u;
	p.seenDiffuse = true;
	p.first = first;
	e = Caustic(vec3f(0.), false, vec3f(0.), false, vec3f(0.), vec3f(0.));
	keeps = u.sample;
	keptCell = NONE;
	linkCount = 0u;
	var depth = 0u;
	var goes = eyeStep(0u);
	var light = e.q + e.c;
	if (keeps == 2u) {
		// Its own light is known already, and what it mirrors is no part of what the patch sends out.
		e.q = vec3f(0.);
		e.c = vec3f(0.);
		goes = goes && p.hasBounce && !p.bounceMirror;
		for (depth = 1u; goes; depth++) { goes = eyeStep(depth); }
		light = e.q + e.c;
	}
	let sound = !e.refused && !e.coarse && !overflowed && p.qualified && !p.leaked && depth + 1u < EYE_DEPTH && linkCount <= LINKS;
	sums[at] = vec4f(light, select(${PATCH_PATH.undecided}., ${PATCH_PATH.good}., sound));
	let scale = PI / max(1e-3, closureScale(entryInfo(first.entry).y, vec3f(0., 0., 1.)));
	sums[at + 1u] = vec4f(scale, select(f32(keptCell), -1., keptCell == NONE), f32(linkCount), 0.);
	for (var i = 0u; i < min(linkCount, LINKS); i++) { sums[at + 2u + i] = links[i]; }
}
`;
