/**
 * Object-shaped views over packed storage. A view builds its records on access,
 * so a byte count must read the storage behind it instead of walking the view.
 */
const STORAGE = new WeakMap<object, readonly object[]>();

/** What a packed view keeps in memory, or undefined for an ordinary object. */
export function packedStorage(value: object): readonly object[] | undefined {
	return STORAGE.get(value);
}

/**
 * A read-only record over `ids`, whose values are built on access. It answers
 * lookup, `in`, `Object.keys`, `Object.entries` and spreading like a plain record.
 */
export function packedRecord<T>(
	ids: readonly string[],
	rowOf: (id: string) => number,
	valueAt: (row: number) => T,
	storage: readonly object[],
): Readonly<Record<string, T>> {
	const refuse = () => false;
	const view = new Proxy({} as Record<string, T>, {
		get(target, key) {
			const row = typeof key === 'string' ? rowOf(key) : -1;
			return row < 0 ? Reflect.get(target, key) : valueAt(row);
		},
		has: (target, key) => (typeof key === 'string' && rowOf(key) >= 0) || Reflect.has(target, key),
		ownKeys: () => [...ids],
		getOwnPropertyDescriptor(_target, key) {
			const row = typeof key === 'string' ? rowOf(key) : -1;
			if (row < 0) return undefined;
			return { value: valueAt(row), enumerable: true, configurable: true, writable: false };
		},
		set: refuse,
		defineProperty: refuse,
		deleteProperty: refuse,
	});
	STORAGE.set(view, [ids, ...storage]);
	return view;
}

/** Row lookup in `ids`: a binary search when they ascend, a map otherwise. */
export function rowLookup(ids: readonly string[]): (id: string) => number {
	let ascending = true;
	for (let i = 1; i < ids.length && ascending; i++) ascending = ids[i - 1]! < ids[i]!;
	if (!ascending) {
		const rows = new Map(ids.map((id, row) => [id, row]));
		return (id) => rows.get(id) ?? -1;
	}
	return (id) => {
		let low = 0;
		let high = ids.length - 1;
		while (low <= high) {
			const mid = (low + high) >> 1;
			const at = ids[mid]!;
			if (at === id) return mid;
			if (at < id) low = mid + 1;
			else high = mid - 1;
		}
		return -1;
	};
}

/** Light that is on the GPU, for whoever has to read it here: `fill` brings it, once. */
export type LateLight = {
	readonly filled: boolean;
	/** The GPU no longer has it, and it was never brought. */
	readonly gone: boolean;
	/** `false` when it could not be brought. */
	fill(): Promise<boolean>;
	/** The light of one cell by source, as a page holds it. Throws `LightNeeded` before it was brought. */
	cell(row: number): ReadonlyMap<string, Float32Array>;
	/** Brings a few cells alone; `false` when they could not be. */
	bringCells(rows: readonly number[]): Promise<boolean>;
	/** Each owner of what holds the light lets go of it once. */
	hold(): void;
	letGo(): void;
};
const LATE = new WeakMap<object, LateLight>();

/** What was asked reads a cell whose light is still on the GPU: bring that cell and ask again. */
export class LightNeeded extends Error {
	constructor(
		readonly late: LateLight,
		readonly row: number,
	) {
		super(`light-on-gpu:cell:${row}`);
	}
}
/** `run`, asked again with each cell that it turned out to read; `null` when one cannot be brought. */
export async function withCells<T>(run: () => Promise<T>, most: number): Promise<T | null> {
	for (let brought = 0; ; brought++) {
		try {
			return await run();
		} catch (error) {
			if (!(error instanceof LightNeeded)) throw error;
			const { late, row } = error;
			if (!(await (brought < most ? late.bringCells([row]) : late.fill()))) return null;
		}
	}
}

/** The light that `value` has yet to be filled with, if it is such a thing. */
export const lateOf = (value: object | null | undefined): LateLight | undefined =>
	value ? LATE.get(value) : undefined;
/** Whether `value` can be read here now. */
export const isHere = (value: object | null | undefined): boolean => lateOf(value)?.filled ?? true;

/**
 * `plain` with values that are there once `late` has been filled. To read one earlier is a fault, not
 * a zero: its light is on the GPU, and whoever needs it here waits for `fill` first.
 */
export function withLate<P extends object, V extends object>(
	plain: P,
	late: LateLight,
	values: { readonly [K in keyof V]: () => V[K] },
): P & V {
	const out = { ...plain } as P & V;
	for (const key of Object.keys(values) as (keyof V)[])
		Object.defineProperty(out, key, {
			enumerable: true,
			get() {
				if (!late.filled) throw new Error(`light-on-gpu:${String(key)}`);
				return values[key]();
			},
		});
	STORAGE.set(out, [plain]);
	LATE.set(out, late);
	return Object.freeze(out);
}
