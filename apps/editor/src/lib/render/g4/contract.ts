/**
 * G4 · shared contract primitives, canonical tuple codec and ownership freeze.
 *
 * Every boundary validates shape, rejects malformed or borrowed mutable inputs
 * without throwing on read, and issues owned immutable plain data. Recipe,
 * identity and packing versions evolve independently and fail closed on
 * unsupported versions.
 */
import type { Rgb } from '../atmosphere/types';
import { packedStorage } from './packed-views';
import { createRecentWeakMap } from './recent-weak-map';

export const G4_CONTRACT_VERSION = 1 as const;
export const G4_RECIPE_VERSION = 1 as const;
export const G4_IDENTITY_VERSION = 1 as const;
export const G4_PACKING_VERSION = 1 as const;
export const G4_UNITS_VERSION = 1 as const;
export const G4_SPECTRAL_VERSION = 1 as const;
export const G4_DIMENSION_MAP_VERSION = 1 as const;
export const G4_BRANCH_MAP_VERSION = 1 as const;

export type G4ContractVersion = typeof G4_CONTRACT_VERSION;
export type G4RecipeVersion = typeof G4_RECIPE_VERSION;
export type G4IdentityVersion = typeof G4_IDENTITY_VERSION;
export type G4PackingVersion = typeof G4_PACKING_VERSION;
export type G4UnitsVersion = typeof G4_UNITS_VERSION;
export type G4SpectralVersion = typeof G4_SPECTRAL_VERSION;

/** One deterministic refusal. `path` is a JSON-like member path from `$`. */
export type ValidationIssue = {
	readonly path: string;
	readonly code: string;
	readonly message: string;
};

export type ValidationResult<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly issues: readonly ValidationIssue[] };

export class G4ContractError extends Error {
	readonly issues: readonly ValidationIssue[];

	constructor(contract: string, issues: readonly ValidationIssue[]) {
		super(`${contract}: ${issues.map((entry) => `${entry.path} ${entry.code}`).join('; ')}`);
		this.name = 'G4ContractError';
		this.issues = issues;
	}
}

export function issue(path: string, code: string, message: string): ValidationIssue {
	return { path, code, message };
}

export function valid<T>(value: T): ValidationResult<T> {
	return { ok: true, value };
}

export function invalid<T = never>(issues: readonly ValidationIssue[]): ValidationResult<T> {
	return { ok: false, issues };
}

export function resultOf<T>(
	issues: readonly ValidationIssue[],
	value: unknown,
): ValidationResult<T> {
	return issues.length ? invalid<T>(issues) : valid(value as T);
}

/** Throw one structured error when a value violates a contract. */
export function assertValid<T>(contract: string, result: ValidationResult<T>): T {
	if (!result.ok) throw new G4ContractError(contract, result.issues);
	return result.value;
}

