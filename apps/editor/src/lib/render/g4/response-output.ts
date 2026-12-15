/**
 * G4 · response output values (RGB, monochromatic and coupled spectral).
 */
import type { Rgb } from '../atmosphere/types';
import { issue, isFiniteNumber, isNonNegativeFinite, type ValidationIssue } from './contract';

export type ResponseOutputPolicy =
	| { readonly kind: 'rgb'; readonly value: Rgb }
	| { readonly kind: 'monochromatic'; readonly wavelengthNm: number; readonly value: number }
	| {
			readonly kind: 'coupled-spectral';
			readonly nodes: readonly { wavelengthNm: number; value: number }[];
	  };

/** Shared scalar iteration/nonnegative check for response-shaped outputs. */
export function validateNonnegativeResponseScalars(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
	options: { readonly code?: string; readonly message?: string } = {},
): void {
	if (typeof value !== 'object' || value === null) return;
	const out = value as Record<string, unknown>;
	const code = options.code ?? 'negative-response-output';
	const message = options.message ?? 'Response output values must be finite and nonnegative.';
	const check = (scalar: unknown, scalarPath: string) => {
		if (!isNonNegativeFinite(scalar)) issues.push(issue(scalarPath, code, message));
	};
	if (out.kind === 'rgb' && Array.isArray(out.value))
		out.value.forEach((entry, index) => {
			check(entry, `${path}.value[${index}]`);
		});
	else if (out.kind === 'monochromatic') check(out.value, `${path}.value`);
	else if (out.kind === 'coupled-spectral' && Array.isArray(out.nodes))
		(out.nodes as unknown[]).forEach((raw, index) => {
			const node = raw as Record<string, unknown>;
			if (typeof node === 'object' && node !== null)
				check(node.value, `${path}.nodes[${index}].value`);
		});
}

export function validateResponseOutputPolicy(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-response-output', 'Response output is required.'));
		return issues;
	}
	const out = value as Record<string, unknown>;
	if (out.kind === 'rgb') {
		if (!Array.isArray(out.value) || out.value.length !== 3 || !out.value.every(isFiniteNumber))
			issues.push(
				issue(
					`${path}.value`,
					'invalid-rgb-output',
					'RGB response output must have three finite values.',
				),
			);
	} else if (out.kind === 'monochromatic') {
		if (!isFiniteNumber(out.wavelengthNm))
			issues.push(
				issue(`${path}.wavelengthNm`, 'invalid-wavelength', 'Wavelength must be finite.'),
			);
		if (!isFiniteNumber(out.value))
			issues.push(
				issue(`${path}.value`, 'invalid-response-output', 'Response value must be finite.'),
			);
	} else if (out.kind === 'coupled-spectral') {
		if (!Array.isArray(out.nodes) || out.nodes.length === 0)
			issues.push(
				issue(`${path}.nodes`, 'missing-spectral-nodes', 'Coupled spectral response needs nodes.'),
			);
		else
			(out.nodes as unknown[]).forEach((node, index) => {
				const n = node as Record<string, unknown>;
				if (
					typeof n !== 'object' ||
					n === null ||
					!isFiniteNumber(n.wavelengthNm) ||
					!isFiniteNumber(n.value)
				)
					issues.push(
						issue(
							`${path}.nodes[${index}]`,
							'invalid-spectral-node',
							'Spectral node needs finite wavelength and value.',
						),
					);
			});
	} else {
		issues.push(issue(`${path}.kind`, 'unknown-response-output', 'Unknown response output kind.'));
	}
	return issues;
}
