/**
 * G4 Stage 6b WS8 · where a broad bounce should look.
 *
 * Indoors a few surfaces hold most of the light. A bounce that picks its direction from the lobe
 * alone finds a sunlit patch once in hundreds of tries and then counts it hundreds of times. The
 * solved light of every patch is already known, so part of the directions aim at a patch, chosen
 * by the light it would send here.
 *
 * The guide only proposes. It is mixed with the lobe's own density, and each direction is divided
 * by the density of the mixture, so what it leaves out is still found by the lobe, and what it
 * gets wrong costs noise and never light. A direction drawn for a patch counts only when that
 * patch is the first surface it meets, seen straight through clear sheets; that is what makes the
 * density of the mixture exact.
 *
 * A pane also shows the patches in front of it, faintly. Beside a sunlit reveal even that is
 * strong, so a bounce can aim at the image of a patch in a pane as well. A `route` names a patch
 * and the pane it is seen in, if any.
 */
import type { Vec3 } from '../atmosphere/types';
import { sheetReflectance } from '../optical/sheet-optics';
import type { FlatSheet } from '../optics/flat-sheet';
import { queryOpticalScene } from '../optics/query';
import type { OpticalScene } from '../optics/scene';
import type { OpticalHit } from '../optics/types';
import type { Sampler } from './random';

/** Patches that can light a bounce, in arrays of one entry (or three) per patch. */
export type GuideTargets = {
	readonly count: number;
	readonly centres: Float64Array;
	readonly normals: Float64Array;
	readonly areas: Float64Array;
	/** Light each patch sends out, in any unit common to all: exitance times area. */
	readonly powers: Float64Array;
	/** An even random point of a patch. */
	point(target: number, u0: number, u1: number, u2: number): Vec3;
	/** The patch a ray has met, or −1. */
	targetOf(hit: OpticalHit): number;
};

/** The proposal shared by all bounces near one place of one surface. */
export type GuidePlace = {
	/** A route in proportion to its expected light; `u` is used up. */
	pick(u: number): number;
	/** Chance that `pick` returns this route. */
	chance(route: number): number;
	readonly bytes: number;
};

export type BroadGuide = {
	/** `null` where no patch can send light. */
	at(position: Vec3, normal: Vec3): GuidePlace | null;
	/** Direction from a place to an even random point of a route's patch, or of its image. */
	toward(route: number, from: Vec3, u0: number, u1: number, u2: number): Vec3;
	targetOf: GuideTargets['targetOf'];
	/** The pane that has this occurrence path, or −1 when it is no flat one. */
	mirrorOf(path: string): number;
	routeOf(target: number, mirror: number): number;
	mirrorOfRoute(route: number): number;
	/** Solid-angle density of the directions aimed along a route, by the way travelled to its patch. */
	density(place: GuidePlace, route: number, distance: number, cos: number): number;
	readonly bytes: number;
};

/** Edge of the blocks whose patches are chosen together when they are far away. */
const BLOCK_M = 1;
/** Within this many block edges a block is replaced by its patches. */
const NEAR_BLOCKS = 1.5;
/** Edge of the places that share one proposal. */
const PLACE_M = 0.25;
const PLACE_LIFT_M = 0.01;
/** Surfaces this close together along their normal share a place. */
const PLACE_STEP_M = PLACE_M / 16;
/** Of a step: a surface at a whole step stays there. */
const ROUNDING = 1e-6;
/** Strongest blocks whose view is tested, and what a hidden one keeps. */
const PROBED = 12;
const HIDDEN_SHARE = 0.05;
/** Blocks that bring less than this share of the strongest are left to the lobe. */
const FAINT = 1e-3;
/**
 * Places used since the last time this filled up are kept and the others dropped, to be made again
 * when needed; each depends on itself alone. So twice this is the most they take.
 */
const PLACES_MAX_BYTES = 8 * 2 ** 20;

