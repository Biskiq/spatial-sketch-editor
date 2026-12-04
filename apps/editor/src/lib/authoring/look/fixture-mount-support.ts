/**
 * T2 P8 — the fixture mount witness as the Stage can measure it.
 *
 * This module only **builds evidence**. The one support predicate is
 * `qualifySceneFixtureMount` in `@portfolio/project-model/scene-planning`, and
 * preview, acceptance and wall-fixture duplication all call it. Nothing here
 * certifies, relaxes a tolerance or writes a project.
 *
 * The evidence is built from the accepted snapshots the Stage already exposes:
 * the compiled surface stage (`CompiledLayoutGeometry`) for horizontal hosts and
 * the emitted Room/standalone Wall mesh for a wall side. The mount frame and
 * footprint come from the same `layout-core` authorities the predicate reads,
 * so the shown pose and the verdict cannot disagree.
 *
 * A wall fixture is not requalified yet (E17/P7), so a pointer cannot name a
 * wall host: the pointer path refuses instead of guessing one. The generic
 * wall path (`wallFixtureMountWitness`) takes an explicit accepted host; the
 * shared predicate's tests and wall-fixture duplication use it.
 */
import {
	MOUNT_CERTIFICATION,
	type CompiledLayoutGeometry,
	type MountBody,
	type MountFootprint,
	type MountFrame,
	type MountVec3,
	mountSurfaceFacets,
	overheadHostFacets,
	overheadMountFrame,
	wallSideMountFrame,
} from '@portfolio/layout-core/geometry';
import {
	qualifySceneFixtureMount,
	resolveSceneOverheadSupportOnGeometry,
	shiftWallFixtureMount,
	type SceneFixtureMountRevisions,
	type SceneFixtureMountWitness,
} from '@portfolio/project-model/scene-planning';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import type { StageAdapterContext } from '$lib/authoring/stage/stage-adapter-host';
import type { IndexedWallMesh } from '$lib/layout/wall-mesh-types';
import { wallSideMountFacets } from '$lib/layout/wall-mount-facets';
import type { ArmedFixtureMount } from '../adapters/scene/group-copy-arm';
import type {
	GroupCopyMountEvidence,
	GroupCopyPointer,
} from '../adapters/scene/group-copy-contract';

/** The accepted snapshot facts a ceiling mount is derived from. */
export type FixtureMountSnapshot = {
	readonly sourceContentId: string;
	readonly revisionId: string;
	readonly geometry: CompiledLayoutGeometry;
};

function refuse(code: string, message: string): GroupCopyMountEvidence {
	return { kind: 'refused', code, message };
}

function rotateOutline(outline: readonly (readonly [number, number])[], yaw: number): LayoutVec2[] {
	if (!Number.isFinite(yaw) || Math.abs(yaw) <= 1e-12) {
		return outline.map(([u, v]): LayoutVec2 => [u, v]);
	}
	const cosine = Math.cos(yaw);
	const sine = Math.sin(yaw);
	return outline.map(([u, v]): LayoutVec2 => [u * cosine - v * sine, u * sine + v * cosine]);
}

/**
 * The fixture body's own world X/Z footprint.
 *
 * The measured contact stays in the frame's in-plane axes; a body is never
 * projected into that plane. Its own plan rectangle is width × depth about
 * the frame's two horizontal axes — the signed tangent and the outward face
 * normal on a Wall, the tangent and the lid's in-plane partner overhead —
 * turned by the fixture's own yaw. So a Wall contact keeps its chainage ×
 * height meaning while its body keeps a real plan, and an overhead body
 * turns with the fixture rather than with the host's triangulation.
 */
function bodyFootprint(
	frame: MountFrame,
	facts: ArmedFixtureMount,
	yaw: number,
): readonly LayoutVec2[] {
	const partner: MountVec3 = frame.basis === 'wall' ? frame.normal : frame.up;
	const halfWidth = facts.footprint.width / 2;
	const halfDepth = facts.footprint.depth / 2;
	const outline = rotateOutline(
		[
			[-halfWidth, -halfDepth],
			[halfWidth, -halfDepth],
			[halfWidth, halfDepth],
			[-halfWidth, halfDepth],
		],
		yaw,
	);
	return outline.map(
		([u, v]): LayoutVec2 => [
			frame.origin[0] + frame.tangent[0] * u + partner[0] * v,
			frame.origin[2] + frame.tangent[2] * u + partner[2] * v,
		],
	);
}

