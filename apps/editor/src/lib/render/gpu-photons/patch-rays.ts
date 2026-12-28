/**
 * G4 WS9 · the rays of the ordinary diffuse solve, cast on the GPU.
 *
 * They are the CPU's own rays, one for one. What the kernel cannot settle, such as a way through
 * glass, the CPU casts instead. The GPU rounds to 32 bits, so it casts all rays of an update or
 * none: which patch a ray meets at a border must not depend on who had time for it.
 */
import type { Vec3 } from '../atmosphere/types';
import { directionSet } from '../diffuse/directions';
import { castPoint, type PointRays } from '../diffuse/display-rays';
import {
	castPatchRay,
	countHit,
	rejectRay,
	type CastWork,
	type PatchRay,
} from '../diffuse/exchange';
import {
	askedOf,
	hemisphereOf,
	type PointBlock,
	type PointHelp,
	type PointHelper,
	type PointOccurrences,
	type PointRequest,
} from '../diffuse/point-blocks';
import { openRowBlock, type RowBlock, type RowRequest } from '../diffuse/row-blocks';
import { shadowPoints, type ShadowBlock, type ShadowRequest } from '../diffuse/shadow-blocks';
import {
	aimShadow,
	castShadow,
	emptyShadows,
	rejectShadow,
	setShadowValue,
} from '../diffuse/sources';
import { BURIED, ESCAPE, NON_RECEIVING, OCCLUDED } from '../diffuse/types';
import { packPatchReferences } from '../gpu-view/closure-pack';
import type { GpuDevice } from '../gpu-view/device';
import { MATERIAL_ROWS, packSheet } from '../gpu-view/material-pack';
import { packScene, sceneRefusal, type PackedScene } from '../gpu-view/scene-pack';
import type { OpticalCapacity } from '../optics/capacity';
import type { OpticalScene } from '../optics/scene';
import { resolveG4ExecutionMode } from '../g4/execution-mode';
import { yieldBehind } from '../optics/yield';
import { createRecordRunner, type RecordTask } from './record-runner';
import { createResidentDisplay, type WorldTables } from './resident-display';
import {
	ALL_LIGHT,
	MET,
	PATCH_RAYS_PROGRAM,
	RAY_ASKED,
	RAY_RECORD,
	RAY_UNIFORM_WORDS,
} from './wgsl/patch-rays';

/** Rays of one batch, and the most of one block. */
const BATCH_RAYS = 131_072;
const BLOCK_RAYS = 8192;
/** It casts them however few they are: an edited World has to round as a freshly solved one does. */
const FEWEST_RAYS = 1;
/** Rays between two looks at the clock. */
const STEP_RAYS = 256;
/** The length of a ray that ends nowhere, which is what the kernel calls far. */
const ENDLESS = 1e30;

type Block = PointBlock | RowBlock | ShadowBlock;
/** One block of rays: what the GPU is asked, and what becomes of its answers. */
type Rays = {
	/** Writes every ray that is to be cast. */
	ask(put: (origin: Vec3, direction: Vec3, length: number) => void): Generator<void, void, void>;
	/** Takes the answers in the order of the rays. */
	take(next: () => Met): Generator<void, Block, void>;
};
/** What a ray met: a patch, or one of the names of `types.ts`. */
type Met = {
	/** `null` where only the CPU can tell which patch or name it is. */
	readonly target: number | null;
	readonly distance: number;
	readonly through: Vec3;
	/** Whether nothing more is to be known about whether the way is open. */
	readonly sure: boolean;
};

const NOTHING: Vec3 = [0, 0, 0];