/** Deterministic code-unit string comparison (never locale-sensitive). */
export function compareCodeUnits(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

function writeCanonicalValue(value: unknown, active: object[]): string {
	if (value === null) return '["null"]';
	if (value === undefined) return '["undef"]';
	if (typeof value === 'string') return `["str",${JSON.stringify(value)}]`;
	if (typeof value === 'number')
		return Number.isFinite(value)
			? `["num",${value === 0 ? 0 : value}]`
			: `["nonfinite","${value}"]`;
	if (typeof value === 'boolean') return `["bool",${value}]`;
	if (typeof value !== 'object')
		throw new Error(`Canonical tuple codec rejects unsupported value type: ${typeof value}`);
	if (active.includes(value)) throw new Error('Canonical tuple codec rejects circular references.');
	active.push(value);
	let out: string;
	if (Array.isArray(value)) {
		out = '["arr",[';
		for (let index = 0; index < value.length; index++) {
			if (index > 0) out += ',';
			out += index in value ? writeCanonicalValue(value[index], active) : 'null';
		}
	} else {
		const proto = Object.getPrototypeOf(value);
		if (proto !== Object.prototype && proto !== null)
			throw new Error('Canonical tuple codec accepts only plain objects and arrays.');
		out = '["obj",[';
		let first = true;
		for (const key of Object.keys(value).sort(compareCodeUnits)) {
			const descriptor = Object.getOwnPropertyDescriptor(value, key);
			if (descriptor && (descriptor.get || descriptor.set))
				throw new Error(`Canonical tuple codec rejects getter/setter property "${key}".`);
			if (!first) out += ',';
			first = false;
			out += `[${JSON.stringify(key)},${writeCanonicalValue((value as Record<string, unknown>)[key], active)}]`;
		}
	}
	active.pop();
	return `${out}]]`;
}

/**
 * Global collision-free typed tuple codec.
 *
 * Preserves primitive types (`null` vs `"null"`, `1` vs `"1"`), array
 * boundaries (`["a|b", "c"]` vs `["a", "b|c"]`), and code-unit key order.
 */
export function encodeCanonicalTuple(tuple: readonly unknown[]): string {
	return writeCanonicalValue(tuple, []);
}

/** One tuple element as `encodeCanonicalTuple` writes it inside the tuple. */
export function encodeCanonicalElement(value: unknown): string {
	return writeCanonicalValue(value, []);
}

const STRING_ELEMENT_CACHE = new Map<string, string>();
const STRING_ELEMENT_CACHE_LIMIT = 16;

/**
 * A string element, memoized: a long constant key (a plan key that embeds a
 * scene recipe) is escaped once rather than once per root. Byte-identical to
 * `encodeCanonicalElement(value)`.
 */
export function encodeCanonicalStringElement(value: string): string {
	const cached = STRING_ELEMENT_CACHE.get(value);
	if (cached !== undefined) return cached;
	const encoded = JSON.stringify(['str', value]);
	if (STRING_ELEMENT_CACHE.size >= STRING_ELEMENT_CACHE_LIMIT)
		STRING_ELEMENT_CACHE.delete(STRING_ELEMENT_CACHE.keys().next().value as string);
	STRING_ELEMENT_CACHE.set(value, encoded);
	return encoded;
}

/** `encodeCanonicalTuple` from already-encoded elements; byte-identical. */
export function joinCanonicalTuple(elements: readonly string[]): string {
	return `["arr",[${elements.join(',')}]]`;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return false;
	return !hasAccessorProperty(value);
}

/**
 * How a validator recognises plain data. `isPlainObject` also looks for accessors, which could
 * answer differently on a second read. Data already owned by `freezeContract` or `sealContract`
 * has none, so for it the prototype alone decides.
 */
export type PlainObjectTest = (value: unknown) => value is Record<string, unknown>;

export const isOwnedPlainObject: PlainObjectTest = (value): value is Record<string, unknown> => {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
	return isPlainObject(value);
}

export function hasAccessorProperty(value: object): boolean {
	// A packed view has none, and asking for its descriptors would build every record.
	if (packedStorage(value)) return false;
	for (const key of Object.getOwnPropertyNames(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor && (descriptor.get || descriptor.set)) return true;
	}
	return false;
}

function isBorrowedOrMutableBuiltin(value: object): boolean {
	if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return true;
	if (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) return true;
	if (
		value instanceof Map ||
		value instanceof Set ||
		value instanceof WeakMap ||
		value instanceof WeakSet ||
		value instanceof Date ||
		value instanceof RegExp
	)
		return true;
	return false;
}

type FreezeKind = 'freezeContract' | 'freezeOwned';

function assertFreezeObject(
	kind: FreezeKind,
	object: object,
	path: string,
	active: WeakSet<object>,
): void {
	if (isBorrowedOrMutableBuiltin(object))
		throw new Error(
			`${kind} rejects borrowed buffers, typed arrays and mutable collections at ${path}. Use createBytePayload for byte ownership.`,
		);
	if (active.has(object)) throw new Error(`${kind} rejects circular reference at ${path}.`);
}

function assertNoAccessor(
	kind: FreezeKind,
	label: string,
	descriptor: PropertyDescriptor | undefined,
	path: string,
): void {
	if (descriptor && (descriptor.get || descriptor.set))
		throw new Error(`${kind} rejects ${label} at ${path}.`);
}

function assertPlainRecord(
	kind: FreezeKind,
	object: object,
	path: string,
): asserts object is Record<string, unknown> {
	if (!isPlainObject(object))
		throw new Error(`${kind} rejects non-plain object instance at ${path}.`);
}

/**
 * Trees `freezeContract` returned: deeply frozen, with no mutable alias. Forgetting one
 * only means it is cloned or validated again.
 */
const FROZEN_CONTRACTS = createRecentWeakMap<object, true>();

const REFUSED = Symbol('refused');

/**
 * `freezeContract` for valid input. It checks each property once and builds no
 * diagnostic path; anything it cannot admit is `REFUSED`, and the diagnostic
 * walk below then names the exact fault.
 */
function cloneFrozen(item: unknown, active: object[]): unknown {
	if (item === null || item === undefined) return item;
	const kind = typeof item;
	if (kind === 'number' || kind === 'string' || kind === 'boolean') return item;
	if (kind !== 'object') return REFUSED;
	const object = item as object;
	if (FROZEN_CONTRACTS.get(object)) return object;
	if (active.includes(object)) return REFUSED;
	if (Array.isArray(object)) {
		if (Object.getPrototypeOf(object) !== Array.prototype) return REFUSED;
		active.push(object);
		const copy = new Array<unknown>(object.length);
		for (let index = 0; index < object.length; index++) {
			const descriptor = Object.getOwnPropertyDescriptor(object, index);
			if (descriptor && (descriptor.get || descriptor.set)) return REFUSED;
			const entry = cloneFrozen(descriptor?.value, active);
			if (entry === REFUSED) return REFUSED;
			copy[index] = entry;
		}
		active.pop();
		return Object.freeze(copy);
	}
	const proto = Object.getPrototypeOf(object);
	if (proto !== Object.prototype && proto !== null) return REFUSED;
	if (hasAccessorProperty(object) || Object.getOwnPropertySymbols(object).length > 0)
		return REFUSED;
	active.push(object);
	// Spread keeps key order and V8 fast properties; see the diagnostic walk.
	const copy = { ...object } as Record<string, unknown>;
	for (const key in copy) {
		const value = copy[key];
		if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
			if (typeof value === 'bigint' || typeof value === 'symbol') return REFUSED;
			continue;
		}
		const entry = cloneFrozen(value, active);
		if (entry === REFUSED) return REFUSED;
		copy[key] = entry;
	}
	active.pop();
	return Object.freeze(copy);
}

