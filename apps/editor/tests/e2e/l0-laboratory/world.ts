/**
 * L0 · the evaluated world of an admitted envelope, through production code.
 *
 * The Layout shell is compiled by the one runtime-safe Layout compiler and built
 * by the same Room, Wall, Object and Region representations the Stage and the
 * visitor mount. LF5's own `snapshotSurfaces` then gathers the world-space
 * triangles after transforms and participant filtering. There is no second scene
 * resolver: anything those representations do not build is listed as unsupported.
 */
import { Group, type Mesh, type MeshStandardMaterial } from 'three';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import { createRoomRepresentation } from '$lib/render/layout-room-representation';
import { createWallRepresentation } from '$lib/render/layout-wall-representation';
import { createObjectRepresentation } from '$lib/render/layout-object-representation';
import { createRegionRepresentation } from '$lib/render/layout-region-representation';
import { createGeometryStore } from '$lib/render/resources/geometry-store';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { HIT_BLACK, HIT_UNSHADED, SOURCE_STRIDE, snapshotSurfaces, type SurfaceGeometry } from '$lib/render/skylight/surface-meshes';

/** Declared errors in how the world is placed; `none` is the qualified path. */
export type WorldFault = 'none' | 'z-up' | 'centimetres';

export type Participant = {
	readonly index: number;
	readonly name: string;
	readonly material: { readonly type: string; readonly color: readonly [number, number, number]; readonly side: number };
	/** Receiving sides LF5 charts on this participant (1 front, -1 back). */
	readonly sides: readonly (1 | -1)[];
	readonly coverage: 'opaque' | 'uncertain-bounds' | 'unshaded';
};

export type EvaluatedWorld = {
	readonly root: Group;
	readonly snapshot: SurfaceGeometry;
	/** Per snapshot triangle: the index into `participants`. */
	readonly owners: Int32Array;
	readonly participants: readonly Participant[];
	readonly unsupported: readonly string[];
	readonly substitutions: readonly string[];
	readonly fault: WorldFault;
};

export async function evaluateWorld(envelope: ProjectEnvelope, fault: WorldFault = 'none'): Promise<EvaluatedWorld> {
	const geometry = compileWallFirstLayoutGeometry(envelope.units.layout.data).geometry;
	const materials = createMaterialStore();
	const shell = new Group();
	shell.name = 'L0LayoutShell';
	const representations = [
		createRoomRepresentation(materials),
		createWallRepresentation(materials),
		createObjectRepresentation(materials, createGeometryStore()),
		createRegionRepresentation(materials),
	];
	for (const representation of representations) {
		representation.update(geometry);
		shell.add(representation.object3d);
	}
	const root = new Group();
	root.name = 'L0World';
	root.add(shell);
	if (fault === 'z-up') shell.rotation.x = -Math.PI / 2;
	if (fault === 'centimetres') shell.scale.setScalar(100);
	const snapshot = await snapshotSurfaces([root], new AbortController().signal);
	if (snapshot === null) throw new Error('L0: the world exceeds the LF5 surface caps');

	const participants: Participant[] = [];
	const sidesOf = new Map<number, Set<1 | -1>>();
	for (const [mesh, meshIndex] of snapshot.objects) {
		const charts = snapshot.meshes[meshIndex]!.charts;
		sidesOf.set(meshIndex, new Set(charts.map((chart) => chart.side)));
	}
	const owners = new Int32Array(snapshot.triangles.length);
	const { ids, meshes } = snapshot.sources;
	const keyed = new Map<string, number>();
	for (let t = 0; t < snapshot.triangles.length; t++) {
		const shading = ids[SOURCE_STRIDE * t]!;
		const key = shading >= 0 ? `m${shading}` : `k${shading}`;
		let index = keyed.get(key);
		if (index === undefined) {
			index = participants.length;
			keyed.set(key, index);
			if (shading >= 0) {
				const mesh = meshes[shading]!.mesh;
				const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as MeshStandardMaterial;
				const meshIndex = snapshot.objects.get(mesh);
				participants.push({
					index,
					name: mesh.name || mesh.parent?.name || mesh.type,
					material: { type: material.type, color: material.color ? (material.color.toArray() as [number, number, number]) : [1, 1, 1], side: material.side },
					sides: meshIndex === undefined ? [] : [...(sidesOf.get(meshIndex) ?? [])].sort((a, b) => b - a),
					coverage: 'opaque',
				});
			} else {
				participants.push({
					index,
					name: shading === HIT_BLACK ? 'uncertain-participant-bounds' : 'unshaded',
					material: { type: 'none', color: [0, 0, 0], side: 0 },
					sides: [],
					coverage: shading === HIT_BLACK ? 'uncertain-bounds' : shading === HIT_UNSHADED ? 'unshaded' : 'opaque',
				});
			}
		}
		owners[t] = index;
	}

	const scene = envelope.units.scene.data;
	const unsupported = [
		...scene.entities.map((entity) => `scene-entity:${entity.kind}:${entity.id}`),
		...(scene.environment?.sky ? ['scene-sky: authored Sky replaced by the L0 control source table'] : []),
	];
	const substitutions = [
		'materials: Layout default materials; Scene surface finishes are not applied in the shell producer',
		'sources: the authored Sky and every Scene light are replaced by the declared control source table',
	];
	return { root, snapshot, owners, participants, unsupported, substitutions, fault };
}
