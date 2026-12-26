/**
 * G4 · versioned linear channel basis layout and source-unit compatibility.
 */
import {
	assertValid,
	encodeCanonicalTuple,
	freezeContract,
	isDeeplyFrozen,
	issue,
	isNonEmptyString,
	isPlainObject,
	isPositiveInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import type { SourceUnits } from './units';

export const BASIS_CHANNEL_KINDS = [
	'linear-rgb',
	'power',
	'signed-dual',
	'spectral-coefficient',
] as const;

export type BasisChannelKind = (typeof BASIS_CHANNEL_KINDS)[number];

export type BasisChannel = {
	readonly id: string;
	readonly kind: BasisChannelKind;
	readonly signed: boolean;
	readonly unit: string;
	readonly label?: string;
};

/**
 * Versioned linear observation basis.
 *
 * RGB plus independent power is 4 scalar channels (`3 linear-rgb + 1 power`);
 * signed dual channels allow negative coordinates via known linear maps; a
 * missing power channel cannot answer a power query.
 */
export type BasisLayout = {
	readonly layoutVersion: 1;
	readonly dimension: number;
	readonly channels: readonly BasisChannel[];
};

const add = (issues: ValidationIssue[], path: string, code: string, message: string): void => {
	issues.push(issue(path, code, message));
};

export function validateBasisLayout(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		add(issues, path, 'missing-basis-layout', 'A versioned basis layout is required.');
		return issues;
	}
	if (value.layoutVersion !== 1)
		add(
			issues,
			`${path}.layoutVersion`,
			'unsupported-layout-version',
			'Unsupported basis layout version.',
		);
	if (!isPositiveInteger(value.dimension))
		add(
			issues,
			`${path}.dimension`,
			'invalid-basis-dimension',
			'Basis dimension must be a positive safe integer.',
		);
	const channels = value.channels;
	if (!Array.isArray(channels) || channels.length === 0) {
		add(
			issues,
			`${path}.channels`,
			'missing-basis-channels',
			'Basis layout needs scalar channels.',
		);
		return issues;
	}
	if (isPositiveInteger(value.dimension) && channels.length !== value.dimension)
		add(
			issues,
			`${path}.dimension`,
			'basis-dimension-mismatch',
			'Basis dimension must equal channel count.',
		);
	const ids = new Set<string>();
	let rgbCount = 0;
	let powerCount = 0;
	channels.forEach((raw, index) => {
		const base = `${path}.channels[${index}]`;
		if (!isPlainObject(raw)) {
			add(issues, base, 'invalid-basis-channel', 'A basis channel must be a plain object.');
			return;
		}
		if (!isNonEmptyString(raw.id))
			add(issues, `${base}.id`, 'invalid-basis-channel-id', 'Basis channel id is required.');
		else if (ids.has(raw.id))
			add(issues, `${base}.id`, 'duplicate-basis-channel', 'Basis channel ids must be unique.');
		else ids.add(raw.id);
		if (!BASIS_CHANNEL_KINDS.includes(raw.kind as BasisChannelKind)) {
			add(issues, `${base}.kind`, 'unknown-channel-kind', 'Unknown basis channel kind.');
		} else {
			if (raw.kind === 'linear-rgb') rgbCount += 1;
			if (raw.kind === 'power') powerCount += 1;
		}
		if (typeof raw.signed !== 'boolean') {
			add(
				issues,
				`${base}.signed`,
				'invalid-channel-signedness',
				'Channel signedness must be boolean.',
			);
		} else if (raw.kind === 'signed-dual' && raw.signed !== true) {
			add(
				issues,
				`${base}.signed`,
				'dual-channel-not-signed',
				'Signed-dual channels must allow sign.',
			);
		} else if (raw.kind !== 'signed-dual' && raw.signed === true) {
			add(
				issues,
				`${base}.signed`,
				'nondual-channel-signed',
				'Only signed-dual channels may allow sign; linear RGB, power and spectral coordinates are nonnegative.',
			);
		}
		if (!isNonEmptyString(raw.unit))
			add(issues, `${base}.unit`, 'missing-channel-unit', 'Basis channel unit is required.');
		if (raw.label !== undefined && !isNonEmptyString(raw.label))
			add(
				issues,
				`${base}.label`,
				'invalid-channel-label',
				'Optional label must be a nonempty string.',
			);
	});
	if (rgbCount > 0 && rgbCount !== 3)
		add(
			issues,
			`${path}.channels`,
			'incomplete-rgb-triple',
			'Linear RGB must appear as a 3-channel triple.',
		);
	if (powerCount > 1)
		add(
			issues,
			`${path}.channels`,
			'duplicate-power-channel',
			'At most one scalar power channel is allowed.',
		);
	return issues;
}

