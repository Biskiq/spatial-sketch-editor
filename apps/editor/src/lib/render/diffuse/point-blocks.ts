/**
 * The display rays of many points, cut into blocks. A block depends on nothing but the scene, the
 * patches and its request, so whoever casts it gets the same.
 */
import type { Vec3 } from '../atmosphere/types';
import { shareBlocks, type BlockHelper } from '../optics/shared-blocks';
import type { OpticalScene } from '../optics/scene';
import { directionSet, type DirectionSet } from './directions';
import { castPoint, type PointRays } from './display-rays';
import type { CastWork, PatchSet } from './exchange';
import type { ResidentDisplay } from './resident-rays';
import type { RowBlock, RowRequest } from './row-blocks';
import type { ShadowBlock, ShadowRequest } from './shadow-blocks';

/** Rays of a block, about 20 ms of work, and between two looks at the clock. */
const BLOCK_RAYS = 4096;
const STEP_RAYS = 64;
/** Fewer rays than this are cast before a helper could start. */
const WORTH_SHARING = 200_000;

export type DisplayPoint = {
	readonly origin: Vec3;
	readonly hemisphere: Vec3 | null;
	/** Which of its rays to cast, by their place among the directions above it; all if left out. */
	readonly only?: Uint16Array;
};
export type PointOccurrences = PatchSet['occurrences'];

export type PointRequest = {
	readonly points: readonly DisplayPoint[];
	/** Of the direction set. */
	readonly stride: number;
	/** Whether a patch index needs more than 16 bits. */
	readonly wide: boolean;
};

export type PointBlock = {
	/** Of all points after each other. */
	readonly target: PointRays['target'];
	readonly distance: Float32Array;
	/** Rays that something tints, and what is left of them. */
	readonly tinted: Uint32Array;
	readonly transmission: Float64Array;
	readonly work: CastWork;
};

export type PointHelper = {
	readonly alone?: boolean;
	readonly room: number;
	cast(request: PointRequest): Promise<PointBlock | null>;
	exchange(request: RowRequest): Promise<RowBlock | null>;
	shadows(request: ShadowRequest): Promise<ShadowBlock | null>;
};

/** Helpers for the rays of one update, between patches and for its display. */
export type PointHelp = {
	/** Fewer rays than this are not worth asking for, if it is not as slow to start as a worker. */
	readonly fewest?: number;
	/** Keeps the rays of the display where they are cast, if it can. */
	readonly display?: ResidentDisplay | null;
	/** Send them the patches too; until then they only hold the scene. */
	open(occurrences: PointOccurrences): void;
	helpers(): readonly PointHelper[];
	end(): void;
};

/** A helper as whoever shares blocks sees it. */
export function shared<B>(
	helper: PointHelper,
	ask: (block: number) => Promise<B | null>,
): BlockHelper<B> {
	return {
		alone: helper.alone ?? false,
		get room() {
			return helper.room;
		},
		ask,
	};
}

/** The directions above a surface, or all of them, once per orientation. */
export function hemisphereOf(ds: DirectionSet): (hemisphere: Vec3 | null) => Uint16Array {
	const known = new Map<string, Uint16Array>();
	return (hemisphere) => {
		const side = hemisphere?.join(',') ?? 'sphere';
		let indices = known.get(side);
		if (!indices) {
			const own: number[] = [];
			ds.direction.forEach((d, j) => {
				if (!hemisphere || d[0] * hemisphere[0] + d[1] * hemisphere[1] + d[2] * hemisphere[2] > 0)
					own.push(j);
			});
			known.set(side, (indices = Uint16Array.from(own)));
		}
		return indices;
	};
}

export type Above = ReturnType<typeof hemisphereOf>;

/** The directions that are asked of a point. */
export const askedOf = (above: Above, { hemisphere, only }: DisplayPoint): Uint16Array => {
	const all = above(hemisphere);
	return only ? only.map((k) => all[k]!) : all;
};