function pointRays(
	scene: OpticalScene,
	occurrences: PointOccurrences,
	{ points, stride, wide }: PointRequest,
	above: ReturnType<typeof hemisphereOf>,
): Rays {
	const ds = directionSet(stride);
	const directions = points.map((point) => askedOf(above, point));
	return {
		*ask(put) {
			for (const [i, { origin }] of points.entries()) {
				for (const j of directions[i]!) put(origin, ds.direction[j]!, ENDLESS);
				yield;
			}
		},
		*take(next) {
			const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
			const count = directions.reduce((sum, { length }) => sum + length, 0);
			const target = wide ? new Int32Array(count) : new Int16Array(count);
			const distance = new Float32Array(count);
			const tinted: number[] = [];
			const transmission: number[] = [];
			let at = 0;
			for (const [i, { origin }] of points.entries()) {
				const indices = directions[i]!;
				const end = at + indices.length;
				const rays: PointRays = {
					origin,
					indices,
					target: target.subarray(at, end),
					distance: distance.subarray(at, end),
					transmission: new Map(),
					direct: new Map(),
				};
				for (let k = 0; k < indices.length; k++) {
					const met = next();
					if (met.target === null) castPoint(scene, { occurrences }, ds, rays, k, work);
					else {
						work.rays++;
						countHit(work, met.target);
						rays.target[k] = met.target;
						rays.distance[k] = met.distance;
						if (met.target === ESCAPE && met.through.some((t) => t !== 1))
							rays.transmission.set(k, met.through);
					}
				}
				for (const [k, left] of rays.transmission) {
					tinted.push(at + k);
					transmission.push(...left);
				}
				at = end;
				yield;
			}
			return {
				target,
				distance,
				tinted: Uint32Array.from(tinted),
				transmission: Float64Array.from(transmission),
				work,
			};
		},
	};
}

function rowRays(scene: OpticalScene, occurrences: PointOccurrences, request: RowRequest): Rays {
	const { all, work, rays, block } = openRowBlock(scene, request);
	const asked: (PatchRay | null)[] = [];
	return {
		*ask(put) {
			for (const ray of rays()) {
				if (ray) put(ray.origin, ray.direction, ENDLESS);
				if (asked.push(ray) % STEP_RAYS === 0) yield;
			}
		},
		*take(next) {
			for (const [k, ray] of asked.entries()) {
				if (k % STEP_RAYS === STEP_RAYS - 1) yield;
				if (!ray) {
					rejectRay(all, k);
					continue;
				}
				const met = next();
				if (met.target === null) {
					castPatchRay(scene, { occurrences }, all, k, ray, work);
					continue;
				}
				work.rays++;
				countHit(work, met.target);
				all.target[k] = met.target;
				all.distance[k] = met.distance;
				all.origin.set(ray.origin, k * 3);
				all.direction.set(ray.direction, k * 3);
				all.transmission.set(met.target === ESCAPE ? met.through : NOTHING, k * 3);
				all.weight[k] = ray.weight;
			}
			return block();
		},
	};
}

function shadowRays(scene: OpticalScene, request: ShadowRequest): Rays {
	const { light, count, patches } = request;
	const rows = emptyShadows(patches.length, count, light);
	const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
	/** Row, sample and light of an open way, for each ray that is cast. */
	const cast: { readonly row: number; readonly k: number; readonly weight: number }[] = [];
	const pointOf = patches.map((patch) => shadowPoints(scene, patch, request));
	const all = Array.from({ length: count }, (_, k) => k);
	return {
		*ask(put) {
			for (const [i, row] of rows.entries()) {
				for (const k of request.samples?.[i] ?? all) {
					const point = pointOf[i]!(k);
					if (!point) {
						rejectShadow(row, k);
						continue;
					}
					const { origin, normal, uv } = point;
					const aim = aimShadow(light, origin, normal, row, k, uv);
					if (!aim) continue;
					const { to, end, weight } = aim;
					const length =
						light.kind === 'distant'
							? ENDLESS
							: Math.hypot(end[0] - origin[0], end[1] - origin[1], end[2] - origin[2]);
					put(origin, to, length);
					cast.push({ row: i, k, weight });
				}
				yield;
			}
		},
		*take(next) {
			for (const [n, { row: i, k, weight }] of cast.entries()) {
				if (n % STEP_RAYS === STEP_RAYS - 1) yield;
				const row = rows[i]!;
				const met = next();
				if (!met.sure) {
					const { origin, normal, uv } = pointOf[i]!(k)!;
					castShadow(scene, light, origin, normal, row, k, work, undefined, uv);
					continue;
				}
				work.rays++;
				const [r, g, b] = met.target === ESCAPE ? met.through : NOTHING;
				setShadowValue(row, k, weight * r, weight * g, weight * b);
			}
			return { rows, work };
		},
	};
}

