/**
 * G4 · light-side prefix flags and path letter masks.
 */
import { issue, isPlainObject, type PlainObjectTest, type ValidationIssue } from './contract';

export const G4_PATH_LETTERS = ['S', 'Q', 'U'] as const;
export type PathLetter = (typeof G4_PATH_LETTERS)[number];

export const PATH_LETTER_BITS = Object.freeze({
	S: 1 << 0,
	Q: 1 << 1,
	U: 1 << 2,
});

export type PathMask = number;

export function pathMask(letters: Iterable<PathLetter>): PathMask {
	let mask = 0;
	for (const letter of letters) mask |= PATH_LETTER_BITS[letter];
	return mask;
}

export function pathMaskHas(mask: PathMask, letter: PathLetter): boolean {
	return (mask & PATH_LETTER_BITS[letter]) !== 0;
}

export function validatePathMask(mask: unknown, path = '$'): ValidationIssue[] {
	if (!Number.isInteger(mask) || (mask as number) < 0 || ((mask as number) & ~0b111) !== 0)
		return [issue(path, 'invalid-path-mask', 'Path mask must contain only S, Q and U bits.')];
	return [];
}

export type PrefixFlags = {
	readonly hasSpecular: boolean;
	readonly hasDiffuse: boolean;
	/** Light traversed an exchange-breaking straight sheet since the last S. */
	readonly exchangeGap: boolean;
};

export type PrefixEvent =
	| 'launch'
	| 'specular'
	| 'diffuse'
	| 'transmission'
	| 'sheet-reflection'
	| 'sheet-transmission'
	| 'identity-connector'
	| 'escape'
	| 'terminated';

export const SPECULAR_PREFIX_EVENTS: readonly PrefixEvent[] = Object.freeze([
	'specular',
	'transmission',
	'sheet-reflection',
]);

export const EMPTY_PREFIX_FLAGS: PrefixFlags = Object.freeze({
	hasSpecular: false,
	hasDiffuse: false,
	exchangeGap: false,
});

export function isSpecularPrefixEvent(event: PrefixEvent): boolean {
	return SPECULAR_PREFIX_EVENTS.includes(event);
}

/**
 * Advance the light-side prefix by one physical event.
 *
 * Identity connectors (`C`) and straight sheet transmissions (`T`) do not set
 * `hasSpecular` or `hasDiffuse`.
 */
export function advancePrefixFlags(
	previous: PrefixFlags,
	event: PrefixEvent,
	options: { readonly sheetBreaksExchange?: boolean } = {},
): PrefixFlags {
	if (event === 'launch') return EMPTY_PREFIX_FLAGS;
	if (event === 'identity-connector') return { ...previous };
	const hasSpecular = previous.hasSpecular || isSpecularPrefixEvent(event);
	const hasDiffuse = previous.hasDiffuse || event === 'diffuse';
	let exchangeGap = previous.exchangeGap;
	if (event === 'sheet-transmission') {
		if (options.sheetBreaksExchange ?? true) exchangeGap = true;
	} else if (isSpecularPrefixEvent(event)) {
		exchangeGap = false;
	}
	return { hasSpecular, hasDiffuse, exchangeGap };
}

/** First-arrival caustic eligibility: at least one `S` and no prior diffuse. */
export function prefixAllowsIncidentDeposit(flags: PrefixFlags): boolean {
	return flags.hasSpecular && !flags.hasDiffuse;
}

export function validatePrefixFlags(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
	isPlain: PlainObjectTest = isPlainObject,
): value is PrefixFlags {
	if (!isPlain(value)) {
		issues.push(issue(path, 'missing-prefix-flags', 'Prefix flags are required.'));
		return false;
	}
	let valid = true;
	for (const key of ['hasSpecular', 'hasDiffuse', 'exchangeGap'] as const)
		if (typeof value[key] !== 'boolean') {
			issues.push(issue(`${path}.${key}`, 'invalid-prefix-flag', 'Prefix flags must be boolean.'));
			valid = false;
		}
	return valid;
}
