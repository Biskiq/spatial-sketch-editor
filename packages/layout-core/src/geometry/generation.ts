/**
 * `layout-generation-digest.ts` — the fixed-size identity of a compiled document.
 *
 * A compile generation is compared across revisions (Stage references, Plan
 * retention, history) and never parsed, so its contract is **equal iff the
 * compiled output is equal**, not "contains that output". The obvious spelling —
 * concatenating every record's `cacheKey` — is the anti-pattern this module
 * removes: it made a 420-Wall document's generation 2.25 M characters long,
 * rebuilt it on every compile and stamped that string into every reference.
 *
 * This is a synchronous 128-bit text digest: four independent FNV-1a lanes, each
 * seeded differently, read one UTF-16 code unit at a time. It is deliberately
 * not cryptographic (the same precedent as `geometry-core/form-mesh/1`): the
 * generation is change detection, not an authenticity proof. A digest is
 * fixed-size (`lg1-` + 32 hex = 36 characters) whatever the document holds, and
 * whole-reused Levels keep the digest they already produced rather than
 * rebuilding it.
 *
 * Every compiled record's digest is memoized in a WeakMap keyed by the record.
 * Compiled records are immutable by construction, and an edit replaces only the
 * records whose output changed, so a one-Wall edit rehashes only those records:
 * the Level digest still walks every record, but it adds one cached digest's binary payload per unchanged record instead of every record's `cacheKey`. Its cost is
 * O(records) at a small constant plus the characters of what changed, never
 * O(document characters).
 *
 * Framing: every `add` is length-prefixed, so `['ab', 'c']` and `['a', 'bc']`
 * cannot produce one digest. Numbers are framed too, so `[1, 23]` and `[12, 3]`
 * stay distinct. `finish` also commits the total length, which makes a truncated
 * value differ even in the pathological case where two lanes collide.
 */
import { countWork } from '../kernel/work-observer';
import type { CompiledLayoutGeometry } from './types';

const FNV_PRIME = 0x01000193;
/** Four lane seeds; each lane is an independent 32-bit FNV-1a stream. */
const LANE_SEEDS = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b] as const;
const PREFIX = 'lg1-';

/** The incremental writer one compile generation is built through. */
export type GenerationDigest = {
	/** Add one framed text part (a tag, id, cache key or digest). */
	add(part: string): void;
	/** Add the binary payload of one digest produced by this writer. */
	addDigest(digest: string): void;
	/** Add one framed number; `-0` stays distinct from `0`. */
	addNumber(value: number): void;
	/** Finish the digest; later adds are ignored. */
	finish(): string;
};

/**
 * Create one fixed-size generation writer.
 *
 * `countBuild` is false for a memoized record digest: it reads characters and
 * counts `generation:chars`, but it is not a Level or document generation built
 * by this compile.
 */
export function createGenerationDigest(
	options: { readonly countBuild?: boolean } = {},
): GenerationDigest {
	const lanes: number[] = [...LANE_SEEDS];
	let chars = 0;
	let finished: string | null = null;

	const update = (text: string): void => {
		chars += text.length;
		for (let index = 0; index < text.length; index += 1) {
			const code = text.charCodeAt(index);
			for (let lane = 0; lane < lanes.length; lane += 1) {
				lanes[lane] = Math.imul(lanes[lane]! ^ code, FNV_PRIME) >>> 0;
			}
		}
	};

	return {
		add(part: string): void {
			if (finished !== null) return;
			// Self-delimiting: the length and separator are part of every part.
			update(String(part.length));
			update(':');
			update(part);
		},
		addDigest(digest: string): void {
			if (finished !== null) return;
			let binary = 'h';
			for (let start = PREFIX.length; start < digest.length; start += 4)
				binary += String.fromCharCode(Number.parseInt(digest.slice(start, start + 4), 16));
			update(binary);
		},
		addNumber(value: number): void {
			if (finished !== null) return;
			update('n');
			update(Object.is(value, -0) ? '-0' : String(value));
			update(';');
		},
		finish(): string {
			if (finished !== null) return finished;
			let text = PREFIX;
			for (let lane = 0; lane < lanes.length; lane += 1) {
				text += hex32(lanes[lane]! ^ chars);
			}
			finished = text;
			// Work counts (inert without an observer): the characters the digest
			// read, and one construction for a Level or document generation. A
			// whole-reused Level constructs none; a cached record constructs none.
			countWork('generation:chars', chars);
			if (options.countBuild !== false) countWork('generation:built');
			return finished;
		},
	};
}

function hex32(value: number): string {
	let text = (value >>> 0).toString(16);
	while (text.length < 8) text = `0${text}`;
	return text;
}

