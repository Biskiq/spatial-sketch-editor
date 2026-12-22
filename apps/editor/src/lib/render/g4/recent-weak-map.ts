/** Entries one generation holds; a V8 table this size regrows in under a millisecond. */
const GENERATION_ENTRIES = 32_768;

/**
 * A weak memo that forgets entries it has not been asked for lately.
 *
 * V8 regrows a weak table in one uninterruptible step and drops dead keys only at a
 * full collection, so a table fed by every traced root reaches millions of entries
 * and stalls its worker for hundreds of milliseconds. This keeps two small
 * generations and carries an entry forward when it is read. Use it only where a
 * forgotten entry costs repeated work, never where it changes an answer.
 */
export function createRecentWeakMap<K extends object, V>(limit = GENERATION_ENTRIES) {
	let recent = new WeakMap<K, V>();
	let older = new WeakMap<K, V>();
	let count = 0;
	const set = (key: K, value: V): void => {
		if (!recent.has(key) && ++count > limit) {
			older = recent;
			recent = new WeakMap();
			count = 1;
		}
		recent.set(key, value);
	};
	return {
		get(key: K): V | undefined {
			const known = recent.get(key);
			if (known !== undefined) return known;
			const carried = older.get(key);
			if (carried !== undefined) set(key, carried);
			return carried;
		},
		set,
	};
}
