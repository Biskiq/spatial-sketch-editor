/**
 * Pure binding: turn effective Finish inputs plus target facts into a sampling
 * plan for a real draw, or into target diagnostics.
 *
 * Binding never changes an authored value and never applies a Treatment. It
 * answers one question: for this target, which native UV set and which affine
 * transform actually samples each bound image? A mapping that cannot be
 * satisfied is refused with a code, a path, the role and the target key.
 */
import { dedupeMaterialIssues, sortMaterialIssues, type MaterialIssue } from './issues';
import {
	familyAdmitsRepresentation,
	familyBindsMaterialFrame,
	familyMapRoles,
	familyRequiredMapRoles,
	materialFamily,
} from './family';
import { boundInputsMaps } from './types';
import { composeMetricAlignment, type MetricAlignment } from './alignment';
import { materialMetricRepeat } from './recipe';
import {
	intersectTargetAvailability,
	targetHasDraws,
	type AvailabilityIntersection,
} from './target';
import type {
	BindingTarget,
	BoundFinish,
	FinishBinding,
	FinishResolution,
	MapRole,
	SamplingEntry,
	TargetFacts,
} from './types';

const IDENTITY_REPEAT: readonly [number, number] = [1, 1];
const ZERO_OFFSET: readonly [number, number] = [0, 0];

function thisFamilyRequiredAction(role: MapRole): string {
	return role === 'color'
		? 'Bind an RGBA base-colour image: a cutout needs its alpha carrier.'
		: 'Bind the map this family requires.';
}

function issue(
	code: MaterialIssue['code'],
	path: string,
	action: string,
	role: MapRole | undefined,
	target: string | undefined,
): MaterialIssue {
	return {
		code,
		path,
		...(role === undefined ? {} : { role }),
		...(target === undefined ? {} : { target }),
		action,
	};
}

function samplingFor(
	role: MapRole,
	binding: {
		readonly image: { readonly hash: string; readonly source: unknown } | null;
		readonly mapping: import('./types').Mapping;
		readonly convention?: '+Y' | '-Y';
		readonly component?: import('./types').ScalarComponent;
		readonly invert?: boolean;
	},
	facts: TargetFacts,
	subject: string,
	issues: MaterialIssue[],
	alignment?: MetricAlignment,
): SamplingEntry | null {
	if (binding.image === null) return null;
	const mapping = binding.mapping;
	if (mapping.kind === 'uv') {
		return {
			role,
			image: binding.image as SamplingEntry['image'],
			uvSet: mapping.set,
			// An explicit glTF UV binding uses the authored upper-left origin. The
			// sampling graph reads row `v`; no storage-row flip is applied.
			origin: 'gltf',
			basis: 'identity',
			repeat: [mapping.repeat[0], mapping.repeat[1]],
			rotation: mapping.rotation,
			offset: [mapping.offset[0], mapping.offset[1]],
			...(binding.convention === undefined ? {} : { convention: binding.convention }),
			...(binding.component === undefined ? {} : { component: binding.component }),
			...(binding.invert === undefined ? {} : { invert: binding.invert }),
		};
	}
	if (mapping.kind === 'surface' && facts.metricBasis === undefined) {
		issues.push(
			issue(
				'mapping-requires-metric-basis',
				`$.maps.${role}.mapping`,
				'Use target or uv mapping for this target, or supply a metric basis.',
				role,
				subject,
			),
		);
		return null;
	}
	const metric = mapping.metric;
	const basis = facts.metricBasis;
	// `repeat` multiplies the target's native UVs. A metre chart has one UV unit
	// per metre, so its multiplier is `1 / tileMeters`; a normalized chart has
	// one UV unit per whole surface, so its basis states the surface metres.
	// Using the surface span here would multiply the surface in twice on a metre
	// chart (3.2 m × (3.2 / 0.8) = 12.8 tiles instead of 4).
	const repeat =
		basis === undefined ? IDENTITY_REPEAT : materialMetricRepeat(basis.uvMeters, metric.tileMeters);
	const rotation = basis === undefined ? 0 : metric.rotation;
	const offset = basis === undefined ? ZERO_OFFSET : metric.offset;
	// Assignment-local Align composes into the same affine the renderer already
	// evaluates: the surface's canonical metre chart is moved before the role
	// map's own repeat, pivot, rotation, offset and wrapping.
	const composed =
		alignment === undefined
			? {
					repeat: [repeat[0], repeat[1]] as [number, number],
					rotation,
					offset: [offset[0], offset[1]] as [number, number],
				}
			: composeMetricAlignment({ repeat, rotation, offset }, alignment);
	return {
		role,
		image: binding.image as SamplingEntry['image'],
		uvSet: 0,
		// Native geometry and a legacy target remap preserve the established
		// TextureLoader convention, so the sample boundary reads row `1−v`.
		origin: 'legacy',
		basis: basis === undefined ? 'identity' : 'metric',
		repeat: [composed.repeat[0], composed.repeat[1]],
		rotation: composed.rotation,
		offset: [composed.offset[0], composed.offset[1]],
		...(binding.convention === undefined ? {} : { convention: binding.convention }),
		...(binding.component === undefined ? {} : { component: binding.component }),
		...(binding.invert === undefined ? {} : { invert: binding.invert }),
	};
}

