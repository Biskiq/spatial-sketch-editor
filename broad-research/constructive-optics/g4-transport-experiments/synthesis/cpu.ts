// Exact two-limb addition of signed int32 into interleaved signed int64.
export function scatter(a: Int32Array, b: Int32Array) {
	b.fill(0);
	for (let i = 0; i < a.length; i += 4) {
		const base = a[i] * 6;
		for (let j = 0; j < 3; j++) {
			const at = base + 2 * j;
			const next = (b[at] >>> 0) + a[i + j + 1];
			b[at] = next;
			b[at + 1] += next < 0 ? -1 : +(next >= 4294967296);
		}
	}
}

export function clip(a: Int32Array, b: Int32Array) {
	for (let i = 0; i < a.length; i += 4) {
		for (let y = 0; y < 8; y++) {
			const h = Math.max(0, Math.min(a[i + 3], y * 1024 + 1024) - Math.max(a[i + 1], y * 1024));
			for (let x = 0; x < 8; x++) {
				const w = Math.max(0, Math.min(a[i + 2], x * 1024 + 1024) - Math.max(a[i], x * 1024));
				b[i * 16 + 8 * y + x] = w * h;
			}
		}
	}
}