export type GpuPatchRays = ReturnType<typeof createGpuPatchRays>;

export function createGpuPatchRays(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
}) {
	/** Rays that were answered here, by what asked for them. */
	const cast = { points: 0, exchange: 0, shadows: 0 };
	const runner = createRecordRunner(
		{
			owner: 'gpu-patch-rays',
			code: PATCH_RAYS_PROGRAM,
			entry: 'castRays',
			uniformWords: RAY_UNIFORM_WORDS,
			asked: RAY_ASKED,
			record: RAY_RECORD,
			row: 0,
			key: 0,
			items: BATCH_RAYS,
			rowsPerItem: 0,
			initialUnits: 4096,
		},
		options,
	);

	/** The last tables that were packed: the rays of one update all read the same. */
	let known: { readonly of: readonly unknown[]; readonly tables: WorldTables } | null = null;
	function* pack(
		scene: OpticalScene,
		occurrences: PointOccurrences,
	): Generator<void, WorldTables | string, undefined> {
		const refusal = sceneRefusal(scene);
		if (refusal) return refusal;
		for (const { materials, solid } of scene.occurrences.values())
			if (solid?.status !== 'qualified' && materials.some((m) => m?.surface.kind === 'dielectric'))
				return 'unqualified-solid';
		const packed = packScene(scene);
		if (known?.of[0] === packed && known.of[1] === occurrences) return known.tables;
		yield;
		const references = packPatchReferences(packed, occurrences);
		const backs = packed.entries.map(({ path }) =>
			occurrences.get(path)?.local.closed ? BURIED : NON_RECEIVING,
		);
		const { entries, triangles, normals } = packed.at;
		const tables: WorldTables = {
			geometry: packed.geometry,
			references,
			sheets: sheetsOf(packed),
			at: { entries, triangles, normals },
			backs,
		};
		known = { of: [packed, occurrences], tables };
		return tables;
	}
	const display = createResidentDisplay({
		...options,
		async tables(scene, occurrences) {
			const steps = pack(scene, occurrences);
			for (;;) {
				const step = steps.next();
				if (step.done) return step.value;
				await yieldBehind();
			}
		},
	});

	function* taskOf(
		scene: OpticalScene,
		occurrences: PointOccurrences,
	): Generator<void, RecordTask<Rays, Block> | string, undefined> {
		const tables = yield* pack(scene, occurrences);
		if (typeof tables === 'string') return tables;
		const { geometry, references, sheets, at, backs } = tables;
		const uniforms = new Uint32Array(RAY_UNIFORM_WORDS);
		uniforms.set([at.entries, at.triangles, at.normals]);
		return {
			parts: [geometry, references, sheets],
			shared: ['geometry', 'patch-places', null],
			uniforms,
			accepts: () => true,
			*ask(rays) {
				let words = new Float32Array(BLOCK_RAYS * RAY_ASKED);
				let count = 0;
				yield* rays.ask((origin, direction, length) => {
					const at = count++ * RAY_ASKED;
					words[at] = origin[0];
					words[at + 1] = origin[1];
					words[at + 2] = origin[2];
					words[at + 3] = length;
					words[at + 4] = direction[0];
					words[at + 5] = direction[1];
					words[at + 6] = direction[2];
				});
				if (count > BLOCK_RAYS) throw new RangeError('patch-ray-block');
				words = words.subarray(0, count * RAY_ASKED);
				return new Uint32Array(words.buffer, 0, words.length);
			},
			*assemble(rays, { records }) {
				const floats = new Float32Array(records.buffer, records.byteOffset, records.length);
				let from = 0;
				return yield* rays.take(() => {
					const answer = named(records, floats, from, backs);
					from += RAY_RECORD;
					return answer;
				});
			},
		};
	}

	return {
		warm() {
			runner.warm();
			display.warm();
		},
		status: () => ({ ...runner.status(), cast: { ...cast }, display: display.status() }),
		/** Casts the rays of one update; `others` do it where the GPU cannot. */
		begin(scene: OpticalScene, others: () => PointHelp): PointHelp {
			let opened: PointOccurrences | null = null;
			let session: ReturnType<typeof runner.begin<Rays, Block>> | null = null;
			let instead: PointHelp | null = null;
			let ended = false;
			const helperOf = (occurrences: PointOccurrences): PointHelper | null => {
				const helper = session?.helper();
				if (!helper) return null;
				const above = new Map<number, ReturnType<typeof hemisphereOf>>();
				const sides = (stride: number) => {
					if (!above.has(stride)) above.set(stride, hemisphereOf(directionSet(stride)));
					return above.get(stride)!;
				};
				const take = async <B extends Block>(kind: keyof typeof cast, rays: Rays) => {
					const block = (await helper.take(rays)) as B | null;
					if (block) cast[kind] += block.work.rays;
					return block;
				};
				return {
					alone: true,
					get room() {
						return helper.room;
					},
					cast: (request) =>
						take<PointBlock>(
							'points',
							pointRays(scene, occurrences, request, sides(request.stride)),
						),
					exchange: (request) => take<RowBlock>('exchange', rowRays(scene, occurrences, request)),
					shadows: (request) => take<ShadowBlock>('shadows', shadowRays(scene, request)),
				};
			};
			let helper: PointHelper | null = null;
			const open = (occurrences: PointOccurrences) => {
				if (occurrences === opened || ended) return;
				opened = occurrences;
				instead?.open(occurrences);
				if (instead) return;
				session?.end();
				session = runner.begin<Rays, Block>({
					most: BLOCK_RAYS,
					pack: () => taskOf(scene, occurrences),
				});
				helper = helperOf(occurrences);
			};
			return {
				fewest: FEWEST_RAYS,
				display: resolveG4ExecutionMode() === 'incumbent' ? null : display.of(scene),
				open,
				helpers() {
					if (ended) return [];
					// Shadows need no patches.
					if (!instead && !opened) open(new Map());
					if (!instead && !session?.helper()) {
						instead = others();
						if (opened?.size) instead.open(opened);
					}
					return instead?.helpers() ?? [helper!];
				},
				end() {
					ended = true;
					session?.end();
					instead?.end();
				},
			};
		},
	};
}