/**
 * The ceiling fixture's witness: nearest overhead host, its facets, the
 * canopy footprint and the body's descent below the canopy.
 *
 * The support comes from the same `queryOverheadSupports` read project-model's
 * `resolveSceneOverheadSupportOnGeometry` uses; the host facets come from the
 * one C4 read `overheadHostFacets`. Their elevations must agree, or the
 * evidence is refused instead of choosing one over the other.
 */
export function ceilingFixtureMountWitness(input: {
	readonly facts: ArmedFixtureMount;
	readonly snapshot: FixtureMountSnapshot;
	readonly point: MountVec3;
	readonly yaw?: number;
}): GroupCopyMountEvidence {
	const { facts, snapshot, point } = input;
	if (facts.mount !== 'ceiling') {
		return refuse('unsupported-surface', 'This fixture does not hang from a ceiling.');
	}
	const geometry = snapshot.geometry;
	const generationId = `scene-support@${snapshot.sourceContentId}`;
	const aboveElevation = point[1] - MOUNT_CERTIFICATION.depthMeters;
	const support = resolveSceneOverheadSupportOnGeometry({
		geometry,
		generationId,
		point: [point[0], point[2]],
		aboveElevation,
	});
	if (support.kind !== 'resolved') {
		return refuse(
			support.code === 'no-overhead-support' ? 'no-overhead-host' : support.code,
			support.message,
		);
	}
	const host = overheadHostFacets(geometry, {
		generationId,
		x: point[0],
		z: point[2],
		aboveElevation,
	});
	if (host.kind !== 'facets') {
		return refuse(
			host.kind === 'none' ? 'no-overhead-host' : `overhead-${host.kind}`,
			host.kind === 'none' ? 'Nothing overhead hosts this fixture at that point.' : host.message,
		);
	}
	const nearest = host.facets[0];
	if (
		nearest === undefined ||
		Math.abs(host.elevation - support.support.elevation) > MOUNT_CERTIFICATION.arithmeticMeters
	) {
		return refuse(
			'overhead-host-disagrees',
			'The overhead host and its support resolved to different elevations.',
		);
	}
	const frame = overheadMountFrame(nearest, [point[0], host.elevation, point[2]]);
	if (frame === null) {
		return refuse('degenerate-host', `The host "${nearest.surface}" has no usable facet.`);
	}
	const yaw = input.yaw ?? 0;
	const footprint: MountFootprint = {
		// The measured canopy contact on the lid is turned by the fixture's yaw.
		outline: rotateOutline(facts.footprint.outline, yaw),
	};
	const body: MountBody = {
		footprint: bodyFootprint(frame, facts, yaw),
		minY: frame.origin[1] + facts.body.minY,
		maxY: frame.origin[1] + facts.body.maxY,
	};
	const witness: SceneFixtureMountWitness = {
		fixtureId: facts.id,
		basis: 'overhead',
		surface: frame.surface,
		frame,
		footprint,
		body,
		facets: host.facets,
		levels: mountSurfaceFacets(geometry),
		contactMinY: facts.body.minY,
		support: {
			kind: 'overhead',
			orderKey: support.support.orderKey,
			generationId: support.generationId,
			elevation: support.support.elevation,
		},
		revisions: {
			sourceContentId: snapshot.sourceContentId,
			revisionId: snapshot.revisionId,
			layoutGenerationId: geometry.surfaceRevision ?? 'surface-stage',
			supportGenerationId: support.generationId,
		},
	};
	const qualified = qualifySceneFixtureMount(witness);
	if (qualified.kind === 'refused') {
		return { kind: 'refused', code: qualified.code, message: qualified.message };
	}
	return { kind: 'witness', witness };
}

/**
 * One accepted wall host, named by the Stage's own compiled and emitted facts.
 *
 * A wall fixture is not requalified yet, so no pointer can name this host. It
 * is the explicit input the shared predicate's tests and wall duplication
 * use: the compiled Wall (samples and thickness), the emitted Wall mesh and
 * the same accepted Level geometry the body must clear.
 */
export type WallMountHost = {
	readonly roomId: string;
	readonly wallId: string;
	readonly side: 'left' | 'right';
	readonly floorElevation: number;
	readonly wall: Parameters<typeof wallSideMountFrame>[0];
	readonly mesh: IndexedWallMesh;
	readonly levels: CompiledLayoutGeometry;
};

