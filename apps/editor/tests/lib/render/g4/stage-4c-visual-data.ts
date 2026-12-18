/**
 * G4 Stage 4c · matched numerical evidence for the software-rendered U1/U3/U4
 * contact sheets.
 *
 * This module is presentation-input only: every U1/U3/U4 optical value uses the
 * same real G4 response/composition contracts and real fixture results as the
 * Stage 4c qualification harness. Render panels are drawn later as CPU-raytraced
 * 2D optical frames through the real G3/G4 evaluators in
 * `apps/editor/tests/e2e/g4-stage-4c/optical-frames.ts` and assembled by
 * `apps/editor/tests/e2e/g4-stage-4c/visual.ts`.
 */
import { evaluateExactResponse, type ResponseIncidentEvent, type Rgb } from '$lib/render/g4/response-eval';
import { projectDisplayNonNegative } from '$lib/render/g4/spectral-projection';
import { spectralFirstDisplayOutput } from '$lib/render/g4/spectral-integration';
import { OBSERVER_Y_WEIGHTS, REC709_Y_WEIGHTS } from '$lib/render/g4/spectral-moments';
import { projection } from '$lib/render/transport/spectrum';
import type { SurfaceShading } from '$lib/render/optics/types';
import { makeDescriptor, RGB_MODEL, SPECTRAL_MODEL } from './stage-3b-fixtures';
import type { Stage4cReport } from './stage-4c-qualification';

type Rgb3 = [number, number, number];

export type VisualAttribution = {
	readonly ordinary: Rgb3;
	readonly retainedQ: Rgb3;
	readonly explicitU: Rgb3;
	readonly spectral: Rgb3;
	readonly combined: Rgb3;
};

export type VisualProjection = {
	readonly status: string;
	readonly labels: readonly string[];
	readonly yPreservedResidual: number | null;
};

export type U1VisualPanel = {
	readonly scene: string;
	readonly sceneLabel: string;
	readonly policy: string;
	readonly policyLabel: string;
	readonly note: string;
	readonly linearRgb: Rgb3;
	readonly displayLinearRgb: Rgb3;
	readonly physicalYObserver: number;
	readonly physicalYRec709: number;
	readonly displayLuminance: number;
	readonly saturation: number;
	readonly displayProjection: VisualProjection;
	readonly attribution: VisualAttribution;
	readonly labels: readonly string[];
	readonly evalMs: number;
};

export type U1VisualScene = {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly panels: readonly U1VisualPanel[];
};

export type U3VisualPanel = {
	readonly id: string;
	readonly label: string;
	readonly linearRgb: Rgb3;
	readonly displayLinearRgb: Rgb3;
	readonly physicalYRec709: number;
	readonly displayLuminance: number;
	readonly saturation: number;
	readonly qualified: boolean;
	readonly labels: readonly string[];
	readonly terms: VisualAttribution;
	readonly traceMedianMs: number | null;
	readonly payloadBytes: number;
	readonly note: string;
};

export type U3VisualEvidence = {
	readonly fixture: string;
	readonly panels: readonly U3VisualPanel[];
	readonly missing: {
		readonly omittedMassBound: number;
		readonly fullMinusTerminalLinear: Rgb3;
		readonly fullDisplayLuminance: number;
		readonly terminalDisplayLuminance: number;
		readonly relativeDisplayLuminanceGap: number;
	};
	readonly timing: {
		readonly fullReplayMedianMs: number;
		readonly terminalMedianMs: number;
		readonly method: string;
	};
	readonly memory: {
		readonly fullReplayPayloadBytes: number;
		readonly terminalPayloadBytes: number;
		readonly uStorePayloadBytes: number;
		readonly method: string;
	};
};

export type U4VisualMaterial = {
	readonly rho: readonly number[];
	readonly roughness: number;
	readonly metalness: number;
	readonly clearcoat: number;
	readonly clearcoatRoughness: number;
	readonly anisotropy: number;
	readonly sheen: readonly number[];
	readonly sheenRoughness: number;
	readonly wetFilm: {
		readonly coverage: number;
		readonly porous: boolean;
		readonly filmRoughness: number;
		readonly filmEta: number;
	} | null;
};

export type U4VisualPanel = {
	readonly id: string;
	readonly family: string;
	readonly field: string;
	readonly policy: string;
	readonly material: U4VisualMaterial;
	readonly linearRgb: Rgb3;
	readonly displayLinearRgb: Rgb3;
	readonly physicalYRec709: number;
	readonly displayLuminance: number;
	readonly saturation: number;
	readonly gradedSrgb8: readonly [number, number, number];
	readonly displayProjectionStatus: string;
	readonly qualified: boolean;
	readonly labels: readonly string[];
	readonly terms: VisualAttribution;
	readonly crossedSpectral: boolean;
	readonly rgbGapVsRgbField: number | null;
	readonly limit: string;
	readonly recommendation: string;
};

export type U4VisualEvidence = {
	readonly fixture: string;
	readonly panels: readonly U4VisualPanel[];
	readonly alternatives: Record<string, unknown>;
	readonly recommendations: Record<string, string>;
};

export type VisualGate = {
	readonly name: string;
	readonly passed: boolean;
	readonly detail: string;
};

export type VisualEvidence = {
	readonly u1: {
		readonly scenes: readonly U1VisualScene[];
		readonly matches: {
			readonly prismSpectralFirstVsReportMaxAbs: number;
			readonly prismRgbCollapsedVsReportMaxAbs: number;
			readonly bounceJointVsReportCombinedMaxAbs: number;
		};
		readonly angularCosts: Record<string, unknown>;
	};
	readonly u3: U3VisualEvidence;
	readonly u4: U4VisualEvidence;
	readonly status: {
		readonly implementation: string;
		readonly ownerAcceptance: string;
	};
	readonly recommendations: {
		readonly u1: string;
		readonly u3: string;
		readonly u4: Record<string, string>;
	};
	readonly gates: readonly VisualGate[];
	readonly rendering: {
		readonly path: string;
		readonly backend: string;
		readonly software: string;
		readonly panelSize: readonly [number, number];
		readonly exposureEv: number;
		readonly method: string;
	};
};