/**
 * Deep-clone owned plain data and recursively freeze it.
 *
 * Rejects ArrayBuffer, SharedArrayBuffer, typed-array views, Maps, Sets,
 * non-plain class instances, functions, circular graphs and getter/setter
 * accessors. Cloning ensures caller-retained references can never mutate an
 * owned immutable generation. A tree this function already returned is immutable
 * and is reused as it is.
 */
export function freezeContract<T>(value: T): T {
	let frozen = cloneFrozen(value, []);
	if (frozen === REFUSED) frozen = cloneFrozenWithDiagnostics(value);
	if (typeof frozen === 'object' && frozen !== null) FROZEN_CONTRACTS.set(frozen, true);
	return frozen as T;
}

function sealTree(object: object): void {
	if (Object.isFrozen(object)) return;
	if (Array.isArray(object)) {
		for (let index = 0; index < object.length; index++) {
			const entry: unknown = object[index];
			if (typeof entry === 'object' && entry !== null) sealTree(entry);
		}
		Object.freeze(object);
		return;
	}
	for (const key in object) {
		const value = (object as Record<string, unknown>)[key];
		if (typeof value === 'object' && value !== null) sealTree(value);
	}
	Object.freeze(object);
}

/**
 * `freezeContract` without the copy, for a tree the caller has just built from literals and
 * hands over: every part is either new here or already deeply frozen. Per-root records use it,
 * where copying and re-checking them costs more than tracing the path. Anything that arrives
 * from outside goes through `freezeContract`.
 */
export function sealContract<T extends object>(value: T): T {
	sealTree(value);
	FROZEN_CONTRACTS.set(value, true);
	return value;
}