/**
 * The wall fixture's witness from an explicitly accepted host.
 *
 * Every facet comes from the emitted mesh; the frame comes from the compiled
 * Wall's own side, point and tangent. No approximate Wall or Opening is
 * reconstructed here, and no wall fixture reaches this path until its
 * requalification record ships (E17).
 */
export function wallFixtureMountWitness(input: {
	readonly facts: ArmedFixtureMount;
	readonly host: WallMountHost;
	readonly point: MountVec3;
	/** The fixture's own turn about world up; the contact keeps its face axes. */
	readonly yaw?: number;
	readonly revisions: Pick<SceneFixtureMountRevisions, 'sourceContentId' | 'revisionId'> & {
		readonly layoutGenerationId?: string;
		readonly supportGenerationId: string;
	};
}): GroupCopyMountEvidence {
	const { facts, host, point } = input;
	if (facts.mount !== 'wall') {
		return refuse('unsupported-surface', 'This fixture does not rest on a wall.');
	}
	const facets = wallSideMountFacets(host.mesh, {
		roomId: host.roomId,
		wallId: host.wallId,
		side: host.side,
	});
	if (facets.length === 0) {
		return refuse(
			'host-does-not-cover',
			`The emitted Wall "${host.wallId}" has no exposed ${host.side} face to mount on.`,
		);
	}
	const frame = wallSideMountFrame(host.wall, host.floorElevation, {
		side: host.side,
		point,
	});
	if (frame.kind === 'refused') {
		return refuse(frame.code, frame.message);
	}
	const footprint: MountFootprint = {
		// A Wall contact is chainage × height on the face, so the fixture's yaw
		// does not turn it: the upright face rectangle is the contact.
		outline: facts.footprint.outline.map(([u, v]): LayoutVec2 => [u, v]),
	};
	const body: MountBody = {
		// The body keeps its own plan footprint about the face's tangent and
		// outward axes, so clearance never reads contact geometry as an extent.
		footprint: bodyFootprint(frame.frame, facts, input.yaw ?? 0),
		minY: frame.frame.origin[1] + facts.body.minY,
		maxY: frame.frame.origin[1] + facts.body.maxY,
	};
	const witness: SceneFixtureMountWitness = {
		fixtureId: facts.id,
		basis: 'wall',
		surface: frame.frame.surface,
		frame: frame.frame,
		footprint,
		body,
		facets,
		levels: mountSurfaceFacets(host.levels),
		contactMinY: facts.body.minY,
		support: null,
		revisions: {
			sourceContentId: input.revisions.sourceContentId,
			revisionId: input.revisions.revisionId,
			layoutGenerationId: input.revisions.layoutGenerationId ?? 'surface-stage',
			supportGenerationId: input.revisions.supportGenerationId,
		},
	};
	const qualified = qualifySceneFixtureMount(witness);
	if (qualified.kind === 'refused') {
		return { kind: 'refused', code: qualified.code, message: qualified.message };
	}
	return { kind: 'witness', witness };
}

/** The Stage's evidence for one armed fixture at the pointer. */
export function fixtureMountEvidenceAtPointer(input: {
	readonly fixture: ArmedFixtureMount;
	readonly pointer: GroupCopyPointer;
	readonly context: StageAdapterContext;
}): GroupCopyMountEvidence {
	const { fixture, pointer, context } = input;
	const snapshot: FixtureMountSnapshot = {
		sourceContentId: context.snapshot.sourceContentId,
		revisionId: context.snapshot.acceptedRevision.revisionId,
		geometry: context.snapshot.domain.geometry,
	};
	if (fixture.mount === 'ceiling') {
		return ceilingFixtureMountWitness({
			facts: fixture,
			snapshot,
			point: pointer.point,
		});
	}
	// No wall fixture is requalified, so a pointer names no accepted wall host.
	return refuse(
		'unsupported-surface',
		'No wall fixture is requalified yet; a wall mount needs its requalification record (E17).',
	);
}

/** Duplicate a wall fixture +0.5 m along the signed wall tangent. */
export function duplicateWallFixtureMount(
	witness: SceneFixtureMountWitness,
): GroupCopyMountEvidence {
	const shifted = shiftWallFixtureMount(witness, 0.5);
	if (shifted.kind === 'refused') {
		return { kind: 'refused', code: shifted.code, message: shifted.message };
	}
	const qualified = qualifySceneFixtureMount(shifted.witness);
	if (qualified.kind === 'refused') {
		return { kind: 'refused', code: qualified.code, message: qualified.message };
	}
	return { kind: 'witness', witness: shifted.witness };
}