/** What only a sheet needs of its material, where the kernel looks for it. */
function sheetsOf({ materials }: PackedScene): Float32Array {
	const out = new Float32Array(Math.max(1, materials.length) * MATERIAL_ROWS * 4);
	for (const [i, material] of materials.entries()) {
		const at = i * MATERIAL_ROWS * 4;
		out[at + 11] = packSheet(material, out, at);
	}
	return out;
}

/** Reads an answer of the kernel as D1 names what its rays meet (`classify`). */
function named(
	words: Uint32Array,
	floats: Float32Array,
	at: number,
	backs: readonly number[],
): Met {
	const met = words[at]!;
	if (met >= MET.nothing) {
		const more = words[at + 1]!;
		const through: Vec3 = [
			((met >>> 10) & ALL_LIGHT) / ALL_LIGHT,
			(((met & 0x3ff) << 11) | (more >>> 21)) / ALL_LIGHT,
			(more & ALL_LIGHT) / ALL_LIGHT,
		];
		return { target: ESCAPE, distance: Infinity, through, sure: true };
	}
	const answer = (target: number | null, sure = true) => ({
		target,
		distance: floats[at + 1]!,
		through: NOTHING,
		sure,
	});
	if (met === MET.unknown) return answer(null, false);
	if (met === MET.surface) return answer(null);
	// A rough sheet leaves the name of its light, which only the CPU knows.
	if (met === MET.dimmed || met === MET.rough) return answer(OCCLUDED, met === MET.dimmed);
	if (met >= MET.back) return answer(backs[met - MET.back]!);
	return answer(met);
}
