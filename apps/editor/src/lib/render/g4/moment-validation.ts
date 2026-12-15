/**
 * G4 · shared moment-requirement and basis-layout validation.
 *
 * Response descriptors, field pages, reconstructed fields and U queries all
 * validate moment lists with the same vocabulary and uniqueness invariant. A
 * versioned basis layout binds requested functionals to scalar coordinates:
 * RGB plus independent power is four scalar coordinates (three RGB channels
 * and one power channel), never two requirement names pretending to carry
 * six numbers.
 */
import {
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isPositiveInteger,
	type ValidationIssue,
} from './contract';
import { MOMENT_REQUIREMENTS, type MomentRequirement } from './response-types';

export type MomentListOptions = {
	readonly requireNonEmpty?: boolean;
	readonly missingCode?: string;
	readonly missingMessage?: string;
};

export const BASIS_CHANNEL_KINDS = [
	'linear-rgb',
	'power',
	'signed-dual',
	'spectral-coefficient',
] as const;

export type BasisChannelKind = (typeof BASIS_CHANNEL_KINDS)[number];

export type BasisChannel = {
	readonly id: string;
	readonly moment: MomentRequirement;
	readonly kind: BasisChannelKind;
	readonly signed: boolean;
	readonly unit: string;
};

export type BasisLayout = {
	readonly layoutVersion: 1;
	readonly dimension: number;
	readonly channels: readonly BasisChannel[];
};

export function validateMomentRequirements(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
	options: MomentListOptions = {},
): void {
	if (!Array.isArray(value)) {
		issues.push(
			issue(
				path,
				options.missingCode ?? 'missing-moment-list',
				options.missingMessage ?? 'A moment requirement list is required.',
			),
		);
		return;
	}
	if (options.requireNonEmpty && value.length === 0) {
		issues.push(
			issue(
				path,
				options.missingCode ?? 'missing-moment-requirements',
				options.missingMessage ?? 'At least one moment requirement is required.',
			),
		);
		return;
	}
	const seen = new Set<string>();
	value.forEach((entry, index) => {
		if (!MOMENT_REQUIREMENTS.includes(entry as MomentRequirement))
			issues.push(
				issue(`${path}[${index}]`, 'unknown-moment-requirement', 'Unknown moment requirement.'),
			);
		if (seen.has(String(entry)))
			issues.push(
				issue(
					`${path}[${index}]`,
					'duplicate-moment-requirement',
					'Moment requirements must be unique.',
				),
			);
		seen.add(String(entry));
	});
}

const MOMENT_CHANNEL_KIND: Partial<Record<MomentRequirement, BasisChannelKind>> = {
	'incident-rgb': 'linear-rgb',
	'incident-power': 'power',
	'incident-signed-dual': 'signed-dual',
	'spectral-incident-basis': 'spectral-coefficient',
	'spectral-material-response': 'spectral-coefficient',
	'coupled-dielectric-incident-factor': 'power',
	'coupled-dielectric-exit-factor': 'power',
	'charlie-joint-events': 'spectral-coefficient',
};