type GenerationBounds = {
	readonly min: readonly number[];
	readonly max: readonly number[];
};

function addBounds(digest: GenerationDigest, bounds: GenerationBounds | null): void {
	digest.addNumber(bounds === null ? 0 : 1);
	if (bounds === null) return;
	for (const value of bounds.min) digest.addNumber(value);
	for (const value of bounds.max) digest.addNumber(value);
}

/**
 * One compiled record's fixed-size digest, memoized by its identity.
 *
 * The compiler reuses a record object exactly while its compiled output is
 * unchanged, so a new object is the proof that the record needs rehashing. The
 * WeakMap does not retain records.
 */
const RECORD_GENERATIONS = new WeakMap<object, string>();

function recordGeneration(record: object, fill: (digest: GenerationDigest) => void): string {
	const cached = RECORD_GENERATIONS.get(record);
	if (cached !== undefined) return cached;
	const digest = createGenerationDigest({ countBuild: false });
	fill(digest);
	const value = digest.finish();
	RECORD_GENERATIONS.set(record, value);
	return value;
}

/**
 * The fixed-size digest of one Level's compiled output, from the records' own
 * identities. Each record's digest is cached, so an untouched record contributes
 * one binary digest rather than its full `cacheKey`; only the records whose
 * output changed are hashed again.
 */
export function compiledLevelGeneration(geometry: CompiledLayoutGeometry, levelId: string): string {
	const digest = createGenerationDigest();
	digest.add('level-generation');
	digest.add(levelId);
	addBounds(digest, geometry.bounds);
	for (const floor of geometry.floors) {
		digest.add('floor');
		digest.addDigest(
			recordGeneration(floor, (record) => {
				record.add(floor.floorId);
				record.addNumber(floor.elevation);
				addBounds(record, floor.bounds3);
				record.add(floor.cacheKey);
			}),
		);
	}
	for (const room of geometry.rooms) {
		digest.add('room');
		digest.addDigest(
			recordGeneration(room, (record) => {
				record.add(room.roomId);
				record.add(room.floorId);
				record.add(room.cacheKey);
			}),
		);
	}
	for (const wall of geometry.walls) {
		digest.add('wall');
		digest.addDigest(
			recordGeneration(wall, (record) => {
				record.add(wall.wallId);
				record.add(wall.floorId);
				record.add(wall.cacheKey);
			}),
		);
	}
	for (const junction of geometry.junctions ?? []) {
		digest.add('junction');
		digest.addDigest(
			recordGeneration(junction, (record) => {
				record.add(junction.junctionId);
				record.add(junction.floorId);
				record.add(junction.cacheKey);
			}),
		);
	}
	for (const region of geometry.regions) {
		digest.add('region');
		digest.addDigest(
			recordGeneration(region, (record) => {
				record.add(region.regionId);
				record.add(region.floorId);
				record.add(region.cacheKey);
			}),
		);
	}
	for (const object of geometry.objects) {
		digest.add('object');
		digest.addDigest(
			recordGeneration(object, (record) => {
				record.add(object.objectId);
				record.add(object.cacheKey);
				addBounds(record, object.worldAabb);
			}),
		);
	}
	digest.add('queries');
	digest.addNumber(geometry.queries.points.length);
	digest.addNumber(geometry.queries.spans.length);
	digest.addNumber(geometry.queries.polygons.length);
	digest.addNumber(geometry.queries.aabbs.length);
	return digest.finish();
}

/**
 * The document generation: the fixed-size per-Level generations, the surface
 * stage's revision and the merge's own document-global facts. It reads one
 * fixed-size digest per Level, so the document step is O(Levels) and never
 * re-escapes a Level generation; the merged bounds and the one `document` query
 * record make the digest equal exactly when the merged geometry is equal.
 */
export function documentGeneration(
	geometry: CompiledLayoutGeometry,
	levels: readonly { readonly levelId: string; readonly generation: string }[],
	stageRevision: string | undefined,
): string {
	const digest = createGenerationDigest();
	digest.add('layout-document-generation');
	// Presence is part of the identity: an absent stage and an empty revision are
	// different inputs, even though ML4 never supplies an empty one.
	digest.addNumber(stageRevision === undefined ? 0 : 1);
	if (stageRevision !== undefined) digest.add(stageRevision);
	digest.addNumber(levels.length);
	for (const level of levels) {
		digest.add(level.levelId);
		digest.add(level.generation);
	}
	addBounds(digest, geometry.bounds);
	for (const aabb of geometry.queries.aabbs) {
		if (aabb.kind !== 'document') continue;
		digest.add(aabb.sourceId);
		addBounds(digest, aabb.aabb);
	}
	return digest.finish();
}
