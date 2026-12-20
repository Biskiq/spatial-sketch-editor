/**
 * I1 · bounded optical upload batches.
 *
 * Geometry bytes are staged to the worker in messages capped by both total
 * bytes and mesh count, so one capture can never transfer an unbounded buffer
 * group in a single scheduling turn. A single mesh larger than the cap is one
 * unsplittable unit and is reported explicitly for qualification.
 */
import type { MeshBytes } from './types';
import { PROVISIONAL_FLOOR_POLICY } from './resource-policy';

/** Historical I1 upload ceiling kept for backward compatibility with I1 tests. */
export const MAX_OPTICAL_UPLOAD_BYTES = 8 * 1024 * 1024;
/** WS5 policy-driven upload batch cap (C25; starting 4 MiB, locked after M2 pacing sweep). */
export const POLICY_OPTICAL_UPLOAD_BYTES = PROVISIONAL_FLOOR_POLICY.uploadBatchMaxBytes;
export const MAX_OPTICAL_UPLOAD_MESHES = 16;

export function meshUploadBytes(mesh: MeshBytes): number {
	return (
		mesh.position.byteLength +
		(mesh.index?.byteLength ?? 0) +
		Object.values(mesh.attributes).reduce((sum, { values }) => sum + values.byteLength, 0)
	);
}

export type UploadPlan = {
	readonly batches: readonly (readonly MeshBytes[])[];
	readonly totalBytes: number;
	readonly peakBatchBytes: number;
	readonly peakMeshBytes: number;
};

export function planMeshUploads(
	meshes: readonly MeshBytes[],
	maxBytes = MAX_OPTICAL_UPLOAD_BYTES,
	maxMeshes = MAX_OPTICAL_UPLOAD_MESHES,
): UploadPlan {
	const batches: MeshBytes[][] = [];
	let batch: MeshBytes[] = [];
	let batchBytes = 0;
	let totalBytes = 0;
	let peakBatchBytes = 0;
	let peakMeshBytes = 0;
	for (const mesh of meshes) {
		const bytes = meshUploadBytes(mesh);
		totalBytes += bytes;
		peakMeshBytes = Math.max(peakMeshBytes, bytes);
		if (batch.length > 0 && (batchBytes + bytes > maxBytes || batch.length >= maxMeshes)) {
			batches.push(batch);
			peakBatchBytes = Math.max(peakBatchBytes, batchBytes);
			batch = [];
			batchBytes = 0;
		}
		batch.push(mesh);
		batchBytes += bytes;
	}
	if (batch.length > 0) {
		batches.push(batch);
		peakBatchBytes = Math.max(peakBatchBytes, batchBytes);
	}
	return { batches, totalBytes, peakBatchBytes, peakMeshBytes };
}
