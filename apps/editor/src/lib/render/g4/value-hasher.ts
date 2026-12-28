/**
 * G4 · 128-bit fingerprint of typed plain data, fed as 32-bit words.
 *
 * Every traced root is fingerprinted so that a replayed block can be compared with the
 * committed one. Numbers enter as their IEEE-754 bits and strings as UTF-16 code units, so
 * no canonical text is built. Each value is preceded by a type tag, and by its length where
 * it has one, so no two different values feed the same words: `1` and `"1"`, `["ab"]` and
 * `["a", "b"]`, or `null` and `undefined` all differ. Object keys are fed in code-unit order.
 *
 * Four Murmur3-style lanes with the Murmur3_x86_128 finalization. Inputs are honest, and
 * digests are compared only position by position between two deliveries of the same range,
 * so a false match needs one specific pair to collide (about 2^-128). It is not collision
 * resistant against an adversary and must not be used for authentication.
 */
import { compareCodeUnits } from './contract';

const TAG_NULL = 1;
const TAG_UNDEFINED = 2;
const TAG_FALSE = 3;
const TAG_TRUE = 4;
const TAG_NUMBER = 5;
const TAG_STRING = 6;
const TAG_ARRAY = 7;
const TAG_OBJECT = 8;
const TAG_UINTS = 9;

const FLOAT = new Float64Array(1);
const WORDS = new Uint32Array(FLOAT.buffer);

const rotl = (x: number, r: number): number => (x << r) | (x >>> (32 - r));

function fmix32(h: number): number {
	h ^= h >>> 16;
	h = Math.imul(h, 0x85ebca6b);
	h ^= h >>> 13;
	h = Math.imul(h, 0xc2b2ae35);
	return (h ^ (h >>> 16)) | 0;
}

const hex = (h: number): string => (h >>> 0).toString(16).padStart(8, '0');

export class ValueHasher {
	private h1 = 0x811c9dc5 | 0;
	private h2 = 0x9e3779b1 | 0;
	private h3 = 0x85ebca77 | 0;
	private h4 = 0xc2b2ae3d | 0;
	private words = 0;

	/** An independent continuation of what was fed so far. */
	fork(): ValueHasher {
		const next = new ValueHasher();
		next.h1 = this.h1;
		next.h2 = this.h2;
		next.h3 = this.h3;
		next.h4 = this.h4;
		next.words = this.words;
		return next;
	}

	private word(w: number): void {
		this.h1 =
			(Math.imul(rotl(this.h1 ^ Math.imul(rotl(Math.imul(w, 0x239b961b), 15), 0xab0e9789), 19), 5) +
				0x561ccd1b) |
			0;
		this.h2 =
			(Math.imul(rotl(this.h2 ^ Math.imul(rotl(Math.imul(w, 0xab0e9789), 16), 0x38b34ae5), 17), 5) +
				0x0bcaa747) |
			0;
		this.h3 =
			(Math.imul(rotl(this.h3 ^ Math.imul(rotl(Math.imul(w, 0x38b34ae5), 17), 0xa1e38b93), 15), 5) +
				0x96cd1c35) |
			0;
		this.h4 =
			(Math.imul(rotl(this.h4 ^ Math.imul(rotl(Math.imul(w, 0xa1e38b93), 18), 0x239b961b), 13), 5) +
				0x32ac3b17) |
			0;
		this.words += 1;
	}

	number(value: number): void {
		this.word(TAG_NUMBER);
		// Both zeros are one value, and so is every NaN.
		FLOAT[0] = value === 0 ? 0 : Number.isNaN(value) ? Number.NaN : value;
		this.word(WORDS[0]!);
		this.word(WORDS[1]!);
	}

	text(value: string): void {
		this.beginText(value.length);
		this.textPart(value);
	}

	/** Announce a string whose parts follow. */
	beginText(length: number): void {
		this.word(TAG_STRING);
		this.word(length);
	}