type Block = {
	/** Its patches are `members[first … end)`. */
	readonly first: number;
	end: number;
	readonly centre: [number, number, number];
	readonly normal: [number, number, number];
	power: number;
};

/** The heaviest entries, the heaviest first. */
function strongestOf<T extends { readonly weight: number }>(entries: readonly T[], most: number) {
	const best: T[] = [];
	for (const entry of entries) {
		if (best.length === most && !(entry.weight > best[most - 1]!.weight)) continue;
		let at = best.length === most ? most - 1 : best.length;
		for (; at > 0 && entry.weight > best[at - 1]!.weight; at--) best[at] = best[at - 1]!;
		best[at] = entry;
	}
	return best;
}

/** How far short of a patch its view is tested. */
const TOUCH_M = 0.005;

function clearBetween(scene: OpticalScene, from: Vec3, to: Vec3): boolean {
	const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]] as const;
	const length = Math.hypot(...d);
	if (length < 2 * TOUCH_M) return true;
	const keep = 1 - TOUCH_M / length;
	const seen = queryOpticalScene(scene, {
		kind: 'segment',
		start: from,
		end: [from[0] + keep * d[0], from[1] + keep * d[1], from[2] + keep * d[2]],
		mip: 0,
	});
	return seen.status === 'segment' && seen.termination === 'endpoint';
}

/** `x` as the pane shows it. */
function mirrored(x: Vec3, sheet: FlatSheet): Vec3 {
	const { centre: c, normal: n } = sheet;
	const k = 2 * ((x[0] - c[0]) * n[0] + (x[1] - c[1]) * n[1] + (x[2] - c[2]) * n[2]);
	return [x[0] - k * n[0], x[1] - k * n[1], x[2] - k * n[2]];
}

/** Whether a point of a pane's plane lies more than `margin` past its edge, along half of it. */
function beyond(p: Vec3, centre: Vec3, half: Vec3, margin: number): boolean {
	const square = half[0] * half[0] + half[1] * half[1] + half[2] * half[2];
	const along =
		Math.abs(
			(p[0] - centre[0]) * half[0] + (p[1] - centre[1]) * half[1] + (p[2] - centre[2]) * half[2],
		) - square;
	return along > 0 && along * along > margin * margin * square;
}

/** Where the way from an image to a point crosses the pane, or `null` when it misses by `margin`. */
function crossing(
	image: Vec3,
	to: ArrayLike<number>,
	at: number,
	sheet: FlatSheet,
	margin: number,
) {
	const { centre: c, normal: n, u, v } = sheet;
	const dx = to[at]! - image[0];
	const dy = to[at + 1]! - image[1];
	const dz = to[at + 2]! - image[2];
	const toward = dx * n[0] + dy * n[1] + dz * n[2];
	const t =
		((c[0] - image[0]) * n[0] + (c[1] - image[1]) * n[1] + (c[2] - image[2]) * n[2]) / toward;
	// A patch that runs through the pane may have its middle behind it.
	if (!(t > 0 && (t - 1) * Math.abs(toward) < margin)) return null;
	const point: Vec3 = [image[0] + t * dx, image[1] + t * dy, image[2] + t * dz];
	if (beyond(point, c, u, margin) || beyond(point, c, v, margin)) return null;
	return { point, cos: Math.abs(toward) / Math.sqrt(dx * dx + dy * dy + dz * dz) };
}