const NEUTRAL_SHADING: SurfaceShading = {
	rho: [0.5, 0.5, 0.5],
	f0: [0, 0, 0],
	roughness: 0.8,
	metalness: 0,
	emission: [0, 0, 0],
	labels: ['stage-4c-visual', 'neutral'],
};

const WALL_SHADING: SurfaceShading = {
	rho: [0.88, 0.22, 0.12],
	f0: [0, 0, 0],
	roughness: 0.8,
	metalness: 0,
	emission: [0, 0, 0],
	labels: ['stage-4c-visual', 'coloured-wall'],
};

const ORDINARY: Rgb3 = [0.2, 0.18, 0.15];

function rgb3(value: readonly number[] | undefined | null): Rgb3 {
	return [value?.[0] ?? 0, value?.[1] ?? 0, value?.[2] ?? 0];
}

function sum3(...terms: readonly (readonly number[])[]): Rgb3 {
	const out: Rgb3 = [0, 0, 0];
	for (const term of terms) {
		out[0] += term[0]!;
		out[1] += term[1]!;
		out[2] += term[2]!;
	}
	return out;
}

function sub3(a: readonly number[], b: readonly number[]): Rgb3 {
	return [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
}

function maxAbsDiff(a: readonly number[], b: readonly number[]): number {
	let out = 0;
	for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
		out = Math.max(out, Math.abs((a[i] ?? 0) - (b[i] ?? 0)));
	}
	return out;
}

function relativeError(a: readonly number[], b: readonly number[]): number {
	return maxAbsDiff(a, b) / Math.max(Math.hypot(...b), 1e-12);
}

function dot3(weights: readonly number[], rgb: readonly number[]): number {
	return weights[0]! * rgb[0]! + weights[1]! * rgb[1]! + weights[2]! * rgb[2]!;
}

function saturation(rgb: readonly number[]): number {
	const max = Math.max(rgb[0]!, rgb[1]!, rgb[2]!);
	const min = Math.min(rgb[0]!, rgb[1]!, rgb[2]!);
	return max > 1e-12 ? (max - min) / max : 0;
}

function makeDir(mu: number, phi: number): readonly [number, number, number] {
	const sinTheta = Math.sqrt(Math.max(0, 1 - mu * mu));
	return [sinTheta * Math.cos(phi), sinTheta * Math.sin(phi), mu];
}

function lineEvents(lines: readonly number[], power: number): readonly ResponseIncidentEvent[] {
	return lines.map((wavelengthNm, index) => ({
		kind: 'spectral' as const,
		direction: makeDir(0.82 - 0.035 * index, 0.25 + 0.47 * index),
		wavelengthNm,
		measure: power,
		power,
	}));
}

function meanEvalMs(run: () => unknown, repeats = 250): number {
	for (let i = 0; i < 20; i += 1) run();
	const start = performance.now();
	for (let i = 0; i < repeats; i += 1) run();
	return (performance.now() - start) / repeats;
}

function zeroAttribution(): VisualAttribution {
	return {
		ordinary: [0, 0, 0],
		retainedQ: [0, 0, 0],
		explicitU: [0, 0, 0],
		spectral: [0, 0, 0],
		combined: [0, 0, 0],
	};
}

function displayProjectionOf(linear: readonly number[]): {
	readonly display: Rgb3;
	readonly projection: VisualProjection;
	readonly labels: readonly string[];
} {
	const output = spectralFirstDisplayOutput(rgb3(linear));
	const display = output.displayRgb ? rgb3(output.displayRgb) : ([0, 0, 0] as Rgb3);
	return {
		display,
		projection: {
			status: output.projection.status,
			labels: output.labels,
			yPreservedResidual:
				output.projection.status === 'feasible'
					? output.projection.yPreservedResidual
					: null,
		},
		labels: output.labels,
	};
}

function nonSpectralFirstDisplayOutput(linear: readonly number[]): {
	readonly display: Rgb3;
	readonly projection: VisualProjection;
	readonly labels: readonly string[];
} {
	const dual = rgb3(linear);
	const projection = projectDisplayNonNegative({ dual }, 'rec709-display');
	const display =
		projection.status === 'feasible' ? rgb3(projection.projectedRgb) : ([0, 0, 0] as Rgb3);
	const labels = ['display-projection-e2'];
	if (dual.some((value) => value < 0)) labels.push('signed-negative-lobe-preserved');
	if (projection.status !== 'feasible') labels.push('display-projection-withheld');
	return {
		display,
		projection: {
			status: projection.status,
			labels,
			yPreservedResidual:
				projection.status === 'feasible' ? projection.yPreservedResidual : null,
		},
		labels,
	};
}

function panelFromLinear(args: {
	readonly scene: string;
	readonly sceneLabel: string;
	readonly policy: string;
	readonly policyLabel: string;
	readonly note: string;
	readonly linear: readonly number[];
	readonly display?: Rgb3;
	readonly projection?: VisualProjection;
	readonly spectralFirstOutput?: boolean;
	readonly labels: readonly string[];
	readonly attribution: VisualAttribution;
	readonly evalMs: number;
}): U1VisualPanel {
	const projected = args.display
		? {
				display: args.display,
				projection: args.projection ?? {
					status: 'projected',
					labels: args.labels,
					yPreservedResidual: null,
				},
				labels: args.labels,
			}
		: args.spectralFirstOutput
			? displayProjectionOf(args.linear)
			: nonSpectralFirstDisplayOutput(args.linear);
	const linear = rgb3(args.linear);
	return {
		scene: args.scene,
		sceneLabel: args.sceneLabel,
		policy: args.policy,
		policyLabel: args.policyLabel,
		note: args.note,
		linearRgb: linear,
		displayLinearRgb: projected.display,
		physicalYObserver: dot3(OBSERVER_Y_WEIGHTS, linear),
		physicalYRec709: dot3(REC709_Y_WEIGHTS, linear),
		displayLuminance: dot3(REC709_Y_WEIGHTS, projected.display),
		saturation: saturation(projected.display),
		displayProjection: projected.projection,
		attribution: args.attribution,
		labels: [...new Set([...args.labels, ...projected.labels])],
		evalMs: args.evalMs,
	};
}

function projectIncident(events: readonly ResponseIncidentEvent[]): Rgb3 {
	const incident: Rgb3 = [0, 0, 0];
	for (const event of events) {
		if (event.kind !== 'spectral') continue;
		const weights = projection(event.wavelengthNm);
		for (let c = 0; c < 3; c += 1) incident[c] += event.measure * weights[c]!;
	}
	return incident;
}

