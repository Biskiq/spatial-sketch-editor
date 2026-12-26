/**
 * G4 · sensor and exclusive energy ledgers.
 */
import {
	issue,
	isNonNegativeFinite,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import { isRegisteredClosedRoot, type ClosedRootRecord } from './incident-history';
import { payloadPowerUnit } from './incident-quantity';
import { spectralBundlePower } from './wavelength-lanes';

/** Sensor ledger: sum of all incident arrival powers (consecutive sensors may exceed launch). */
export function computeSensorLedgerPower(root: ClosedRootRecord): ValidationResult<number> {
	if (!isRegisteredClosedRoot(root))
		return {
			ok: false,
			issues: [issue('$.root', 'unregistered-closed-root', 'Closed root must be verified.')],
		};
	let total = 0;
	let seenUnit: string | null = null;
	for (const deposit of root.deposits) {
		const unit = payloadPowerUnit(deposit.payload);
		if (unit !== null) {
			if (seenUnit !== null && seenUnit !== unit)
				return {
					ok: false,
					issues: [
						issue(
							`$.deposits.${deposit.eventId}`,
							'mixed-power-units',
							`Cannot sum ${unit} with ${seenUnit} in one sensor power ledger.`,
						),
					],
				};
			seenUnit = unit;
		}
		if (deposit.payload.kind === 'rgb-control') {
			if (!deposit.payload.power)
				return {
					ok: false,
					issues: [
						issue(
							`$.deposits.${deposit.eventId}`,
							'missing-power-channel',
							'Cannot compute power ledger from RGB without an explicit power channel.',
						),
					],
				};
			total += deposit.payload.power.value;
		} else if (deposit.payload.kind === 'spectral-bundle') {
			total += spectralBundlePower(deposit.payload);
		} else {
			for (const lane of deposit.payload.lanes) total += lane.extensiveWeight;
		}
		if (!Number.isFinite(total))
			return {
				ok: false,
				issues: [
					issue(
						`$.deposits.${deposit.eventId}`,
						'numerical-overflow',
						'Sensor ledger power sum overflowed finite range.',
					),
				],
			};
	}
	return { ok: true, value: total };
}

export type ExclusiveLedgerInput = {
	readonly launchPower: number;
	readonly diffuseTerminatedPower: number;
	readonly absorbedPower: number;
	readonly escapedPower: number;
	readonly interceptedPower: number;
	readonly omittedMassBound: number;
	/** Signed estimator residual (e.g. Russian roulette); never folded into absorption. */
	readonly rouletteResidual: number;
};

export type ExclusiveLedgerReport = {
	readonly launchPower: number;
	readonly accountedTerminalPower: number;
	readonly rouletteResidual: number;
	readonly omittedMassBound: number;
	readonly balanceDifference: number;
};

/**
 * Exclusive energy ledger: compares terminal diffuse + absorbed + escaped +
 * intercepted flows plus explicit roulette residual and omitted mass against
 * launch power. Internal specular transfers cancel.
 */
export function evaluateExclusiveLedger(
	input: ExclusiveLedgerInput,
): ValidationResult<ExclusiveLedgerReport> {
	const issues: ValidationIssue[] = [];
	for (const key of [
		'launchPower',
		'diffuseTerminatedPower',
		'absorbedPower',
		'escapedPower',
		'interceptedPower',
		'omittedMassBound',
	] as const) {
		if (!isNonNegativeFinite(input[key]))
			issues.push(
				issue(`$.${key}`, 'invalid-ledger-power', `${key} must be finite and nonnegative.`),
			);
	}
	if (!Number.isFinite(input.rouletteResidual))
		issues.push(
			issue('$.rouletteResidual', 'invalid-roulette-residual', 'rouletteResidual must be finite.'),
		);
	if (issues.length) return { ok: false, issues };
	const accountedTerminalPower =
		input.diffuseTerminatedPower +
		input.absorbedPower +
		input.escapedPower +
		input.interceptedPower;
	const balanceDifference =
		accountedTerminalPower + input.omittedMassBound + input.rouletteResidual - input.launchPower;
	if (!Number.isFinite(accountedTerminalPower) || !Number.isFinite(balanceDifference))
		return {
			ok: false,
			issues: [
				issue('$', 'numerical-overflow', 'Exclusive ledger arithmetic overflowed finite range.'),
			],
		};
	return {
		ok: true,
		value: Object.freeze({
			launchPower: input.launchPower,
			accountedTerminalPower,
			rouletteResidual: input.rouletteResidual,
			omittedMassBound: input.omittedMassBound,
			balanceDifference,
		}),
	};
}
