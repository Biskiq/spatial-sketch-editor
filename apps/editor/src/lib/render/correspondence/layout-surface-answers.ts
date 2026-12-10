/**
 * S1 · Layout surface answers for the shared trace reader.
 *
 * Wall answers read the Wall chart (`layout-correspondence.ts`). Region
 * answers read the production region builder (`buildRegionMeshGeometry`),
 * which already resolves face orientation, trimmed coverage and physical
 * precedence from the compiled faces: one draw group per compiled face, in
 * face order, with each triangle's precedence reference in `surfaceRefs`.
 * Horizontal faces are charted in world X/−Z, the Layout lineage contract,
 * so a top reports chart parity +1 and an underside −1. Edge faces have no
 * authored identity; like Wall reveals they answer a revision-local,
 * evaluable triangle chart that carries the face's carrier or void provenance.
 */
import type { BufferGeometry } from 'three';
import {
	chartDomainPoint,
	type Chart2,
	type ChartDomain,
	type ChartTriangle,
} from '@portfolio/geometry-core';
import type { CompiledRegion } from '@portfolio/layout-core/geometry';
import { surfaceKey, type LayoutGeometrySurfaceRef } from '@portfolio/layout-core/plan';
import { buildRegionMeshGeometry } from '$lib/render/layout/region-mesh-builder';
import type { LayoutWallChart } from './layout-correspondence';
import type { SurfaceAnswer, SurfaceHints } from './trace-correspondence';
import { triangleLocalDomain, type World3, type WorldTriangle } from './triangle-local-chart';

export const LAYOUT_WALL_EVALUATOR = 'layout/wall-development/1';
export const LAYOUT_REGION_EVALUATOR = 'layout/region-horizontal/1';

function answerAt(
	kind: 'persistent' | 'revision-local',
	evaluator: { chartKind: string; orientedSide: string; hints: SurfaceHints },
	domain: ChartDomain | undefined,
	triangle: number,
	barycentric: readonly [number, number, number],
): SurfaceAnswer {
	const point = domain ? chartDomainPoint(domain, triangle, barycentric) : null;
	if (point === null) return { kind: 'refused', owner: 'layout', code: 'degenerate' };
	return {
		kind,
		owner: 'layout',
		roleKey: point.roleKey,
		...evaluator,
		intrinsic: point.intrinsic,
		position: point.position,
		normal: point.normal,
		dPda: point.dPda,
		dPdb: point.dPdb,
		chartParity: point.parity,
	};
}

/** Answer one Wall mesh triangle (index-buffer order) at barycentrics of its corners. */
export function layoutWallAnswer(
	wall: LayoutWallChart,
	triangle: number,
	barycentric: readonly [number, number, number],
): SurfaceAnswer {
	const role = wall.triangles[triangle];
	if (role === undefined) return { kind: 'refused', owner: 'layout', code: 'out-of-range' };
	if (role.kind === 'persistent') {
		const reference = wall.references.get(role.roleKey);
		const domain = wall.domains.find((candidate) => candidate.roleKey === role.roleKey);
		return answerAt(
			'persistent',
			{
				chartKind: 'wall-development',
				orientedSide: reference?.kind === 'wall-side' ? reference.side : 'unknown',
				hints: { defined: ['chainage', 'height'] },
			},
			domain,
			role.domainTriangle,
			barycentric,
		);
	}
	const { pick } = role.local;
	const source = wall.mesh.attributionSourcePositions!;
	const corner = (k: number): World3 => {
		const vertex = wall.mesh.indices[triangle * 3 + k]!;
		return [source[vertex * 3]!, source[vertex * 3 + 1]!, source[vertex * 3 + 2]!];
	};
	const owner = 'openingId' in pick ? `${pick.segmentId}/${pick.openingId}` : pick.segmentId;
	const key = `revision-local:wall:${wall.wallId}:${owner}:${pick.surface}:${triangle}`;
	return answerAt(
		'revision-local',
		{
			chartKind: 'triangle-local',
			orientedSide: pick.surface,
			hints: { defined: [], provenance: owner },
		},
		triangleLocalDomain(key, [corner(0), corner(1), corner(2)]) ?? undefined,
		0,
		barycentric,
	);
}

export type LayoutRegionTriangle = {
	readonly kind: 'persistent' | 'revision-local';
	readonly roleKey: string;
	readonly face: 'top' | 'underside' | 'edge';
	/** The physical precedence owner the builder resolved, e.g. `room-floor:r1`. */
	readonly precedence: string;
	/** Carrier or void provenance of an edge face. */
	readonly provenance?: string;
	readonly domainTriangle: number;
};