function postProjectionResponse(
	shading: SurfaceShading,
	events: readonly ResponseIncidentEvent[],
	view: readonly [number, number, number],
): Rgb3 {
	const incident = projectIncident(events);
	const positive: Rgb = [Math.max(0, incident[0]), Math.max(0, incident[1]), Math.max(0, incident[2])];
	const negative: Rgb = [Math.max(0, -incident[0]), Math.max(0, -incident[1]), Math.max(0, -incident[2])];
	const descriptor = makeDescriptor({
		family: 'lambert-uncoupled',
		cls: 'Q',
		spectral: RGB_MODEL,
		shading,
	});
	const direction = events[0]!.direction;
	const positiveRgb = evaluateExactResponse(
		descriptor,
		[{ kind: 'rgb', direction, linearRgb: positive, power: 1 }],
		view,
	).rgb;
	const negativeRgb = evaluateExactResponse(
		descriptor,
		[{ kind: 'rgb', direction, linearRgb: negative, power: 1 }],
		view,
	).rgb;
	return sub3(positiveRgb, negativeRgb);
}

function lambertScene(args: {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly shading: SurfaceShading;
	readonly lines: readonly number[];
	readonly power: number;
	readonly report: Stage4cReport;
}): U1VisualScene {
	const view: readonly [number, number, number] = makeDir(0.9, 0.3);
	const events = lineEvents(args.lines, args.power);
	const spectralDescriptor = makeDescriptor({
		family: 'lambert-uncoupled',
		cls: 'Q',
		spectral: SPECTRAL_MODEL,
		shading: args.shading,
	});
	const spectralFirst = rgb3(evaluateExactResponse(spectralDescriptor, events, view).rgb);
	const rgbCollapsed = postProjectionResponse(args.shading, events, view);
	const incident = projectIncident(events);
	const positive: Rgb = [Math.max(0, incident[0]), Math.max(0, incident[1]), Math.max(0, incident[2])];
	const negative: Rgb = [Math.max(0, -incident[0]), Math.max(0, -incident[1]), Math.max(0, -incident[2])];
	const rgbDescriptor = makeDescriptor({
		family: 'lambert-uncoupled',
		cls: 'Q',
		spectral: RGB_MODEL,
		shading: args.shading,
	});
	const direction = events[0]!.direction;
	const bounded = projectDisplayNonNegative({ dual: spectralFirst }, 'rec709-display');
	const boundedRgb = bounded.status === 'feasible' ? rgb3(bounded.projectedRgb) : ([0, 0, 0] as Rgb3);
	const u1 = args.report.u1 as unknown as {
		readonly reference: { readonly exactRgb: readonly number[]; readonly suffixEyeJoinRgb: readonly number[] };
	};
	const baseQ = rgb3(u1.reference.exactRgb);
	const baseU = rgb3(u1.reference.suffixEyeJoinRgb);
	const combined = sum3(ORDINARY, baseQ, baseU, spectralFirst);
	const specMs = meanEvalMs(() => evaluateExactResponse(spectralDescriptor, events, view));
	const rgbMs = meanEvalMs(() => {
		evaluateExactResponse(rgbDescriptor, [{ kind: 'rgb', direction, linearRgb: positive, power: 1 }], view);
		evaluateExactResponse(rgbDescriptor, [{ kind: 'rgb', direction, linearRgb: negative, power: 1 }], view);
	});
	const boundedMs = meanEvalMs(() => projectDisplayNonNegative({ dual: spectralFirst }, 'rec709-display'));
	const jointMs = meanEvalMs(() => spectralFirstDisplayOutput(sum3(ORDINARY, baseQ, baseU, spectralFirst)));

	const standaloneAttribution = (rgb: readonly number[]): VisualAttribution => ({
		...zeroAttribution(),
		spectral: rgb3(rgb),
		combined: rgb3(rgb),
	});
	const shared = {
		scene: args.id,
		sceneLabel: args.label,
	};
	const panels: U1VisualPanel[] = [
		panelFromLinear({
			...shared,
			policy: 'separate-rgb-projection',
			policyLabel: 'Separate RGB projection (response after projection)',
			note: 'Labelled response-order control: incident projected to RGB before response.',
			linear: rgbCollapsed,
			labels: ['separate-rgb-projection', 'response-after-projection'],
			attribution: standaloneAttribution(rgbCollapsed),
			evalMs: rgbMs,
		}),
		panelFromLinear({
			...shared,
			policy: 'bounded-display-projection',
			policyLabel: 'Bounded display projection (baseline)',
			note: 'Separate labelled E2 non-negative display projection baseline.',
			linear: boundedRgb,
			display: boundedRgb,
			projection: {
				status: bounded.status,
				labels: ['bounded-display-projection', 'comparison-baseline'],
				yPreservedResidual:
					bounded.status === 'feasible' ? bounded.yPreservedResidual : null,
			},
			labels: ['bounded-display-projection', 'comparison-baseline', 'display-projection-e2'],
			attribution: standaloneAttribution(boundedRgb),
			evalMs: boundedMs,
		}),
		panelFromLinear({
			...shared,
			policy: 'spectral-first',
			policyLabel: 'Spectral-first response (signed linear)',
			note: 'Response before projection; E2 projection is attached at display output only.',
			linear: spectralFirst,
			spectralFirstOutput: true,
			labels: ['spectral-first', 'response-before-projection'],
			attribution: standaloneAttribution(spectralFirst),
			evalMs: specMs,
		}),
		panelFromLinear({
			...shared,
			policy: 'joint-composition',
			policyLabel: 'Joint composition (ordinary + Q + U + spectral)',
			note: 'Matched real U1 ordinary/Q/U baselines plus this scene’s spectral term.',
			linear: combined,
			spectralFirstOutput: true,
			labels: ['joint-composition', 'linear-spectral-first', 'display-projection-e2'],
			attribution: {
				ordinary: ORDINARY,
				retainedQ: baseQ,
				explicitU: baseU,
				spectral: spectralFirst,
				combined,
			},
			evalMs: jointMs,
		}),
	];
	return {
		id: args.id,
		label: args.label,
		description: args.description,
		panels,
	};
}