/** Whether `freezeContract` is known to have returned this exact object, so it can never change. */
export function isFrozenContract(value: unknown): value is object {
	return typeof value === 'object' && value !== null && FROZEN_CONTRACTS.get(value) === true;
}

/** Whether plain data can never change again, at any depth. */
export function isDeeplyFrozen(value: unknown): boolean {
	return (
		typeof value !== 'object' ||
		value === null ||
		(Object.isFrozen(value) && Object.values(value).every(isDeeplyFrozen))
	);
}

/** Admits exactly what the contract allows, and names the path of any fault. */
function cloneFrozenWithDiagnostics(value: unknown): unknown {
	const active = new WeakSet<object>();
	const cloneAndFreeze = (item: unknown, path: string): unknown => {
		if (item === null || item === undefined) return item;
		const kind = typeof item;
		if (kind === 'boolean' || kind === 'number' || kind === 'string') return item;
		if (kind !== 'object')
			throw new Error(`freezeContract rejects non-data value at ${path} (${kind}).`);
		const object = item as object;
		assertFreezeObject('freezeContract', object, path, active);
		active.add(object);
		try {
			if (Array.isArray(object)) {
				const copy = new Array<unknown>(object.length);
				for (let index = 0; index < object.length; index++) {
					const elementPath = `${path}[${index}]`;
					assertNoAccessor(
						'freezeContract',
						'accessor element',
						Object.getOwnPropertyDescriptor(object, index),
						elementPath,
					);
					copy[index] = cloneAndFreeze(object[index], elementPath);
				}
				return Object.freeze(copy);
			}
			assertPlainRecord('freezeContract', object, path);
			for (const key of Object.keys(object)) {
				assertNoAccessor(
					'freezeContract',
					'getter/setter property',
					Object.getOwnPropertyDescriptor(object, key),
					`${path}.${key}`,
				);
			}
			// Spread initialises the same key order with fast properties. Assigning
			// keys dynamically (``{}`` then ``copy[key] = ...``) pushes larger records
			// into V8 dictionary mode, which costs ~6x the retained bytes per object.
			// Symbol-keyed properties are not part of the contract; use the slow path
			// for the rare object that carries one so the clone stays string-key-only.
			const keys = Object.keys(object);
			if (Object.getOwnPropertySymbols(object).length > 0) {
				const copy: Record<string, unknown> = {};
				for (const key of keys) copy[key] = cloneAndFreeze(object[key], `${path}.${key}`);
				return Object.freeze(copy);
			}
			const copy = { ...object } as Record<string, unknown>;
			for (const key of keys) copy[key] = cloneAndFreeze(object[key], `${path}.${key}`);
			return Object.freeze(copy);
		} finally {
			active.delete(object);
		}
	};
	return cloneAndFreeze(value, '$');
}

/**
 * Validate and recursively freeze plain data owned by the current boundary.
 *
 * Same validation and immutability contract as `freezeContract`, without the
 * defensive deep clone. Use this only for a tree created inside the boundary
 * whose caller retains no mutable alias to it; it avoids a second full
 * allocation of large owned graphs and preserves shared immutable subtrees.
 */
export function freezeOwned<T>(value: T): T {
	const active = new WeakSet<object>();
	const validateAndFreeze = (item: unknown, path: string): unknown => {
		if (item === null || item === undefined) return item;
		const kind = typeof item;
		if (kind === 'boolean' || kind === 'number' || kind === 'string') return item;
		if (kind !== 'object')
			throw new Error(`freezeOwned rejects non-data value at ${path} (${kind}).`);
		const object = item as object;
		assertFreezeObject('freezeOwned', object, path, active);
		if (Object.getOwnPropertySymbols(object).length > 0)
			throw new Error(`freezeOwned rejects symbol-keyed properties at ${path}.`);
		active.add(object);
		try {
			// Inspect every own string key, not only enumerable ones: freezing in
			// place leaves hidden properties (and their nested graphs) attached.
			if (Array.isArray(object)) {
				for (const key of Object.getOwnPropertyNames(object)) {
					if (key === 'length') continue;
					const elementPath = /^(0|[1-9]\d*)$/.test(key) ? `${path}[${key}]` : `${path}.${key}`;
					assertNoAccessor(
						'freezeOwned',
						'accessor element',
						Object.getOwnPropertyDescriptor(object, key),
						elementPath,
					);
					validateAndFreeze((object as unknown as Record<string, unknown>)[key], elementPath);
				}
				return Object.freeze(object);
			}
			assertPlainRecord('freezeOwned', object, path);
			for (const key of Object.getOwnPropertyNames(object)) {
				assertNoAccessor(
					'freezeOwned',
					'getter/setter property',
					Object.getOwnPropertyDescriptor(object, key),
					`${path}.${key}`,
				);
				validateAndFreeze(object[key], `${path}.${key}`);
			}
			return Object.freeze(object);
		} finally {
			active.delete(object);
		}
	};
	return validateAndFreeze(value, '$') as T;
}