export type LayoutRegionChart = {
	readonly regionId: string;
	readonly geometry: BufferGeometry;
	/** Persistent domains keyed by precedence role. */
	readonly domains: readonly ChartDomain[];
	/** One entry per built triangle, in draw order. */
	readonly triangles: readonly LayoutRegionTriangle[];
	readonly local: ReadonlyMap<number, ChartDomain>;
};

function precedenceOf(region: CompiledRegion, face: CompiledRegion['faces'][number]): string {
	const ref = face.ref;
	if (ref === undefined) return `region-face:${region.regionId}:${face.surface}`;
	return ref.kind === 'region-face'
		? `region-face:${ref.regionId}:${ref.face}`
		: `${ref.kind}:${ref.roomId}`;
}

function provenanceOf(face: CompiledRegion['faces'][number]): string | undefined {
	const source = face.provenance;
	if (source === undefined) return face.surface === 'edge' ? 'carrier' : undefined;
	return source.kind === 'void' ? `void:${source.voidId}:${source.edge}` : `carrier:${source.edge}`;
}

/** Chart a compiled Region exactly as the production builder emits it. */
export function layoutRegionChart(region: CompiledRegion): LayoutRegionChart {
	const geometry = buildRegionMeshGeometry(region);
	const position = geometry.getAttribute('position');
	const refs = geometry.userData.surfaceRefs as readonly LayoutGeometrySurfaceRef[];
	const persistent = new Map<string, { chart: ChartTriangle[]; world: WorldTriangle[] }>();
	const local = new Map<number, ChartDomain>();
	const triangles: LayoutRegionTriangle[] = [];
	geometry.groups.forEach((group, faceIndex) => {
		const face = region.faces[faceIndex]!;
		const precedence = precedenceOf(region, face);
		const provenance = provenanceOf(face);
		for (
			let triangle = group.start / 3;
			triangle < (group.start + group.count) / 3;
			triangle += 1
		) {
			const world = [0, 1, 2].map((corner): World3 => {
				const vertex = triangle * 3 + corner;
				return [position.getX(vertex), position.getY(vertex), position.getZ(vertex)];
			}) as unknown as WorldTriangle;
			if (face.surface === 'edge') {
				const roleKey = `revision-local:region:${region.regionId}:edge:${provenance}:${triangle}`;
				const domain = triangleLocalDomain(roleKey, world);
				if (domain) local.set(triangle, domain);
				triangles.push({
					kind: 'revision-local',
					roleKey,
					face: 'edge',
					precedence,
					provenance,
					domainTriangle: 0,
				});
				continue;
			}
			const roleKey = surfaceKey(refs[triangle]!);
			const entry = persistent.get(roleKey) ?? { chart: [], world: [] };
			persistent.set(roleKey, entry);
			entry.chart.push(world.map(([x, , z]) => [x, -z] as Chart2) as unknown as ChartTriangle);
			entry.world.push(world);
			triangles.push({
				kind: 'persistent',
				roleKey,
				face: face.surface,
				precedence,
				...(provenance ? { provenance } : {}),
				domainTriangle: entry.chart.length - 1,
			});
		}
	});
	const domains = [...persistent].map(([roleKey, entry]) => ({ roleKey, ...entry }));
	return { regionId: region.regionId, geometry, domains, triangles, local };
}

/** Answer one built Region triangle at barycentrics of its corners. */
export function layoutRegionAnswer(
	region: LayoutRegionChart,
	triangle: number,
	barycentric: readonly [number, number, number],
): SurfaceAnswer {
	const role = region.triangles[triangle];
	if (role === undefined) return { kind: 'refused', owner: 'layout', code: 'out-of-range' };
	const hints: SurfaceHints = {
		defined: role.kind === 'persistent' ? ['plan-x', 'plan-minus-z'] : [],
		provenance: role.provenance ?? role.precedence,
	};
	return role.kind === 'persistent'
		? answerAt(
				'persistent',
				{ chartKind: 'plan-x-minus-z', orientedSide: role.face, hints },
				region.domains.find((domain) => domain.roleKey === role.roleKey),
				role.domainTriangle,
				barycentric,
			)
		: answerAt(
				'revision-local',
				{ chartKind: 'triangle-local', orientedSide: 'edge', hints },
				region.local.get(triangle),
				0,
				barycentric,
			);
}