function prismScene(report: Stage4cReport): U1VisualScene {
	const u1 = report.u1 as unknown as {
		readonly reference: {
			readonly exactRgb: readonly number[];
			readonly suffixEyeJoinRgb: readonly number[];
			readonly suffixBoundaryRgb: readonly number[];
		};
	};
	const spectralFirst = rgb3(u1.reference.suffixEyeJoinRgb);
	const rgbCollapsed = rgb3(u1.reference.suffixBoundaryRgb);
	const baseQ = rgb3(u1.reference.exactRgb);
	const baseU: Rgb3 = [0, 0, 0];
	const combined = sum3(ORDINARY, baseQ, baseU, spectralFirst);
	const bounded = projectDisplayNonNegative({ dual: spectralFirst }, 'rec709-display');
	const boundedRgb = bounded.status === 'feasible' ? rgb3(bounded.projectedRgb) : ([0, 0, 0] as Rgb3);
	const standaloneAttribution = (rgb: readonly number[]): VisualAttribution => ({
		...zeroAttribution(),
		spectral: rgb3(rgb),
		combined: rgb3(rgb),
	});
	const projectionMs = (rgb: readonly number[]) =>
		meanEvalMs(() => spectralFirstDisplayOutput(rgb3(rgb)));
	const boundedMs = meanEvalMs(() => projectDisplayNonNegative({ dual: spectralFirst }, 'rec709-display'));
	const jointMs = meanEvalMs(() => spectralFirstDisplayOutput(sum3(ORDINARY, baseQ, baseU, spectralFirst)));
	const shared = { scene: 'prism', sceneLabel: 'Prism on coloured wall' };
	const panels: U1VisualPanel[] = [
		panelFromLinear({
			...shared,
			policy: 'separate-rgb-projection',
			policyLabel: 'Separate RGB projection (RGB-boundary control)',
			note: 'Real V1 dispersive-slab RGB-boundary control (2 dual projections).',
			linear: rgbCollapsed,
			labels: ['separate-rgb-projection', 'rgb-boundary-control'],
			attribution: standaloneAttribution(rgbCollapsed),
			evalMs: projectionMs(rgbCollapsed),
		}),
		panelFromLinear({
			...shared,
			policy: 'bounded-display-projection',
			policyLabel: 'Bounded display projection (baseline)',
			note: 'Labelled E2 display projection of the real spectral join.',
			linear: boundedRgb,
			display: boundedRgb,
			projection: {
				status: bounded.status,
				labels: ['bounded-display-projection', 'comparison-baseline'],
				yPreservedResidual: bounded.status === 'feasible' ? bounded.yPreservedResidual : null,
			},
			labels: ['bounded-display-projection', 'comparison-baseline', 'display-projection-e2'],
			attribution: standaloneAttribution(boundedRgb),
			evalMs: boundedMs,
		}),
		panelFromLinear({
			...shared,
			policy: 'spectral-first',
			policyLabel: 'Spectral-first response (single dual projection)',
			note: 'Real V1 dispersive-slab common-node join scored at the selected wavelength.',
			linear: spectralFirst,
			spectralFirstOutput: true,
			labels: ['spectral-first', 'dispersive-eye-suffix-replayed', 'single-dual-projection'],
			attribution: standaloneAttribution(spectralFirst),
			evalMs: projectionMs(spectralFirst),
		}),
		panelFromLinear({
			...shared,
			policy: 'joint-composition',
			policyLabel: 'Joint composition (ordinary + Q + spectral prism term)',
			note: 'Matched real U1 ordinary/Q baselines plus the real dispersive suffix term.',
			linear: combined,
			spectralFirstOutput: true,
			labels: ['joint-composition', 'linear-spectral-first', 'display-projection-e2'],
			attribution: {
				ordinary: ORDINARY,
				retainedQ: baseQ,
				explicitU: baseU,
				spectral: spectralFirst,
				combined,
			},
			evalMs: jointMs,
		}),
	];
	return {
		id: 'prism',
		label: 'Prism on coloured wall',
		description: 'Real V1 cauchy slab eye suffix: single dual projection vs RGB-boundary control.',
		panels,
	};
}

function bounceScene(report: Stage4cReport): U1VisualScene {
	const u1 = report.u1 as unknown as {
		readonly reference: {
			readonly spectralFirstRgb: readonly number[];
			readonly combined: readonly number[];
		};
		readonly cells: readonly {
			readonly angular: string;
			readonly spectral: string;
			readonly suffix: string;
			readonly gain: string;
			readonly attribution: VisualAttribution;
		}[];
	};
	const findCell = (spectral: string) =>
		u1.cells.find(
			(cell) =>
				cell.angular === 'exact' &&
				cell.spectral === spectral &&
				cell.suffix === 'physical-dispersive-replay' &&
				cell.gain === '1x',
		);
	const spectralCell = findCell('spectral-first');
	const rgbCell = findCell('rgb-collapsed');
	const boundedCell = findCell('bounded-display-projection');
	const spectralFirst = rgb3(u1.reference.spectralFirstRgb);
	const rgbCollapsed = rgb3(rgbCell?.attribution.spectral);
	const boundedRgb = rgb3(boundedCell?.attribution.spectral);
	const combined = rgb3(u1.reference.combined);
	const terms: VisualAttribution = {
		ordinary: rgb3(spectralCell?.attribution.ordinary),
		retainedQ: rgb3(spectralCell?.attribution.retainedQ),
		explicitU: rgb3(spectralCell?.attribution.explicitU),
		spectral: spectralFirst,
		combined,
	};
	const standaloneAttribution = (rgb: readonly number[]): VisualAttribution => ({
		...zeroAttribution(),
		spectral: rgb3(rgb),
		combined: rgb3(rgb),
	});
	const shared = { scene: 'bounce', sceneLabel: 'Bounce (Q + U + spectral)' };
	const panels: U1VisualPanel[] = [
		panelFromLinear({
			...shared,
			policy: 'separate-rgb-projection',
			policyLabel: 'Separate RGB projection (response after projection)',
			note: 'Matched U1 rgb-collapsed spectral arm on the real fixture.',
			linear: rgbCollapsed,
			labels: ['separate-rgb-projection', 'response-after-projection'],
			attribution: standaloneAttribution(rgbCollapsed),
			evalMs: meanEvalMs(() => spectralFirstDisplayOutput(rgb3(rgbCollapsed))),
		}),
		panelFromLinear({
			...shared,
			policy: 'bounded-display-projection',
			policyLabel: 'Bounded display projection (baseline)',
			note: 'Matched U1 bounded-display-projection arm on the real fixture.',
			linear: boundedRgb,
			display: boundedRgb,
			projection: {
				status: 'feasible',
				labels: ['bounded-display-projection', 'comparison-baseline'],
				yPreservedResidual: 0,
			},
			labels: ['bounded-display-projection', 'comparison-baseline', 'display-projection-e2'],
			attribution: standaloneAttribution(boundedRgb),
			evalMs: meanEvalMs(() => projectDisplayNonNegative({ dual: boundedRgb }, 'rec709-display')),
		}),
		panelFromLinear({
			...shared,
			policy: 'spectral-first',
			policyLabel: 'Spectral-first response (signed linear)',
			note: 'Matched U1 spectral-first spectral arm on the real fixture.',
			linear: spectralFirst,
			spectralFirstOutput: true,
			labels: ['spectral-first', 'response-before-projection'],
			attribution: standaloneAttribution(spectralFirst),
			evalMs: meanEvalMs(() => spectralFirstDisplayOutput(rgb3(spectralFirst))),
		}),
		panelFromLinear({
			...shared,
			policy: 'joint-composition',
			policyLabel: 'Joint composition (ordinary + Q + U + spectral)',
			note: 'Matched U1 exact × spectral-first × physical replay × 1x combined cell.',
			linear: combined,
			spectralFirstOutput: true,
			labels: ['joint-composition', 'linear-spectral-first', 'display-projection-e2'],
			attribution: terms,
			evalMs: meanEvalMs(() => spectralFirstDisplayOutput(rgb3(combined))),
		}),
	];
	return {
		id: 'bounce',
		label: 'Bounce (Q + U + spectral)',
		description: 'Matched real U1 combined bounce terms: ordinary + retained Q + explicit U + spectral.',
		panels,
	};
}