export function* pointBlockSteps(
	scene: OpticalScene,
	occurrences: PointOccurrences,
	{ points, stride, wide }: PointRequest,
	above = hemisphereOf(directionSet(stride)),
): Generator<void, PointBlock, void> {
	const ds = directionSet(stride);
	const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
	const directions = points.map((point) => askedOf(above, point));
	const sizes = directions.map(({ length }) => length);
	const count = sizes.reduce((sum, n) => sum + n, 0);
	const target = wide ? new Int32Array(count) : new Int16Array(count);
	const distance = new Float32Array(count);
	const tinted: number[] = [];
	const transmission: number[] = [];
	let at = 0;
	for (const [i, { origin }] of points.entries()) {
		const rays: PointRays = {
			origin,
			indices: directions[i]!,
			target: target.subarray(at, at + sizes[i]!),
			distance: distance.subarray(at, at + sizes[i]!),
			transmission: new Map(),
			direct: new Map(),
		};
		for (let k = 0; k < sizes[i]!; k++) {
			castPoint(scene, { occurrences }, ds, rays, k, work);
			if (k % STEP_RAYS === STEP_RAYS - 1) yield;
		}
		for (const [k, left] of rays.transmission) {
			tinted.push(at + k);
			transmission.push(...left);
		}
		at += sizes[i]!;
	}
	return {
		target,
		distance,
		tinted: Uint32Array.from(tinted),
		transmission: Float64Array.from(transmission),
		work,
	};
}

export type CastRays = Pick<PointRays, 'target' | 'distance' | 'transmission'>;

/** Cast all rays of `points` with whoever helps; none when they are too few to share. */
export async function castPointsTogether(input: {
	readonly scene: OpticalScene;
	readonly occurrences: PointOccurrences;
	readonly points: readonly DisplayPoint[];
	readonly stride: number;
	readonly wide: boolean;
	readonly help: PointHelp;
	readonly checkpoint: () => Promise<void>;
	readonly work: CastWork;
	/** Each point's rays as soon as they are cast, so that a stop loses only what is under way. */
	readonly onCast: (point: number, rays: CastRays) => void;
}): Promise<void> {
	const { scene, occurrences, points, stride, wide, help, checkpoint, work } = input;
	const above = hemisphereOf(directionSet(stride));
	const starts: number[] = [];
	let rays = 0;
	let total = 0;
	const sizeOf = ({ hemisphere, only }: DisplayPoint) => (only ?? above(hemisphere)).length;
	for (const [i, point] of points.entries()) {
		if (rays === 0) starts.push(i);
		const n = sizeOf(point);
		total += n;
		rays = rays + n >= BLOCK_RAYS ? 0 : rays + n;
	}
	if (total < (help.fewest ?? WORTH_SHARING)) return;
	help.open(occurrences);
	const requests = starts.map(
		(from, k): PointRequest => ({ points: points.slice(from, starts[k + 1]), stride, wide }),
	);
	let checked = performance.now();
	await shareBlocks<PointBlock>({
		count: requests.length,
		steps: (k) => pointBlockSteps(scene, occurrences, requests[k]!, above),
		helpers: () => help.helpers().map((helper) => shared(helper, (k) => helper.cast(requests[k]!))),
		due: () => performance.now() - checked >= 2,
		async pause() {
			await checkpoint();
			checked = performance.now();
			return true;
		},
		finish(k, block) {
			let at = 0;
			let tint = 0;
			for (const [i, point] of requests[k]!.points.entries()) {
				const end = at + sizeOf(point);
				const transmission = new Map<number, Vec3>();
				for (; tint < block.tinted.length && block.tinted[tint]! < end; tint++)
					transmission.set(block.tinted[tint]! - at, [
						block.transmission[tint * 3]!,
						block.transmission[tint * 3 + 1]!,
						block.transmission[tint * 3 + 2]!,
					]);
				input.onCast(starts[k]! + i, {
					target: block.target.slice(at, end),
					distance: block.distance.slice(at, end),
					transmission,
				});
				at = end;
			}
			for (const [name, n] of Object.entries(block.work) as [keyof CastWork, number][])
				work[name] = (work[name] ?? 0) + n;
		},
	});
}