/** With a `scene`, places prefer the patches they can see. `mirrors` are its flat panes. */
export function createBroadGuide(
	targets: GuideTargets,
	scene?: OpticalScene,
	mirrors: readonly FlatSheet[] = [],
): BroadGuide {
	const { count, centres, normals, areas, powers } = targets;
	const blockOf = new Int32Array(count).fill(-1);
	const keys = new Map<string, number[]>();
	for (let i = 0; i < count; i++) {
		if (!(powers[i]! > 0 && areas[i]! > 0)) continue;
		const n = [0, 1, 2].map((c) => Math.round(2 * normals[i * 3 + c]!));
		const p = [0, 1, 2].map((c) => Math.floor(centres[i * 3 + c]! / BLOCK_M));
		const key = `${n.join()}|${p.join()}`;
		const list = keys.get(key);
		if (list) list.push(i);
		else keys.set(key, [i]);
	}
	const blocks: Block[] = [];
	const members = new Int32Array([...keys.values()].reduce((sum, list) => sum + list.length, 0));
	/** Running light within the block, and where a patch stands in `members`. */
	const within = new Float64Array(members.length);
	const placeOf = new Int32Array(count).fill(-1);
	let filled = 0;
	for (const list of keys.values()) {
		const block: Block = {
			first: filled,
			end: filled,
			centre: [0, 0, 0],
			normal: [0, 0, 0],
			power: 0,
		};
		for (const i of list) {
			blockOf[i] = blocks.length;
			placeOf[i] = filled;
			members[filled] = i;
			block.power += powers[i]!;
			within[filled++] = block.power;
			for (let c = 0; c < 3; c++) {
				block.centre[c]! += powers[i]! * centres[i * 3 + c]!;
				block.normal[c]! += powers[i]! * normals[i * 3 + c]!;
			}
		}
		block.end = filled;
		for (let c = 0; c < 3; c++) {
			block.centre[c]! /= block.power;
			block.normal[c]! /= block.power;
		}
		blocks.push(block);
	}
	const blockCentres = Float64Array.from(blocks.flatMap((block) => block.centre));
	const blockNormals = Float64Array.from(blocks.flatMap((block) => block.normal));

	/** Light a small source of this power sends to a surface, unblocked. */
	const received = (
		power: number,
		centre: ArrayLike<number>,
		normal: ArrayLike<number>,
		at: number,
		x: Vec3,
		n: Vec3,
		softness: number,
	): number => {
		const dx = centre[at]! - x[0];
		const dy = centre[at + 1]! - x[1];
		const dz = centre[at + 2]! - x[2];
		const here = dx * n[0] + dy * n[1] + dz * n[2];
		if (!(here > 0)) return 0;
		const there = -(dx * normal[at]! + dy * normal[at + 1]! + dz * normal[at + 2]!);
		if (!(there > 0)) return 0;
		const square = dx * dx + dy * dy + dz * dz;
		return (power * here * there) / (square * Math.max(square, softness));
	};

	let places = new Map<string, GuidePlace | null>();
	let olderPlaces = places;
	const fixedBytes =
		blockOf.byteLength +
		members.byteLength +
		within.byteLength +
		placeOf.byteLength +
		centres.byteLength +
		normals.byteLength +
		areas.byteLength +
		powers.byteLength +
		blockCentres.byteLength +
		blockNormals.byteLength;
	let placeBytes = 0;
	let olderBytes = 0;

	/** Blocks and single patches in one ascending numbering, once for each way to see them. */
	const stride = blocks.length + members.length;

	const Ids = stride * (mirrors.length + 1) <= 0xffff ? Uint16Array : Int32Array;

	/**
	 * A place holds its entries alone. Made in `createPlace`, it would keep alive all that was
	 * worked out there, some twenty times as much.
	 */
	const placeOfEntries = (id: Uint16Array | Int32Array, sum: Float32Array): GuidePlace => {
		const total = sum[sum.length - 1]!;
		const chanceOf = (entry: number): number => {
			let low = 0;
			let high = id.length - 1;
			while (low <= high) {
				const mid = (low + high) >> 1;
				if (id[mid] === entry) return (sum[mid]! - (mid ? sum[mid - 1]! : 0)) / total;
				if (id[mid]! < entry) low = mid + 1;
				else high = mid - 1;
			}
			return 0;
		};
		return {
			bytes: id.byteLength + sum.byteLength,
			pick(u) {
				const v = u * total;
				let low = 0;
				let high = sum.length - 1;
				while (low < high) {
					const mid = (low + high) >> 1;
					if (v < sum[mid]!) high = mid;
					else low = mid + 1;
				}
				const view = Math.floor(id[low]! / stride);
				const entry = id[low]! - view * stride;
				if (entry >= blocks.length) return view * count + members[entry - blocks.length]!;
				const block = blocks[entry]!;
				const before = low ? sum[low - 1]! : 0;
				const w = (block.power * (v - before)) / (sum[low]! - before);
				let a = block.first;
				let b = block.end - 1;
				while (a < b) {
					const mid = (a + b) >> 1;
					if (w < within[mid]!) b = mid;
					else a = mid + 1;
				}
				return view * count + members[a]!;
			},
			chance(route) {
				const view = Math.floor(route / count);
				const target = route - view * count;
				const b = blockOf[target]!;
				if (b < 0) return 0;
				const own = chanceOf(view * stride + blocks.length + placeOf[target]!);
				return own > 0 ? own : (chanceOf(view * stride + b) * powers[target]!) / blocks[b]!.power;
			},
		};
	};

	const createPlace = (x: Vec3, n: Vec3): GuidePlace | null => {
		type View = { readonly eye: Vec3; readonly up: Vec3; readonly sheet: FlatSheet | null };
		const views: View[] = [{ eye: x, up: n, sheet: null }];
		for (const sheet of mirrors) {
			const eye = mirrored(x, sheet);
			const tip = mirrored([x[0] + n[0], x[1] + n[1], x[2] + n[2]], sheet);
			views.push({ eye, up: [tip[0] - eye[0], tip[1] - eye[1], tip[2] - eye[2]], sheet });
		}
		const patchLight = (view: View, i: number): number => {
			const light = received(powers[i]!, centres, normals, i * 3, view.eye, view.up, areas[i]!);
			if (!view.sheet || !(light > 0)) return light;
			const met = crossing(view.eye, centres, i * 3, view.sheet, Math.sqrt(areas[i]!) / 2);
			return met ? light * sheetReflectance(met.cos) : 0;
		};
		// A block is one entry, or one entry for each of its patches when it is near.
		const found: { view: number; block: number; weight: number; split: boolean }[] = [];
		let strongest = 0;
		views.forEach((view, at) => {
			const { eye, up, sheet } = view;
			for (let b = 0; b < blocks.length; b++) {
				const block = blocks[b]!;
				const dx = blockCentres[b * 3]! - eye[0];
				const dy = blockCentres[b * 3 + 1]! - eye[1];
				const dz = blockCentres[b * 3 + 2]! - eye[2];
				const square = dx * dx + dy * dy + dz * dz;
				const split = square < (NEAR_BLOCKS * BLOCK_M) ** 2;
				let weight = 0;
				if (split)
					for (let m = block.first; m < block.end; m++) weight += patchLight(view, members[m]!);
				else {
					weight = received(
						block.power,
						blockCentres,
						blockNormals,
						b * 3,
						eye,
						up,
						BLOCK_M * BLOCK_M,
					);
					if (sheet && weight > 0) {
						const met = crossing(eye, blockCentres, b * 3, sheet, BLOCK_M / 2);
						weight *= met ? sheetReflectance(met.cos) : 0;
					}
				}
				if (!(weight > 0)) continue;
				found.push({ view: at, block: b, weight, split });
				strongest = Math.max(strongest, weight);
			}
		});
		if (!found.length) return null;
		if (scene) {
			for (const entry of strongestOf(found, PROBED)) {
				const block = blocks[entry.block]!;
				const middle = 3 * members[(block.first + block.end) >> 1]!;
				const to: Vec3 = [centres[middle]!, centres[middle + 1]!, centres[middle + 2]!];
				const { eye, sheet } = views[entry.view]!;
				const turn = sheet && crossing(eye, to, 0, sheet, BLOCK_M)?.point;
				const clear = turn
					? clearBetween(scene, x, turn) && clearBetween(scene, to, turn)
					: clearBetween(scene, x, to);
				if (!clear) entry.weight *= HIDDEN_SHARE;
			}
		}
		const entries: [id: number, weight: number][] = [];
		for (const { view, block: b, weight, split } of found) {
			if (weight < FAINT * strongest) continue;
			if (!split) {
				entries.push([view * stride + b, weight]);
				continue;
			}
			const block = blocks[b]!;
			const parts: number[] = [];
			for (let m = block.first; m < block.end; m++)
				parts.push(patchLight(views[view]!, members[m]!));
			const whole = parts.reduce((sum, part) => sum + part, 0);
			parts.forEach((part, j) => {
				const share = (weight * part) / whole;
				if (share > FAINT * FAINT * strongest)
					entries.push([view * stride + blocks.length + block.first + j, share]);
			});
		}
		if (!entries.length) return null;
		entries.sort((a, b) => a[0] - b[0]);
		const id = new Ids(entries.length);
		const sum = new Float32Array(entries.length);
		let running = 0;
		entries.forEach(([entry, weight], at) => {
			id[at] = entry;
			sum[at] = running += weight / strongest;
		});
		placeBytes += id.byteLength + sum.byteLength;
		return placeOfEntries(id, sum);
	};

	const mirrorAt = new Map(mirrors.map((sheet, i) => [sheet.path, i]));
	return {
		toward(route, from, u0, u1, u2) {
			const view = Math.floor(route / count);
			let y = targets.point(route - view * count, u0, u1, u2);
			if (view) y = mirrored(y, mirrors[view - 1]!);
			const d = [y[0] - from[0], y[1] - from[1], y[2] - from[2]] as const;
			const length = Math.hypot(d[0], d[1], d[2]);
			return [d[0] / length, d[1] / length, d[2] / length];
		},
		targetOf: targets.targetOf,
		mirrorOf: (path) => mirrorAt.get(path) ?? -1,
		routeOf: (target, mirror) => target + (mirror + 1) * count,
		mirrorOfRoute: (route) => Math.floor(route / count) - 1,
		at(position, normal) {
			const cx = Math.floor(position[0] / PLACE_M);
			const cy = Math.floor(position[1] / PLACE_M);
			const cz = Math.floor(position[2] / PLACE_M);
			const [nx, ny, nz] = normal.map((v) => Math.round(8 * v)) as [number, number, number];
			const middle = [cx, cy, cz].map((v) => (v + 0.5) * PLACE_M) as [number, number, number];
			// How far the surface is above the middle, rounded up so that no place is behind it.
			const length = Math.hypot(nx, ny, nz);
			const above = Math.ceil(
				((position[0] - middle[0]) * nx +
					(position[1] - middle[1]) * ny +
					(position[2] - middle[2]) * nz) /
					length /
					PLACE_STEP_M -
					ROUNDING,
			);
			const key = `${cx},${cy},${cz}|${nx},${ny},${nz}|${above}`;
			let place = places.get(key);
			if (place !== undefined) return place;
			if (placeBytes > PLACES_MAX_BYTES) {
				olderPlaces = places;
				olderBytes = placeBytes;
				places = new Map();
				placeBytes = 0;
			}
			place = olderPlaces.get(key);
			if (place) placeBytes += place.bytes;
			else if (place === undefined) {
				// Made from the key alone: whoever comes first, the place is the same.
				const up: Vec3 = [nx / length, ny / length, nz / length];
				const off = above * PLACE_STEP_M + PLACE_LIFT_M;
				place = createPlace(
					[middle[0] + off * up[0], middle[1] + off * up[1], middle[2] + off * up[2]],
					up,
				);
			}
			places.set(key, place);
			return place;
		},
		density(place, route, distance, cos) {
			if (!(cos > 0)) return 0;
			return (place.chance(route) * distance * distance) / (areas[route % count]! * cos);
		},
		get bytes() {
			return fixedBytes + placeBytes + olderBytes;
		},
	};
}