/** Validate that a BasisLayout's channel kinds and units agree with SourceUnits. */
export function validateBasisUnitsCompatibility(
	layout: BasisLayout,
	sourceUnits: SourceUnits,
	path = '$.basisLayout',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const expectedPowerUnit = sourceUnits.powerUnit;
	const isRgb = sourceUnits.spectral.kind === 'rgb';
	const conflictingPowerUnits = new Set<string>(['W', 'lm', 'relative']);
	conflictingPowerUnits.delete(expectedPowerUnit);

	layout.channels.forEach((ch, idx) => {
		const base = `${path}.channels[${idx}]`;
		if (ch.kind === 'power' || ch.kind === 'spectral-coefficient') {
			if (ch.unit !== expectedPowerUnit)
				add(
					issues,
					`${base}.unit`,
					'basis-unit-mismatch',
					`Channel "${ch.id}" (${ch.kind}) declares unit "${ch.unit}" but snapshot source unit is "${expectedPowerUnit}".`,
				);
		} else if (ch.kind === 'linear-rgb') {
			if (ch.unit !== expectedPowerUnit && ch.unit !== 'linear-rec709' && ch.unit !== 'rgb')
				add(
					issues,
					`${base}.unit`,
					'basis-unit-mismatch',
					`Linear RGB channel "${ch.id}" declares incompatible unit "${ch.unit}" for source unit "${expectedPowerUnit}".`,
				);
			if (conflictingPowerUnits.has(ch.unit))
				add(
					issues,
					`${base}.unit`,
					'basis-unit-mismatch',
					`Linear RGB channel "${ch.id}" cannot use conflicting physical unit "${ch.unit}" on "${expectedPowerUnit}" source.`,
				);
		} else if (ch.kind === 'signed-dual' && conflictingPowerUnits.has(ch.unit)) {
			add(
				issues,
				`${base}.unit`,
				'basis-unit-mismatch',
				`Signed-dual channel "${ch.id}" cannot use conflicting physical unit "${ch.unit}" on "${expectedPowerUnit}" source.`,
			);
		}
		if (isRgb && (ch.kind === 'spectral-coefficient' || ch.kind === 'signed-dual'))
			add(
				issues,
				`${base}.kind`,
				'basis-spectral-mismatch',
				`RGB source cannot populate ${ch.kind} channel "${ch.id}".`,
			);
		if (!isRgb && ch.kind === 'linear-rgb')
			add(
				issues,
				`${base}.kind`,
				'basis-spectral-mismatch',
				`Spectral source cannot directly populate linear-rgb channel "${ch.id}"; use signed-dual or spectral-coefficient.`,
			);
	});
	return issues;
}

export function readBasisLayout(value: unknown, path = '$'): ValidationResult<BasisLayout> {
	return resultOf<BasisLayout>(validateBasisLayout(value, path), value);
}

export function createBasisLayout(value: BasisLayout): BasisLayout {
	return freezeContract(assertValid('BasisLayout', readBasisLayout(value)));
}

const LAYOUT_KEYS = new WeakMap<BasisLayout, string>();

/** A reader is opened for every pause of a trace, always on the store's one owned layout. */
export function basisLayoutKey(layout: BasisLayout): string {
	const known = LAYOUT_KEYS.get(layout);
	if (known !== undefined) return known;
	const key = encodeCanonicalTuple(['g4-basis-layout/v1', layout]);
	if (isDeeplyFrozen(layout)) LAYOUT_KEYS.set(layout, key);
	return key;
}

export function basisHasPowerChannel(layout: BasisLayout): boolean {
	return layout.channels.some((channel) => channel.kind === 'power');
}