function qualifySamples(
	samples: readonly SamplingEntry[],
	facts: TargetFacts,
	subject: string,
): MaterialIssue[] {
	const issues: MaterialIssue[] = [];
	for (const draw of facts.draws) {
		for (const sample of samples) {
			const target = `${subject}#${draw.drawKey}`;
			if (!draw.uvSets.includes(sample.uvSet)) {
				issues.push(
					issue(
						'missing-uv',
						`$.maps.${sample.role}.mapping`,
						`Provide UV${sample.uvSet} on this draw or choose a mapping it supports.`,
						sample.role,
						target,
					),
				);
				continue;
			}
			if (sample.role === 'normal' && !draw.normalFrameSets.includes(sample.uvSet)) {
				issues.push(
					issue(
						'missing-normal-frame',
						`$.maps.${sample.role}.mapping`,
						'Provide a non-singular UV frame on this draw or remove the normal map.',
						sample.role,
						target,
					),
				);
			}
		}
	}
	return issues;
}

/**
 * Bind one Finish to one target.
 *
 * `bound` is null whenever the Finish cannot be drawn correctly on that target;
 * `inputs` is still returned so inspection can show the authored values and the
 * corrective actions.
 */
function checkFrameAndAlignment(
	inputs: NonNullable<FinishResolution['inputs']>,
	target: BindingTarget,
	facts: TargetFacts,
	issues: MaterialIssue[],
): boolean {
	const procedural = familyBindsMaterialFrame(materialFamily(inputs.profile));
	if (target.alignment !== undefined && procedural) {
		issues.push(
			issue(
				'mapping-requires-metric-basis',
				'$.alignment',
				`P4 Align applies to admitted 2D maps only; use a 3D material frame for ${inputs.profile}.`,
				undefined,
				target.subject,
			),
		);
		return false;
	}
	if (procedural && facts.representation === 'imported') {
		// An imported model's draws are node-local with no metric, construction or
		// shared-stock correspondence; 3D stock coordinates would be incoherent
		// across its meshes. Refuse rather than render a masquerading grain.
		issues.push(
			issue(
				'unsupported-representation',
				'$.target.representation',
				`${inputs.profile} needs native geometry; assign it to a primitive, Form or Layout surface.`,
				undefined,
				target.subject,
			),
		);
		return false;
	}
	if (target.materialFrame !== undefined && !procedural) {
		issues.push(
			issue(
				'material-frame-unsupported-family',
				'$.materialFrame',
				'3D material frames are only admitted on craft material families.',
				undefined,
				target.subject,
			),
		);
		return false;
	}
	if (target.alignment !== undefined && facts.metricBasis === undefined) {
		issues.push(
			issue(
				'mapping-requires-metric-basis',
				'$.alignment',
				'Assignment Align needs a certified metric chart; use the shared Finish unaligned here.',
				undefined,
				target.subject,
			),
		);
		return false;
	}
	return true;
}