/**
 * Part of the matte bounces that are aimed; the lobe draws the others, so none is ruled out. Light
 * the aims overlook counts 1/(1 − share) times, at every bounce anew, so a half is as far as it goes.
 */
export const AIMED_SHARE = 0.5;

/** One bounce drawn from the mixture, before it is known what the ray meets. */
export type Aim = {
	readonly place: GuidePlace;
	/** The route it aims along, or −1 when the lobe drew it. */
	readonly route: number;
	/** Part of the bounces here that are aimed. */
	readonly share: number;
	/** Solid-angle density of the lobe in this direction. */
	readonly lobePdf: number;
	/** The way travelled through sheets so far, and the pane that turned it, or −1. */
	travelled: number;
	mirror: number;
	/** Chance that a ray of the lobe did the same at those sheets; an aimed one had no choice. */
	odds: number;
};

/** Decide whether a bounce is aimed, and where. Without a `direction` the lobe draws it. */
export function aimBounce(
	guide: BroadGuide,
	place: GuidePlace,
	position: Vec3,
	share: number,
	rng: Sampler,
): { route: number; direction: Vec3 | null } {
	if (rng.next() >= share) return { route: -1, direction: null };
	const route = place.pick(rng.next());
	return { route, direction: guide.toward(route, position, rng.next(), rng.next(), rng.next()) };
}