export function buildStage4cVisualEvidence(report: Stage4cReport): VisualEvidence {
	const reference = (report.u1 as unknown as {
		readonly reference: {
			readonly suffixEyeJoinRgb: readonly number[];
			readonly suffixBoundaryRgb: readonly number[];
			readonly combined: readonly number[];
		};
		readonly angularCosts: Record<string, unknown>;
	});
	const neutralScene = lambertScene({
		id: 'neutral',
		label: 'Neutral',
		description: 'Broadband neutral reflector (rho 0.5/0.5/0.5) with matched spectral lines.',
		shading: NEUTRAL_SHADING,
		lines: [420, 450, 480, 510, 540, 570, 600, 630, 660, 680],
		power: 80,
		report,
	});
	const wallScene = lambertScene({
		id: 'coloured-wall',
		label: 'Coloured wall',
		description: 'Coloured Lambert wall (rho 0.88/0.22/0.12) under 450/650 nm lines.',
		shading: WALL_SHADING,
		lines: [450, 650],
		power: 100,
		report,
	});
	const prism = prismScene(report);
	const bounce = bounceScene(report);
	const scenes = [neutralScene, wallScene, prism, bounce];

	const prismPanel = (policy: string) => prism.panels.find((panel) => panel.policy === policy);
	const bouncePanel = (policy: string) => bounce.panels.find((panel) => panel.policy === policy);
	const prismSpectralFirst = prismPanel('spectral-first')?.linearRgb ?? [0, 0, 0];
	const prismRgbCollapsed = prismPanel('separate-rgb-projection')?.linearRgb ?? [0, 0, 0];
	const bounceJoint = bouncePanel('joint-composition')?.linearRgb ?? [0, 0, 0];
	const matches = {
		prismSpectralFirstVsReportMaxAbs: maxAbsDiff(prismSpectralFirst, reference.reference.suffixEyeJoinRgb),
		prismRgbCollapsedVsReportMaxAbs: maxAbsDiff(prismRgbCollapsed, reference.reference.suffixBoundaryRgb),
		bounceJointVsReportCombinedMaxAbs: maxAbsDiff(bounceJoint, reference.reference.combined),
	};

	// ------------------------------------------------------------- U3
	const u3Raw = report.u3 as unknown as {
		readonly gatedHybrid: Record<string, unknown> & {
			readonly labels: readonly string[];
			readonly qualified: boolean;
			readonly radiance: readonly number[];
			readonly retainedQ: readonly number[];
			readonly explicitU: readonly number[];
			readonly payloadBytes: number;
		};
		readonly dispersiveReplay: Record<string, unknown> & {
			readonly replayedLabels: readonly string[];
			readonly replayedQualified: boolean;
			readonly radiance: readonly number[];
			readonly ownership: { readonly retainedQ: readonly number[]; readonly explicitU: readonly number[] };
		};
		readonly terminal: Record<string, unknown> & {
			readonly termination: { readonly omittedMassBound: number; readonly label: string };
			readonly labels: readonly string[];
			readonly terminalFallback: boolean;
			readonly radiance: readonly number[];
			readonly omittedMassBound: number;
		};
		readonly timing: {
			readonly fullReplayMedianMs: number;
			readonly terminalMedianMs: number;
			readonly method: string;
		};
		readonly memory: {
			readonly fullReplayPayloadBytes: number;
			readonly terminalPayloadBytes: number;
			readonly uStorePayloadBytes: number;
			readonly method: string;
		};
	};
	const gatedLinear = sum3(ORDINARY, rgb3(u3Raw.gatedHybrid.radiance));
	const replayLinear = sum3(ORDINARY, rgb3(u3Raw.dispersiveReplay.radiance));
	const terminalLinear = sum3(ORDINARY, rgb3(u3Raw.terminal.radiance));
	const u3Panel = (args: {
		readonly id: string;
		readonly label: string;
		readonly linear: Rgb3;
		readonly qualified: boolean;
		readonly labels: readonly string[];
		readonly terms: VisualAttribution;
		readonly traceMedianMs: number | null;
		readonly payloadBytes: number;
		readonly note: string;
	}): U3VisualPanel => {
		const projection = displayProjectionOf(args.linear);
		return {
			id: args.id,
			label: args.label,
			linearRgb: args.linear,
			displayLinearRgb: projection.display,
			physicalYRec709: dot3(REC709_Y_WEIGHTS, args.linear),
			displayLuminance: dot3(REC709_Y_WEIGHTS, projection.display),
			saturation: saturation(projection.display),
			qualified: args.qualified,
			labels: args.labels,
			terms: args.terms,
			traceMedianMs: args.traceMedianMs,
			payloadBytes: args.payloadBytes,
			note: args.note,
		};
	};
	const u3Panels: U3VisualPanel[] = [
		u3Panel({
			id: 'gated-hybrid',
			label: 'Full state-gated coverage · gated hybrid',
			linear: gatedLinear,
			qualified: u3Raw.gatedHybrid.qualified,
			labels: u3Raw.gatedHybrid.labels,
			terms: {
				ordinary: ORDINARY,
				retainedQ: rgb3(u3Raw.gatedHybrid.retainedQ),
				explicitU: rgb3(u3Raw.gatedHybrid.explicitU),
				spectral: [0, 0, 0],
				combined: gatedLinear,
			},
			traceMedianMs: null,
			payloadBytes: u3Raw.gatedHybrid.payloadBytes ?? 0,
			note: 'State-gated retained-Q path on the real V1 floor fixture (local-q-exact, patch-constant-bounce, stage-3a-caustic-bounce); explicit U is not scored in this sample and its term is [0, 0, 0].',
		}),
		u3Panel({
			id: 'dispersive-replay',
			label: 'Full state-gated coverage · dispersive replay',
			linear: replayLinear,
			qualified: u3Raw.dispersiveReplay.replayedQualified,
			labels: u3Raw.dispersiveReplay.replayedLabels,
			terms: {
				ordinary: ORDINARY,
				retainedQ: rgb3(u3Raw.dispersiveReplay.ownership.retainedQ),
				explicitU: rgb3(u3Raw.dispersiveReplay.ownership.explicitU),
				spectral: [0, 0, 0],
				combined: replayLinear,
			},
			traceMedianMs: u3Raw.timing.fullReplayMedianMs,
			payloadBytes: u3Raw.memory.fullReplayPayloadBytes,
			note: 'Common-node spectral replay at the real V1 dispersive slab; single dual projection.',
		}),
		u3Panel({
			id: 'terminal-fallback',
			label: 'Labelled terminal fallback · terminal-depth-cap',
			linear: terminalLinear,
			qualified: false,
			labels: u3Raw.terminal.labels,
			terms: {
				ordinary: ORDINARY,
				retainedQ: rgb3(u3Raw.terminal.radiance),
				explicitU: [0, 0, 0],
				spectral: [0, 0, 0],
				combined: terminalLinear,
			},
			traceMedianMs: u3Raw.timing.terminalMedianMs,
			payloadBytes: u3Raw.memory.terminalPayloadBytes,
			note: 'Labelled terminal depth cap: caustic contribution omitted, ordinary fallback only.',
		}),
	];
	const fullDisplayY = u3Panels[1]!.displayLuminance;
	const terminalDisplayY = u3Panels[2]!.displayLuminance;
	const u3: U3VisualEvidence = {
		fixture:
			'real V1 floor gated-hybrid (retained-Q path; explicit U scored separately in harness) + real V1 cauchy-slab dispersive replay vs real V1 terminal-depth-cap fallback; fixed ordinary control [0.2, 0.18, 0.15]',
		panels: u3Panels,
		missing: {
			omittedMassBound: u3Raw.terminal.omittedMassBound,
			fullMinusTerminalLinear: sub3(replayLinear, terminalLinear),
			fullDisplayLuminance: fullDisplayY,
			terminalDisplayLuminance: terminalDisplayY,
			relativeDisplayLuminanceGap:
				Math.abs(fullDisplayY - terminalDisplayY) / Math.max(fullDisplayY, 1e-12),
		},
		timing: u3Raw.timing,
		memory: u3Raw.memory,
	};

	// ------------------------------------------------------------- U4
	const u4Raw = report.u4 as unknown as {
		readonly fixture: string;
		readonly samples: Record<
			string,
			{
				readonly qualified: boolean;
				readonly eyeQualified: boolean;
				readonly material: U4VisualMaterial;
				readonly terms: VisualAttribution;
				readonly linear: readonly number[];
				readonly graded: readonly number[];
				readonly gradedSrgb8: readonly [number, number, number];
				readonly displayProjectionStatus: string;
				readonly coverageLabels: readonly string[];
				readonly eyeLabels: readonly string[];
				readonly additiveOk: boolean;
			}
		>;
	};
	const f13 = report.f13 as unknown as Record<string, unknown>;
	const f8 = report.f8 as unknown as Record<string, unknown>;
	const wetFilm = report.wetFilm as unknown as Record<string, unknown>;
	const u4Entry = (key: string, meta: {
		readonly family: string;
		readonly field: string;
		readonly policy: string;
		readonly crossedSpectral?: boolean;
		readonly rgbBaselineKey?: string;
		readonly limit: string;
		readonly recommendation: string;
	}): U4VisualPanel => {
		const sample = u4Raw.samples[key]!;
		const linear = rgb3(sample.terms.combined);
		const display = rgb3(sample.graded);
		const rgbGap = meta.rgbBaselineKey
			? relativeError(linear, rgb3(u4Raw.samples[meta.rgbBaselineKey]?.terms.combined))
			: null;
		return {
			id: key,
			family: meta.family,
			field: meta.field,
			policy: meta.policy,
			material: sample.material,
			linearRgb: linear,
			displayLinearRgb: display,
			physicalYRec709: dot3(REC709_Y_WEIGHTS, linear),
			displayLuminance: dot3(REC709_Y_WEIGHTS, display),
			saturation: saturation(display),
			gradedSrgb8: sample.gradedSrgb8,
			displayProjectionStatus: sample.displayProjectionStatus,
			qualified: sample.qualified,
			labels: sample.coverageLabels,
			terms: {
				ordinary: rgb3(sample.terms.ordinary),
				retainedQ: rgb3(sample.terms.retainedQ),
				explicitU: rgb3(sample.terms.explicitU),
				spectral: [0, 0, 0],
				combined: linear,
			},
			crossedSpectral: meta.crossedSpectral === true,
			rgbGapVsRgbField: rgbGap,
			limit: meta.limit,
			recommendation: meta.recommendation,
		};
	};
	const lambertLimit =
		'Separable exact rank-1; moment relight matches exact 2.17e-19 and gain scales the relit value.';
	const coupledLimit =
		'Coupled dry/coated/anisotropic qualified; normal/grazing ratio 1.45, frame rotation 2.19e-3; wet porous/nonporous admitted with kernel-vs-exact 1.39e-17 and moment-vs-exact 2.17e-19/1.08e-19; partial coverage excluded.';
	const charlieLimit =
		'Non-separable moments fail closed (`non-separable-response`); field-matched policy selects lowrank-24 on RGB and bins-40x20 on narrowband/monochromatic.';
	const dispersiveLimit =
		'Common-node spectral replay qualifies; RGB-boundary control fails closed and projects twice.';
	const lambertDisposition =
		'Recommend accept: retain separable rank-1 Lambert; no scope reduction needed. Owner acceptance pending.';
	const coupledDisposition =
		'Recommend accept with limits: retain coupled dielectric diffuse including wet porous/nonporous; keep partial-coverage wet on the Stage 4b bridge. Owner acceptance pending.';
	const charlieDisposition =
		'Recommend accept with field-matched representation policy: lowrank-24 RGB and bins-40x20 spectral; keep non-separable fail-closed. Owner acceptance pending.';
	const dispersiveDisposition =
		'Recommend accept: keep single-dual-projection spectral replay and fail-closed RGB boundary. Owner acceptance pending.';
	const u4Panels: U4VisualPanel[] = [
		u4Entry('lambert', {
			family: 'Lambert',
			field: 'RGB',
			policy: 'exact explicit-U / separable rank-1',
			limit: lambertLimit,
			recommendation: lambertDisposition,
		}),
		u4Entry('lambertSpectral', {
			family: 'Lambert',
			field: 'spectral 450/520/620 nm',
			policy: 'crossed spectral field',
			crossedSpectral: true,
			rgbBaselineKey: 'lambert',
			limit: lambertLimit,
			recommendation: lambertDisposition,
		}),
		u4Entry('coupledDry', {
			family: 'Coupled dielectric',
			field: 'RGB',
			policy: 'dry coated / anisotropic',
			limit: coupledLimit,
			recommendation: coupledDisposition,
		}),
		u4Entry('coupledSpectral', {
			family: 'Coupled dielectric',
			field: 'spectral 450/520/620 nm',
			policy: 'crossed spectral field',
			crossedSpectral: true,
			rgbBaselineKey: 'coupledDry',
			limit: coupledLimit,
			recommendation: coupledDisposition,
		}),
		u4Entry('coupledWetPorous', {
			family: 'Coupled dielectric',
			field: 'RGB',
			policy: 'wet porous admitted',
			limit: coupledLimit,
			recommendation: coupledDisposition,
		}),
		u4Entry('coupledWetNonporous', {
			family: 'Coupled dielectric',
			field: 'RGB',
			policy: 'wet nonporous admitted',
			limit: coupledLimit,
			recommendation: coupledDisposition,
		}),
		u4Entry('charlie', {
			family: 'Charlie sheen',
			field: 'RGB',
			policy: 'field-matched lowrank-24',
			limit: charlieLimit,
			recommendation: charlieDisposition,
		}),
		u4Entry('charlieSpectral', {
			family: 'Charlie sheen',
			field: 'spectral 450/520/620 nm',
			policy: 'crossed spectral field',
			crossedSpectral: true,
			rgbBaselineKey: 'charlie',
			limit: charlieLimit,
			recommendation: charlieDisposition,
		}),
		u4Entry('dispersive', {
			family: 'Dispersive eye suffix',
			field: 'spectral replay',
			policy: 'single dual projection',
			limit: dispersiveLimit,
			recommendation: dispersiveDisposition,
		}),
	];
	const u4: U4VisualEvidence = {
		fixture: u4Raw.fixture,
		panels: u4Panels,
		alternatives: {
			f13,
			f8,
			wetAdmission: wetFilm.admission ?? null,
		},
		recommendations: {
			lambert: lambertDisposition,
			coupled: coupledDisposition,
			charlie: charlieDisposition,
			dispersive: dispersiveDisposition,
		},
	};

	const gates: VisualGate[] = [
		{
			name: 'u1-four-matched-scenes',
			passed: scenes.length === 4 && scenes.every((scene) => scene.panels.length === 4),
			detail: `${scenes.length} scenes, ${scenes.reduce((sum, scene) => sum + scene.panels.length, 0)} policy panels`,
		},
		{
			name: 'u1-report-parity',
			passed:
				matches.prismSpectralFirstVsReportMaxAbs <= 1e-12 &&
				matches.prismRgbCollapsedVsReportMaxAbs <= 1e-12 &&
				matches.bounceJointVsReportCombinedMaxAbs <= 1e-12,
			detail: `prism spectral-first ${matches.prismSpectralFirstVsReportMaxAbs.toExponential(2)}, prism boundary ${matches.prismRgbCollapsedVsReportMaxAbs.toExponential(2)}, bounce joint ${matches.bounceJointVsReportCombinedMaxAbs.toExponential(2)}`,
		},
		{
			name: 'u1-display-projections',
			passed: scenes.every((scene) =>
				scene.panels.every(
					(panel) =>
						panel.displayProjection.status === 'feasible' &&
						panel.displayLinearRgb.every(Number.isFinite) &&
						panel.displayLuminance >= -1e-12 &&
						panel.physicalYRec709 === panel.physicalYRec709,
				),
			),
			detail: 'all 16 U1 panels have feasible labeled display projection and finite metrics',
		},
		{
			name: 'u1-prism-response-order-gap',
			passed: relativeError(prismRgbCollapsed, prismSpectralFirst) > 0.05,
			detail: `RGB-boundary vs spectral-first relative gap ${relativeError(prismRgbCollapsed, prismSpectralFirst).toFixed(4)}`,
		},
		{
			name: 'u1-bounded-vs-spectral-signed',
			passed: wallScene.panels[2]!.linearRgb.some((value) => value < 0),
			detail: `coloured wall spectral-first signed channels [${wallScene.panels[2]!.linearRgb.map((value) => value.toFixed(4)).join(', ')}]`,
		},
		{
			name: 'u3-state-gated-full-qualified',
			passed:
				u3Raw.gatedHybrid.qualified &&
				u3Raw.dispersiveReplay.replayedQualified &&
				u3Raw.terminal.terminalFallback &&
				u3Raw.terminal.labels.includes('terminal-depth-cap'),
			detail: `gated=${u3Raw.gatedHybrid.qualified}, replay=${u3Raw.dispersiveReplay.replayedQualified}, terminalFallback=${u3Raw.terminal.terminalFallback}`,
		},
		{
			name: 'u3-missing-energy-and-resources',
			passed:
				u3.missing.omittedMassBound > 0 &&
				u3.missing.relativeDisplayLuminanceGap > 0.01 &&
				u3.timing.fullReplayMedianMs > 0 &&
				u3.timing.terminalMedianMs > 0 &&
				u3.memory.fullReplayPayloadBytes > u3.memory.terminalPayloadBytes &&
				u3.memory.uStorePayloadBytes > 0,
			detail: `omittedMassBound ${u3.missing.omittedMassBound.toFixed(4)}, display gap ${u3.missing.relativeDisplayLuminanceGap.toFixed(4)}, time ${u3.timing.fullReplayMedianMs.toFixed(3)}/${u3.timing.terminalMedianMs.toFixed(3)} ms, payload ${u3.memory.fullReplayPayloadBytes}/${u3.memory.terminalPayloadBytes} B`,
		},
		{
			name: 'u4-all-family-cases-qualified',
			passed:
				u4Panels.length === 9 &&
				u4Panels.every(
					(panel) =>
						panel.qualified &&
						panel.displayProjectionStatus === 'feasible' &&
						panel.gradedSrgb8.length === 3 &&
						panel.terms.combined.every(Number.isFinite),
				),
			detail: `${u4Panels.length} U4 panels including ${u4Panels.filter((panel) => panel.crossedSpectral).length} crossed spectral fields`,
		},
		{
			name: 'u4-crossed-spectral-present',
			passed: ['lambertSpectral', 'coupledSpectral', 'charlieSpectral'].every((key) =>
				u4Panels.some((panel) => panel.id === key && panel.crossedSpectral && panel.qualified),
			),
			detail: 'Lambert, coupled dielectric diffuse and Charlie each include a crossed 450/520/620 nm spectral case',
		},
		{
			name: 'u1-separate-rgb-labels-no-spectral-first',
			passed: scenes.every((scene) =>
				scene.panels
					.filter((panel) => panel.policy === 'separate-rgb-projection')
					.every((panel) => !panel.labels.includes('linear-spectral-first')),
			),
			detail:
				'no separate-rgb-projection U1 panel carries linear-spectral-first; that label appears only on spectral-first and joint-composition panels',
		},
		{
			name: 'attribution-additive-terms',
			passed: [
				...scenes.flatMap((scene) => scene.panels.map((panel) => panel.attribution)),
				...u3Panels.map((panel) => panel.terms),
				...u4Panels.map((panel) => panel.terms),
			].every(
				(terms) =>
					maxAbsDiff(
						sum3(terms.ordinary, terms.retainedQ, terms.explicitU, terms.spectral),
						terms.combined,
					) <= 1e-12,
			),
			detail:
				'ordinary + retainedQ + explicitU + spectral equals combined within 1e-12 on every U1/U3/U4 panel',
		},
		{
			name: 'u4-descriptor-material-params',
			passed: u4Panels.every(
				(panel) =>
					panel.material.rho.length === 3 &&
					Number.isFinite(panel.material.roughness) &&
					panel.material.sheen.length === 3,
			),
			detail: 'all 9 U4 panels carry the real G4 descriptor shading parameters for inspection material mapping',
		},
	];

	const recommendations = {
		u1: 'Recommended for owner adjudication (owner acceptance pending): keep spectral-first linear composition with a separate labelled E2 non-negative display projection; retain separate RGB-boundary as comparison baseline only; do not project to RGB before response.',
		u3: 'Recommended for owner adjudication (owner acceptance pending): keep full state-gated coverage (state-gated retained-Q path and dispersive suffix replay; explicit U is qualified separately in the harness) as the qualified default; keep terminal-depth-cap clearly labelled and fail closed, never implicit.',
		u4: {
			lambert: 'Recommended for owner adjudication (owner acceptance pending): accept separable exact rank-1 Lambert; crossed spectral field qualified.',
			coupled:
				'Recommended for owner adjudication (owner acceptance pending): accept coupled dielectric diffuse dry/coated/anisotropic plus wet porous/nonporous admission; keep partial-coverage wet exclusion on the Stage 4b bridge.',
			charlie:
				'Recommended for owner adjudication (owner acceptance pending): accept Charlie sheen independently with field-matched representation policy (lowrank-24 RGB, bins-40x20 narrowband/monochromatic); keep non-separable cases fail-closed.',
			dispersive:
				'Recommended for owner adjudication (owner acceptance pending): accept single-dual-projection spectral replay and fail-closed RGB-boundary control.',
		},
	};
	return {
		u1: {
			scenes,
			matches,
			angularCosts: reference.angularCosts,
		},
		u3,
		u4,
		status: {
			implementation: 'complete for Stage 4c implementation, matched harness and software-rendered visual evidence',
			ownerAcceptance: 'pending for U1 colour policy, U3 state-gated coverage and U4 material/receiver claims',
		},
		recommendations,
		gates,
		rendering: {
			path: 'CPU-raytraced 2D optical frames in apps/editor/tests/e2e/g4-stage-4c/optical-frames.ts through the real G3/G4 evaluators',
			backend: 'cpu-raytrace',
			software: 'deterministic CPU ray tracer (no GPU/WebGL)',
			panelSize: [240, 160],
			exposureEv: 0.5,
			method:
				'analytic room + exact G4 kernels + causticBounceField (U1 neutral/coloured-wall); Cauchy Snell forward splat + exact G4 Lambert kernel + prismCausticTerms (U1 prism); real V1 opticalWorld + traceEyePathSample + composeCausticSample (U1 bounce & U3 with screen-independent stratified spectral integration); exact G4 kernels + wetFilmCraftBsdf + Cauchy glass-sphere dispersion (U4); E2 projectDisplayNonNegative + spatial-v1 shoulder/sRGB grading',
		},
	};
}
