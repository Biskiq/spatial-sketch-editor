/**
 * G4 Stage 6b WS4a · explicit studio/no-D1 world readback.
 *
 * With no D1 closure, supported diffuse terms take the explicit route
 * (ADR §5): G3's path integrator owns subsequent diffuse bounces, so the G4
 * readback carries the local first-response Q field only and reports zero
 * patch-constant bounce. The ordinary D1 terms are explicitly zero and the
 * provenance records the route and certificate; the readback is never a
 * disguised D1-coupled result. Publication and composition keep the
 * `no-d1`/`closure-miss` labels and `qualified: false` at G3 composition.
 */
import type { DiffuseCausticIdentity } from '../diffuse/engine-types';
import type { Rgb } from '../diffuse/types';
import { leafPatchKeyOf, type ReceiverMesh } from './receiver-coverage';
import type {
	CausticReadbackOutcome,
	CausticReceiverTerms,
	CausticWorldLabReadback,
	CausticReadbackProvenance,
} from './caustic-readback';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import type { ReconstructedReceiverField } from './receiver-reconstruction';

function zeroReceivers(): CausticReceiverTerms {
	return {
		direct: new Float64Array(0),
		sky: new Float64Array(0),
		bounceOne: new Float64Array(0),
		remaining: new Float64Array(0),
		total: new Float64Array(0),
	};
}

export function buildStudioWorldReadback(options: {
	readonly field: ReconstructedReceiverField;
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly leafPatchKeys: Readonly<Record<string, string>>;
	readonly reflectance: ReadonlyMap<
		string,
		{ readonly rho: Rgb; readonly labels?: readonly string[] }
	>;
	readonly identity: DiffuseCausticIdentity;
	readonly labels?: readonly string[];
}): CausticReadbackOutcome {
	const { field, mesh, bindings, leafPatchKeys, reflectance, identity } = options;
	if (bindings.length === 0)
		return {
			ok: false,
			reason: 'studio-no-bindings',
			message: 'Studio route has no receiver patch bindings.',
		};
	if (field.basisKey !== identity.basisKey)
		return {
			ok: false,
			reason: 'basis-key-mismatch',
			message: 'Reconstructed field basis does not match the studio identity.',
		};
	const patchKeySet = new Set<string>();
	for (const binding of bindings) patchKeySet.add(binding.patchKey);
	const patchKeys = [...patchKeySet].sort();
	const n = patchKeys.length;
	if (n === 0)
		return {
			ok: false,
			reason: 'studio-no-patches',
			message: 'Studio route has no receiver patch keys.',
		};
	const patchIndex = new Map<string, number>();
	for (let i = 0; i < n; i++) patchIndex.set(patchKeys[i]!, i);
	const area = new Float64Array(n);
	const rho = new Float64Array(3 * n);
	const rhoSet = new Uint8Array(n);
	for (const binding of bindings) {
		const index = patchIndex.get(binding.patchKey);
		if (index === undefined) continue;
		area[index]! += binding.area;
		if (rhoSet[index] === 0) {
			const entry = reflectance.get(binding.material);
			rho[index * 3] = entry?.rho[0] ?? 0;
			rho[index * 3 + 1] = entry?.rho[1] ?? 0;
			rho[index * 3 + 2] = entry?.rho[2] ?? 0;
			rhoSet[index] = 1;
		}
	}
	const incident = new Float64Array(3 * n);
	const weight = new Float64Array(n);
	for (const cell of mesh.cells) {
		if (!cell.isLeaf) continue;
		const fieldCell = field.cells[cell.cellId];
		if (!fieldCell) continue;
		const patchKey = leafPatchKeyOf(leafPatchKeys, cell) ?? cell.cellId;
		const index = patchIndex.get(patchKey);
		if (index === undefined) continue;
		const covered = cell.coveredAreaM2;
		if (!(covered > 0)) continue;
		weight[index]! += covered;
		for (let c = 0; c < 3; c += 1)
			incident[index * 3 + c]! += fieldCell.combinedValues[c]! * covered;
	}
	for (let i = 0; i < n; i++) {
		const w = weight[i]!;
		if (w > 0) for (let c = 0; c < 3; c += 1) incident[i * 3 + c]! /= w;
	}
	const firstResponse = new Float64Array(3 * n);
	for (let i = 0; i < n; i++) {
		for (let c = 0; c < 3; c += 1) {
			const value = rho[i * 3 + c]! * incident[i * 3 + c]!;
			firstResponse[i * 3 + c] = Number.isFinite(value) && value > 0 ? value : 0;
		}
	}
	const measured = field.status === 'measured';
	const causticStatus = measured ? ('qualified' as const) : ('provisional' as const);
	const labels = [
		...new Set([...(options.labels ?? []), 'studio-no-d1', 'explicit-diffuse-route']),
	].sort();
	const provenance: CausticReadbackProvenance = {
		snapshotKey: identity.snapshotKey,
		partitionGeneration: identity.partitionGeneration,
		coverageRevision: identity.coverageRevision,
		contactRevision: identity.contactRevision,
		basisKey: identity.basisKey,
		route: 'studio-no-d1',
		causticStatus,
		withholdReason: null,
		areaUncertaintyM2: 0,
		fieldStatus: field.status,
		labels,
		diagnosticOptIn: false,
		d1Certificate: {
			kind: 'explicit-no-d1',
			route: 'studio-no-d1',
			fieldStatus: field.status,
			reason: 'no-d1-route',
		},
		domain: 'world',
	};
	const zero = new Float64Array(3 * n);
	const readback: CausticWorldLabReadback = {
		domain: 'world',
		qualified: measured,
		causticStatus,
		withholdReason: null,
		provenance,
		ordinary: {
			patches: {
				keys: [...patchKeys],
				area: Float64Array.from(area),
				rho: Float64Array.from(rho),
				h0: new Float64Array(3 * n),
				firstResponse: new Float64Array(3 * n),
				bounce: new Float64Array(3 * n),
				exitance: new Float64Array(3 * n),
			},
			receivers: zeroReceivers(),
		},
		caustic: {
			patches: {
				incident: Float64Array.from(incident),
				firstResponse: Float64Array.from(firstResponse),
				total: Float64Array.from(firstResponse),
				bounce: zero,
			},
			receivers: { firstResponse: null, total: null, bounce: null },
		},
		combined: {
			patches: {
				exitance: Float64Array.from(firstResponse),
				bounce: Float64Array.from(zero),
			},
			receivers: zeroReceivers(),
		},
	};
	return { ok: true, readback };
}