	/** One part of an announced string; every part but the last has an even length. */
	textPart(part: string): void {
		const even = part.length & ~1;
		for (let i = 0; i < even; i += 2)
			this.word(part.charCodeAt(i) | (part.charCodeAt(i + 1) << 16));
		if (even < part.length) this.word(part.charCodeAt(even));
	}

	/** Announce a list whose `length` elements follow. */
	beginList(length: number): void {
		this.word(TAG_ARRAY);
		this.word(length);
	}

	/** A list of 32-bit words. */
	uints(values: Uint32Array): void {
		this.word(TAG_UINTS);
		this.word(values.length);
		// `word`, with the lanes at hand: a sealed plan feeds millions of these.
		let [h1, h2, h3, h4] = [this.h1, this.h2, this.h3, this.h4];
		for (let i = 0; i < values.length; i++) {
			const w = values[i]!;
			const a = Math.imul(w, 0x239b961b);
			h1 ^= Math.imul((a << 15) | (a >>> 17), 0xab0e9789);
			h1 = (Math.imul((h1 << 19) | (h1 >>> 13), 5) + 0x561ccd1b) | 0;
			const b = Math.imul(w, 0xab0e9789);
			h2 ^= Math.imul((b << 16) | (b >>> 16), 0x38b34ae5);
			h2 = (Math.imul((h2 << 17) | (h2 >>> 15), 5) + 0x0bcaa747) | 0;
			const c = Math.imul(w, 0x38b34ae5);
			h3 ^= Math.imul((c << 17) | (c >>> 15), 0xa1e38b93);
			h3 = (Math.imul((h3 << 15) | (h3 >>> 17), 5) + 0x96cd1c35) | 0;
			const d = Math.imul(w, 0xa1e38b93);
			h4 ^= Math.imul((d << 18) | (d >>> 14), 0x239b961b);
			h4 = (Math.imul((h4 << 13) | (h4 >>> 19), 5) + 0x32ac3b17) | 0;
		}
		[this.h1, this.h2, this.h3, this.h4] = [h1, h2, h3, h4];
		this.words += values.length;
	}

	value(value: unknown): void {
		if (typeof value === 'number') this.number(value);
		else if (typeof value === 'string') this.text(value);
		else if (value === null) this.word(TAG_NULL);
		else if (value === undefined) this.word(TAG_UNDEFINED);
		else if (typeof value === 'boolean') this.word(value ? TAG_TRUE : TAG_FALSE);
		else if (Array.isArray(value)) {
			this.beginList(value.length);
			for (let i = 0; i < value.length; i++) this.value(value[i]);
		} else if (typeof value === 'object') {
			const keys = Object.keys(value).sort(compareCodeUnits);
			this.word(TAG_OBJECT);
			this.word(keys.length);
			for (const key of keys) {
				this.text(key);
				this.value((value as Record<string, unknown>)[key]);
			}
		} else throw new Error(`Value fingerprint rejects unsupported type: ${typeof value}`);
	}

	/** 32 hexadecimal digits. The hasher may be fed further afterwards. */
	digest(): string {
		const n = this.words | 0;
		let h1 = this.h1 ^ n;
		let h2 = this.h2 ^ n;
		let h3 = this.h3 ^ n;
		let h4 = this.h4 ^ n;
		h1 = (h1 + h2 + h3 + h4) | 0;
		h2 = (h2 + h1) | 0;
		h3 = (h3 + h1) | 0;
		h4 = (h4 + h1) | 0;
		h1 = fmix32(h1);
		h2 = fmix32(h2);
		h3 = fmix32(h3);
		h4 = fmix32(h4);
		h1 = (h1 + h2 + h3 + h4) | 0;
		return hex(h1) + hex((h2 + h1) | 0) + hex((h3 + h1) | 0) + hex((h4 + h1) | 0);
	}
}
