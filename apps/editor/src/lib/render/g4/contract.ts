/**
 * G4 · shared contract primitives for checkpoint 1a.
 *
 * The contracts in this directory are plain, immutable data plus explicit
 * validators. They freeze the interfaces in
 * `docs/plans/t2-light-and-form/g4-architecture.md` §1 and do not implement a
 * producer, solver or renderer. Every consumer validates at creation and on
 * read; no fixed binary record layout is implied.
 *
 * Recipe, identity and packing versions evolve independently. A reader refuses
 * an unsupported version instead of coercing it.
 */
import type { Rgb } from '../atmosphere/types';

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

/** Throw one structured error when an already typed value violates a contract. */
export function assertValid<T>(contract: string, result: ValidationResult<T>): T {
	if (!result.ok) throw new G4ContractError(contract, result.issues);
	return result.value;
}

/**
 * Recursively freeze plain contract data. Arrays and plain objects are immutable
 * generations. Raw ArrayBuffers, SharedArrayBuffers and typed-array views are
 * rejected: Object.freeze does not freeze their contents. Use
 * `createBytePayload` and `copyBytes` for byte payload ownership.
 */
export function freezeContract<T>(value: T): T {
	const seen = new WeakSet<object>();
	const visit = (item: unknown): unknown => {
		if (item === null || typeof item !== 'object') return item;
		if (
			item instanceof ArrayBuffer ||
			ArrayBuffer.isView(item) ||
			(typeof SharedArrayBuffer !== 'undefined' && item instanceof SharedArrayBuffer)
		)
			throw new Error(
				'freezeContract rejects raw ArrayBuffer and typed-array views; freezeContract cannot freeze their contents. Use createBytePayload to own an immutable copy and copyBytes for a fresh readable copy.',
			);
		const object = item as object;
		if (seen.has(object)) return item;
		seen.add(object);
		if (Array.isArray(item)) {
			for (const child of item) visit(child);
		} else {
			for (const key of Object.keys(item)) visit((item as Record<string, unknown>)[key]);
		}
		return Object.freeze(item);
	};
	return visit(value) as T;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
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

export function isVersion(value: unknown, expected: number): boolean {
	return value === expected;
}

export function countIssues(
	target: ValidationIssue[],
	path: string,
	issues: readonly ValidationIssue[],
) {
	for (const entry of issues)
		target.push({
			path: path ? `${path}.${entry.path.replace(/^\$\.?/, '')}` : entry.path,
			code: entry.code,
			message: entry.message,
		});
}

export function compareCanonical(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}
