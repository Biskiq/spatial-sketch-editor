/**
 * G4 · shared light-side prefix state.
 *
 * A prefix records whether a specular event has occurred, whether a diffuse
 * event has occurred, and whether an operator-dependent exchange-breaking
 * straight-sheet transmission was traversed since the last S. The forward
 * photon walk and root transaction validation use this one transition so a
 * history cannot claim a caustic prefix that the walk would not produce.
 *
 * A straight sheet transmission is transparent to path classification (not an S
 * event, not a diffuse event) while retaining its throughput attenuation; it
 * never disqualifies a first-arrival caustic deposit (STQ / STU). Its
 * `exchangeGap` marker applies only to inter-patch Q-Q exchange links. A sheet
 * reflection is an S event.
 */
import { issue, type ValidationIssue } from './contract';

export type PrefixFlags = {
	readonly hasSpecular: boolean;
	readonly hasDiffuse: boolean;
	/** Light crossed an exchange-breaking straight sheet since the last S. */
	readonly exchangeGap: boolean;
};

export type PrefixEvent =
	| 'launch'
	| 'specular'
	| 'diffuse'
	| 'transmission'
	| 'sheet-reflection'
	| 'sheet-transmission'
	| 'escape'
	| 'terminated';

export const SPECULAR_PREFIX_EVENTS: readonly PrefixEvent[] = [
	'specular',
	'transmission',
	'sheet-reflection',
];

export const EMPTY_PREFIX_FLAGS: PrefixFlags = {
	hasSpecular: false,
	hasDiffuse: false,
	exchangeGap: false,
};

export function isSpecularPrefixEvent(event: PrefixEvent): boolean {
	return SPECULAR_PREFIX_EVENTS.includes(event);
}

/**
 * Advance the prefix by one event. The result describes the state at the
 * endpoint of that event, immediately before any receiver scoring decision.
 */
export function advancePrefixFlags(previous: PrefixFlags, event: PrefixEvent): PrefixFlags {
	if (event === 'launch') return EMPTY_PREFIX_FLAGS;
	const specular = previous.hasSpecular || isSpecularPrefixEvent(event);
	const diffuse = previous.hasDiffuse || event === 'diffuse';
	const exchangeGap =
		event === 'sheet-transmission'
			? true
			: isSpecularPrefixEvent(event)
				? false
				: previous.exchangeGap;
	return { hasSpecular: specular, hasDiffuse: diffuse, exchangeGap };
}

/**
 * First-arrival incident deposit eligibility requires at least one S event and
 * no prior diffuse event. Straight-sheet transmission (`T`) is transparent to
 * first-arrival eligibility; `exchangeGap` governs only inter-patch Q-Q
 * exchange links.
 */
export function prefixAllowsIncidentDeposit(flags: PrefixFlags): boolean {
	return flags.hasSpecular && !flags.hasDiffuse;
}

export function validatePrefixFlags(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): value is PrefixFlags {
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-prefix-flags', 'Prefix flags are required.'));
		return false;
	}
	const flags = value as Record<string, unknown>;
	let valid = true;
	for (const key of ['hasSpecular', 'hasDiffuse', 'exchangeGap'] as const)
		if (typeof flags[key] !== 'boolean') {
			issues.push(issue(`${path}.${key}`, 'invalid-prefix-flag', 'Prefix flags must be boolean.'));
			valid = false;
		}
	return valid;
}