export function bindFinish(resolution: FinishResolution, target: BindingTarget): FinishBinding {
	const issues: MaterialIssue[] = [...resolution.issues];
	const inputs = resolution.inputs;
	if (inputs === null) {
		return { inputs: null, bound: null, issues: sortMaterialIssues(issues) };
	}
	const facts = target.facts;
	if (facts === null) {
		issues.push(
			issue(
				'target-pending',
				'$.target',
				'Derive target facts for the exact geometry revision, then requalify.',
				undefined,
				target.subject,
			),
		);
		return { inputs, bound: null, issues: sortMaterialIssues(issues) };
	}
	if (
		target.expectedGeometryRevision !== undefined &&
		target.expectedGeometryRevision !== facts.geometryRevision
	) {
		issues.push(
			issue(
				'stale-target-facts',
				'$.target.geometryRevision',
				`Recompute target facts for revision ${target.expectedGeometryRevision}.`,
				undefined,
				`${target.subject}@${facts.geometryRevision}`,
			),
		);
		return { inputs, bound: null, issues: sortMaterialIssues(issues) };
	}
	// A host that could not read or represent the approved bytes reports a
	// terminal reason. Lesson from #453: a drawable mesh whose qualification never
	// arrives must not look like a pending target forever; give the creator a
	// reason now and a working fallback action.
	if (facts.analysis === 'unsupported' || facts.analysis === 'failed') {
		const code = facts.analysis === 'unsupported' ? 'unsupported-target' : 'target-analysis-failed';
		issues.push(
			issue(
				code,
				'$.target',
				facts.analysisReason ??
					(facts.analysis === 'unsupported'
						? 'This target cannot sample the Finish.'
						: 'This target could not be qualified.'),
				undefined,
				target.subject,
			),
		);
		return { inputs, bound: null, issues: sortMaterialIssues(issues) };
	}
	if (!targetHasDraws(facts)) {
		issues.push(
			issue(
				'target-pending',
				'$.target.draws',
				'Derive target facts with at least one active draw, then requalify.',
				undefined,
				target.subject,
			),
		);
		return { inputs, bound: null, issues: sortMaterialIssues(issues) };
	}
	const invalidDraws = facts.draws.filter((draw) => draw.invalidGeometry);
	if (invalidDraws.length > 0) {
		for (const draw of invalidDraws) {
			issues.push(
				issue(
					'invalid-target-geometry',
					'$.target.draws',
					'Repair the malformed indices, groups or position array, then requalify.',
					undefined,
					`${target.subject}#${draw.drawKey}`,
				),
			);
		}
		return { inputs, bound: null, issues: sortMaterialIssues(issues) };
	}

	if (!checkFrameAndAlignment(inputs, target, facts, issues)) {
		return { inputs, bound: null, issues: sortMaterialIssues(issues) };
	}
	// The family decides what this target must support before any sample is
	// built: a wrong variant is refused with its own reason and never silently
	// degraded into an opaque look.
	const family = materialFamily(inputs.profile);
	if (family === null) {
		issues.push(
			issue(
				'unknown-profile',
				'$.profile',
				'Use an admitted material family.',
				undefined,
				target.subject,
			),
		);
		return { inputs, bound: null, issues: sortMaterialIssues(issues) };
	}
	if (!familyAdmitsRepresentation(family, facts.representation ?? 'native')) {
		issues.push(
			issue(
				'unsupported-representation',
				'$.target.representation',
				'Use an opaque Finish on an imported model; this family needs a native surface.',
				undefined,
				target.subject,
			),
		);
		return { inputs, bound: null, issues: sortMaterialIssues(issues) };
	}
	const maps = boundInputsMaps(inputs);
	const required = familyRequiredMapRoles(family);
	for (const role of required) {
		const binding = maps?.[role];
		if (binding === undefined || binding.image === null) {
			issues.push(
				issue(
					'missing-required-map',
					`$.maps.${role}`,
					thisFamilyRequiredAction(role),
					role,
					target.subject,
				),
			);
		}
	}
	// A cutout's coverage *is* the carrier's alpha, so the colour image must be
	// one that actually stores alpha. This is checked only against a verified
	// channel fact: an image whose bytes this build has not inspected keeps its
	// existing route and is refused (if at all) by its own draw-time verification,
	// never guessed to be RGB-only. The approved RGBA carrier is four channels;
	// a grey + alpha (2) or palette-with-alpha image is still not that carrier.
	if (family === 'cutout') {
		const carrier = maps?.color?.image ?? null;
		if (carrier !== null && carrier.channels !== undefined && carrier.channels < 4) {
			issues.push(
				issue(
					'carrier-without-alpha',
					'$.maps.color.image',
					thisFamilyRequiredAction('color'),
					'color',
					target.subject,
				),
			);
		}
	}
	if (issues.length > 0) {
		return { inputs, bound: null, issues: sortMaterialIssues(issues) };
	}
	const samples: SamplingEntry[] = [];
	for (const role of familyMapRoles(family)) {
		const binding = maps?.[role];
		if (binding === undefined) continue;
		const sample = samplingFor(role, binding, facts, target.subject, issues, target.alignment);
		if (sample !== null) samples.push(sample);
	}
	issues.push(...qualifySamples(samples, facts, target.subject));
	if (issues.length > 0) {
		return { inputs, bound: null, issues: sortMaterialIssues(issues) };
	}
	const bound: BoundFinish = {
		subject: target.subject,
		geometryRevision: facts.geometryRevision,
		profile: inputs.profile,
		samples,
		draws: facts.draws.map((draw) => draw.drawKey),
	};
	return { inputs, bound, issues: [] };
}

export type TargetQualification = {
	readonly subject: string;
	readonly issues: readonly MaterialIssue[];
};

export type AcrossTargetsQualification = {
	readonly inputs: FinishResolution['inputs'];
	/** The intersection across every affected target and draw. */
	readonly common: AvailabilityIntersection;
	readonly issues: readonly MaterialIssue[];
	readonly perTarget: readonly TargetQualification[];
};

/**
 * The acceptance reading for a shared Finish: qualify every affected target,
 * from an unused Finish up to a native Form plus an imported mesh.
 *
 * A Finish with no targets is authorable and reports no issue; it simply has no
 * draw yet. A target whose analysis is missing reports `target-pending`.
 */
export function qualifyAcrossTargets(
	resolution: FinishResolution,
	targets: readonly BindingTarget[],
): AcrossTargetsQualification {
	const issues: MaterialIssue[] = [...resolution.issues];
	const perTarget: TargetQualification[] = [];
	for (const target of targets) {
		const binding = bindFinish(resolution, target);
		perTarget.push({ subject: target.subject, issues: binding.issues });
		issues.push(...binding.issues);
	}
	const facts = targets
		.map((target) => target.facts)
		.filter((value): value is TargetFacts => value !== null);
	return {
		inputs: resolution.inputs,
		common: intersectTargetAvailability(facts),
		issues: dedupeMaterialIssues(issues),
		perTarget,
	};
}