export function validateBasisLayout(
	value: unknown,
	moments: readonly MomentRequirement[],
	path: string,
	issues: ValidationIssue[],
): BasisLayout | null {
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-basis-layout', 'A versioned basis layout is required.'));
		return null;
	}
	const layout = value as Record<string, unknown>;
	if (layout.layoutVersion !== 1)
		issues.push(
			issue(
				`${path}.layoutVersion`,
				'unsupported-layout-version',
				'Unsupported basis layout version.',
			),
		);
	if (!isPositiveInteger(layout.dimension))
		issues.push(
			issue(
				`${path}.dimension`,
				'invalid-basis-dimension',
				'Basis dimension must be a positive safe integer.',
			),
		);
	const channels = layout.channels;
	if (!Array.isArray(channels) || channels.length === 0) {
		issues.push(
			issue(`${path}.channels`, 'missing-basis-channels', 'Basis layout needs scalar channels.'),
		);
		return null;
	}
	if (isPositiveInteger(layout.dimension) && channels.length !== layout.dimension)
		issues.push(
			issue(
				`${path}.dimension`,
				'basis-dimension-mismatch',
				'Basis dimension must equal the number of scalar channels.',
			),
		);
	const ids = new Set<string>();
	const counts = new Map<MomentRequirement, number>();
	let channelsValid = true;
	channels.forEach((raw, index) => {
		const base = `${path}.channels[${index}]`;
		if (typeof raw !== 'object' || raw === null) {
			issues.push(issue(base, 'invalid-basis-channel', 'A basis channel must be an object.'));
			channelsValid = false;
			return;
		}
		const c = raw as Record<string, unknown>;
		if (!isNonEmptyString(c.id))
			issues.push(issue(`${base}.id`, 'invalid-basis-channel-id', 'Basis channel id is required.'));
		else if (ids.has(c.id))
			issues.push(
				issue(`${base}.id`, 'duplicate-basis-channel', 'Basis channel ids must be unique.'),
			);
		else ids.add(c.id);
		if (!MOMENT_REQUIREMENTS.includes(c.moment as MomentRequirement)) {
			issues.push(
				issue(`${base}.moment`, 'unknown-channel-moment', 'Basis channel moment is unknown.'),
			);
			channelsValid = false;
		} else {
			counts.set(
				c.moment as MomentRequirement,
				(counts.get(c.moment as MomentRequirement) ?? 0) + 1,
			);
			const expectedKind = MOMENT_CHANNEL_KIND[c.moment as MomentRequirement];
			if (expectedKind && c.kind !== expectedKind) {
				issues.push(
					issue(
						`${base}.kind`,
						'channel-kind-mismatch',
						`Moment ${String(c.moment)} requires a ${expectedKind} channel, got ${String(c.kind)}.`,
					),
				);
				channelsValid = false;
			}
		}
		if (!BASIS_CHANNEL_KINDS.includes(c.kind as BasisChannelKind)) {
			issues.push(issue(`${base}.kind`, 'unknown-channel-kind', 'Unknown basis channel kind.'));
			channelsValid = false;
		}
		if (typeof c.signed !== 'boolean') {
			issues.push(
				issue(
					`${base}.signed`,
					'invalid-channel-signedness',
					'Channel signedness must be boolean.',
				),
			);
			channelsValid = false;
		} else if (c.kind === 'signed-dual' && c.signed !== true)
			issues.push(
				issue(`${base}.signed`, 'dual-channel-not-signed', 'Signed-dual channels must allow sign.'),
			);
		else if (c.kind !== 'signed-dual' && c.signed === true)
			issues.push(
				issue(
					`${base}.signed`,
					'nondual-channel-signed',
					'Only signed-dual channels may allow sign; power, RGB and spectral coordinates are nonnegative.',
				),
			);
		if (!isNonEmptyString(c.unit))
			issues.push(issue(`${base}.unit`, 'missing-channel-unit', 'Basis channel unit is required.'));
	});
	if (!channelsValid) return null;
	for (const moment of moments) {
		const count = counts.get(moment) ?? 0;
		const expectedKind = MOMENT_CHANNEL_KIND[moment];
		if (moment === 'incident-rgb') {
			if (count < 3)
				issues.push(
					issue(
						`${path}.channels`,
						'rgb-channels-missing',
						'Incident RGB needs three linear RGB channels.',
					),
				);
		} else if (expectedKind && count === 0) {
			issues.push(
				issue(
					`${path}.channels`,
					'basis-moment-without-channel',
					`Moment ${moment} has no scalar channel in the basis layout.`,
				),
			);
		}
	}
	return layout as unknown as BasisLayout;
}

export function momentChannelDimension(
	layout: BasisLayout | null,
	moments: readonly MomentRequirement[],
): number {
	if (!layout) return 0;
	return layout.channels.filter((channel) => channel && moments.includes(channel.moment)).length;
}

export function blockChannels(
	layout: BasisLayout | null,
	moments: readonly MomentRequirement[],
): readonly BasisChannel[] {
	if (!layout) return [];
	return layout.channels.filter((channel) => channel && moments.includes(channel.moment));
}

export function valueMatchesDimension(value: unknown, dimension: number): boolean {
	if (dimension === 1) return isFiniteNumber(value);
	return (
		Array.isArray(value) &&
		value.length === dimension &&
		value.every((entry) => isFiniteNumber(entry))
	);
}
