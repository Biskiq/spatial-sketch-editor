/**
 * The candidate's drawn body.
 *
 * A proposal is shown as the object's own shape at the captured pose, so both
 * readings present what acceptance will install instead of a label beside an
 * unchanged object. A placement candidate has no accepted entity yet, so it uses
 * the admitted native definition's dimensions. Approved models can show a
 * footprint-based proxy; models without confirmed bounds stay hidden.
 */

import type { SceneEntity } from '@portfolio/project-model/scene';
import { componentForm, type SceneAssemblyEntity } from '@portfolio/project-model/scene-planning';
import type { StageGhostMesh } from '$lib/authoring/stage/stage-adapter-host';
import {
	NATIVE_PLACEMENT_DIMENSIONS,
	type NativePlacementPrimitive,
} from '../../scene/object-definition-policy';

import type { SceneCandidate } from './placement';

export type CandidateGhostOptions = {
	/** Only admitted creator or verified catalogue metadata may supply a proxy extent. */
	readonly modelFootprint?: { readonly width: number; readonly depth: number } | null;
	/** Approved model-local contact used to seat its proxy on the floor. */
	readonly modelContactMinY?: number | null;
	readonly treatment?: StageGhostMesh['treatment'];
};

function primitiveShape(primitive: NativePlacementPrimitive): StageGhostMesh['shape'] {
	switch (primitive) {
		case 'box': {
			const dimensions = NATIVE_PLACEMENT_DIMENSIONS.box;
			return { kind: 'box', size: [dimensions.width, dimensions.height, dimensions.depth] };
		}
		case 'cylinder': {
			const dimensions = NATIVE_PLACEMENT_DIMENSIONS.cylinder;
			return { kind: 'cylinder', radius: dimensions.radius, height: dimensions.height };
		}
		case 'sphere':
			return { kind: 'sphere', radius: NATIVE_PLACEMENT_DIMENSIONS.sphere.radius };
	}
}

/**
 * Every body one candidate would install.
 *
 * A saved assembly is a set of authored parts, not one stand-in primitive, so
 * its preview draws each part at the exact world pose the compound planner will
 * install. Every other candidate remains the single ghost `candidateGhost` owns.
 */
export function candidateGhosts(
	entity: SceneEntity | null,
	candidate: SceneCandidate,
	options: CandidateGhostOptions = {},
): readonly StageGhostMesh[] {
	if (candidate.kind === 'place' && candidate.components !== undefined) {
		const root: SceneAssemblyEntity = {
			kind: 'assembly',
			id: 'scene-candidate-assembly',
			name: 'Candidate assembly',
			position: [...candidate.position],
			rotation: [...candidate.rotation],
			definitionId: 'scene-candidate-definition',
			definitionRevision: 'scene-candidate-revision',
		};
		const treatment = options.treatment ?? 'subject';
		return candidate.components.map((component, index) => {
			const form = componentForm(root, component);
			return {
				id: `scene-candidate-part:${index}`,
				center: [...form.position],
				yaw: form.rotation[1],
				rotation: [...form.rotation],
				treatment,
				shape: { kind: 'form', form: form.form },
			};
		});
	}
	const ghost = candidateGhost(entity, candidate, options);
	return ghost === null ? [] : [ghost];
}

export function candidateGhost(
	entity: SceneEntity | null,
	candidate: SceneCandidate,
	options: CandidateGhostOptions = {},
): StageGhostMesh | null {
	let treatment = options.treatment ?? 'subject';
	let center: SceneCandidate['position'] = candidate.position;
	const shape: StageGhostMesh['shape'] | null = (() => {
		if (candidate.kind === 'place') {
			// A My Objects insertion previews the item's own authored body, never
			// a stand-in primitive: what the creator sees is what acceptance writes.
			if (candidate.form !== undefined) return { kind: 'form', form: candidate.form };
			if (candidate.primitive !== null) return primitiveShape(candidate.primitive);
			if (candidate.footprint === undefined) return null;
			treatment = options.treatment ?? 'proxy';
			const scale = candidate.scale;
			const contactMinY = candidate.modelContactMinY ?? options.modelContactMinY ?? 0;
			center = [
				candidate.position[0],
				candidate.position[1] + scale * (contactMinY + 0.5),
				candidate.position[2],
			];
			return {
				kind: 'box',
				size: [candidate.footprint.width * scale, scale, candidate.footprint.depth * scale],
			};
		}
		if (entity === null) return null;
		if (entity.kind === 'form') return { kind: 'form', form: candidate.form ?? entity.form };
		if (entity.kind === 'model') {
			const footprint = options.modelFootprint ?? candidate.footprint;
			if (footprint === undefined || footprint === null) return null;
			const scale = candidate.scale;
			const contactMinY = candidate.modelContactMinY ?? options.modelContactMinY ?? 0;
			treatment = options.treatment ?? 'proxy';
			center = [
				candidate.position[0],
				candidate.position[1] + scale * (contactMinY + 0.5),
				candidate.position[2],
			];
			return { kind: 'box', size: [footprint.width * scale, scale, footprint.depth * scale] };
		}
		if (entity.kind !== 'primitive') return null;
		// Every candidate carries the effective scale, including Move and Turn
		// after a prior Size. Preview the body acceptance will install.
		const scale = candidate.scale;
		switch (entity.primitive) {
			case 'box':
				return {
					kind: 'box',
					size: [
						entity.dimensions.width * scale,
						entity.dimensions.height * scale,
						entity.dimensions.depth * scale,
					],
				};
			case 'plane':
				// The drawn plane has no thickness; a hair of depth keeps the ghost
				// visible from the side without implying a solid object.
				return {
					kind: 'box',
					size: [entity.dimensions.width * scale, entity.dimensions.height * scale, 0.01],
				};
			case 'cylinder':
				return {
					kind: 'cylinder',
					radius: entity.dimensions.radius * scale,
					height: entity.dimensions.height * scale,
				};
			case 'sphere':
				return { kind: 'sphere', radius: entity.dimensions.radius * scale };
		}
		return null;
	})();
	if (shape === null) return null;
	return {
		id: 'scene-candidate',
		center: [...center],
		yaw: candidate.rotation[1],
		treatment,
		shape,
	};
}
