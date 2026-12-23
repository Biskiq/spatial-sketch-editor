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