/** The same factor for light that no aim can reach: only the bounces of the lobe count, for more. */
export const lobeShare = (aim: Aim): number => (aim.route >= 0 ? 0 : 1 / (1 - aim.share));

/** Whether the ray is turned back by a pane that turns a ray of the lobe with chance `turned`. */
export function turnAim(
	guide: BroadGuide,
	aim: Aim,
	path: string,
	distance: number,
	turned: number,
	rng: Sampler,
): boolean {
	const mirror = guide.mirrorOf(path);
	const turns =
		aim.route < 0
			? rng.next() < turned
			: aim.mirror < 0 && mirror >= 0 && mirror === guide.mirrorOfRoute(aim.route);
	aim.travelled += distance;
	aim.odds *= turns ? turned : 1 - turned;
	return turns;
}

/** Most sheets looked through in a straight line. */
const MAX_SHEETS = 4;

/**
 * What an undisturbed ray would meet behind the sheet it has met, and how far behind. A rough
 * sheet turns the ray a little, so its aim is settled by the direction it arrived with.
 */
export function behindSheet(
	scene: OpticalScene,
	sheet: OpticalHit,
	direction: Vec3,
): { hit: OpticalHit; distance: number } | null {
	let from = sheet;
	let distance = 0;
	for (let i = 0; i < MAX_SHEETS; i++) {
		const met = queryOpticalScene(scene, {
			kind: 'nearest',
			ray: {
				origin: from.position as Vec3,
				direction,
				mip: 0,
				from: { position: from.position, normal: from.normal, positionError: from.positionError },
			},
		});
		if (met.status !== 'hit') return null;
		from = met.hit;
		distance += from.distance;
		if (from.mediumInterface.kind !== 'thin-sheet') return { hit: from, distance };
	}
	return null;
}

/**
 * What to multiply a throughput by that was divided by the chances of the lobe alone, once the
 * ray has met `hit`, or has left every route. Zero ends the path: it was aimed at a patch it does
 * not see.
 */
export function resolveAim(
	guide: BroadGuide,
	aim: Aim,
	direction: Vec3,
	hit: OpticalHit | null,
): number {
	const target = hit ? guide.targetOf(hit) : -1;
	const route = target < 0 ? -1 : guide.routeOf(target, aim.mirror);
	if (aim.route >= 0 && route !== aim.route) return 0;
	let aimed = 0;
	if (hit && route >= 0) {
		const n = hit.normal;
		const cos = Math.abs(direction[0] * n[0]! + direction[1] * n[1]! + direction[2] * n[2]!);
		aimed = guide.density(aim.place, route, aim.travelled + hit.distance, cos);
	}
	const lobe = aim.lobePdf * aim.odds;
	return lobe / ((1 - aim.share) * lobe + aim.share * aimed);
}