/** Build a closure-backed immutable `ReadonlyMap` with no mutation methods. */
export function immutableReadonlyMap<K, V>(entries: Iterable<readonly [K, V]>): ReadonlyMap<K, V> {
	const backing = new Map<K, V>(entries);
	const view: ReadonlyMap<K, V> = {
		get size() {
			return backing.size;
		},
		get: (key: K) => backing.get(key),
		has: (key: K) => backing.has(key),
		entries: () => backing.entries(),
		keys: () => backing.keys(),
		values: () => backing.values(),
		forEach: (callback: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown) => {
			backing.forEach((value, key) => {
				callback.call(thisArg, value, key, view);
			});
		},
		[Symbol.iterator]: () => backing.entries(),
	};
	return Object.freeze(view);
}

export type SafeArithmeticResult =
	| { readonly ok: true; readonly value: number }
	| { readonly ok: false; readonly reason: 'unsafe-integer' | 'negative-operand' };

/** Checked multiplication of nonnegative safe integers. */
export function safeMul(a: number, b: number): SafeArithmeticResult {
	if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0)
		return { ok: false, reason: 'negative-operand' };
	if (a === 0 || b === 0) return { ok: true, value: 0 };
	if (a > Math.floor(Number.MAX_SAFE_INTEGER / b)) return { ok: false, reason: 'unsafe-integer' };
	return { ok: true, value: a * b };
}

/** Checked sum of nonnegative safe integers. */
export function safeSum(values: readonly number[]): SafeArithmeticResult {
	let total = 0;
	for (const value of values) {
		if (!Number.isSafeInteger(value) || value < 0) return { ok: false, reason: 'negative-operand' };
		if (total > Number.MAX_SAFE_INTEGER - value) return { ok: false, reason: 'unsafe-integer' };
		total += value;
	}
	return { ok: true, value: total };
}

export function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}

export function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

export function isNonNegativeFinite(value: unknown): value is number {
	return isFiniteNumber(value) && value >= 0;
}

export function isPositiveFinite(value: unknown): value is number {
	return isFiniteNumber(value) && value > 0;
}

export function isNonNegativeInteger(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) >= 0;
}

export function isPositiveInteger(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) > 0;
}

export function isRgb(value: unknown): value is Rgb {
	return (
		Array.isArray(value) && value.length === 3 && value.every((entry) => isFiniteNumber(entry))
	);
}

export function isVec3(value: unknown): value is readonly [number, number, number] {
	return isRgb(value);
}

export function vec3Length(value: readonly [number, number, number]): number {
	return Math.hypot(value[0], value[1], value[2]);
}

export function dot3(
	a: readonly [number, number, number],
	b: readonly [number, number, number],
): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(
	a: readonly [number, number, number],
	b: readonly [number, number, number],
): [number, number, number] {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function isUnitVec3(
	value: unknown,
	tolerance = 1e-6,
): value is readonly [number, number, number] {
	if (!isVec3(value)) return false;
	return Math.abs(vec3Length(value) - 1) <= tolerance;
}

export function countIssues(
	target: ValidationIssue[],
	path: string,
	issues: readonly ValidationIssue[],
): void {
	for (const entry of issues)
		target.push({
			path: path ? `${path}.${entry.path.replace(/^\$\.?/, '')}` : entry.path,
			code: entry.code,
			message: entry.message,
		});
}
