/** Plain data with typed arrays, maps and sets, as text and bytes that a page can fetch. */
const ARRAYS = {
	Float32Array,
	Float64Array,
	Uint32Array,
	Int32Array,
	Uint8Array,
	Uint16Array,
	Int8Array,
	Int16Array,
	BigUint64Array,
} as const;
type ArrayName = keyof typeof ARRAYS;
type Tagged = Record<string, unknown>;

export function encode(value: unknown): { text: string; bytes: Uint8Array } {
	const parts: Uint8Array[] = [];
	let at = 0;
	const walk = (v: unknown): unknown => {
		if (v === undefined) return { $undefined: 1 };
		if (typeof v === 'number' && !Number.isFinite(v)) return { $number: String(v) };
		if (typeof v === 'function') throw new Error('A function is no data.');
		if (typeof v !== 'object' || v === null) return v;
		if (ArrayBuffer.isView(v)) {
			const array = v as Uint8Array;
			const name = array.constructor.name;
			if (!(name in ARRAYS)) throw new Error(`${name} is not among the arrays.`);
			at = Math.ceil(at / 8) * 8;
			const entry = { $array: name, at, n: array.length };
			parts[parts.length] = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
			at += array.byteLength;
			return entry;
		}
		if (v instanceof Map) return { $map: [...v].map(([k, x]) => [walk(k), walk(x)]) };
		if (v instanceof Set) return { $set: [...v].map(walk) };
		if (Array.isArray(v)) return v.map(walk);
		return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
	};
	const text = JSON.stringify(walk(value));
	const bytes = new Uint8Array(at);
	let to = 0;
	for (const part of parts) {
		to = Math.ceil(to / 8) * 8;
		bytes.set(part, to);
		to += part.byteLength;
	}
	return { text, bytes };
}

export function decode(text: string, bytes: ArrayBuffer): unknown {
	const walk = (v: unknown): unknown => {
		if (typeof v !== 'object' || v === null) return v;
		if (Array.isArray(v)) return v.map(walk);
		const t = v as Tagged;
		if (t.$undefined) return undefined;
		if (t.$number) return Number(t.$number);
		if (t.$array) {
			const Kind = ARRAYS[t.$array as ArrayName];
			const from = t.at as number;
			return new Kind(bytes.slice(from, from + (t.n as number) * Kind.BYTES_PER_ELEMENT));
		}
		if (t.$map) return new Map((t.$map as unknown[][]).map(([k, x]) => [walk(k), walk(x)]));
		if (t.$set) return new Set((t.$set as unknown[]).map(walk));
		return Object.fromEntries(Object.entries(t).map(([k, x]) => [k, walk(x)]));
	};
	return walk(JSON.parse(text));
}
