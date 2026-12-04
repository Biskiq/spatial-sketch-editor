/**
 * T2 D8c.2 — the two qualified fixture productions, as shipped.
 *
 * These cases hold the whole chain a reviewer checks: the accepted derivative
 * bytes, the production recipe's budgets, the mount datum at the origin, the
 * measured contact and footprint, the transformed emitter anchor and its
 * calibration, the rights gate, the licence/manifest evidence, the pin ledger,
 * and the admission definition the group-copy operation reads.
 *
 * The GLB is parsed here, not trusted from the JSON record: the record is
 * pinned to the exact bytes below, so a changed file fails even if its record
 * were edited in the same commit.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, Transmission } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { assets, getAssetById } from '$lib/content/assets';
import { CURATED_FIXTURES } from '$lib/content/fixtures';
import {
	CURATED_FIXTURE_VERIFICATIONS,
	curatedFixtureVerification,
} from '$lib/content/fixture-verifications';
import { curatedFixtureDefinition } from '$lib/authoring/scene/fixture-definitions';
import { modelDefinitionKey } from '$lib/authoring/scene/object-definition-policy';
import { classifyRights } from '../../../assets-source/pipeline/provenance';
import { getShippedModelByAssetId } from '@portfolio/project-model/package';

const EDITOR_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const REPO_ROOT = resolve(EDITOR_ROOT, '../..');
const STATIC_ROOT = resolve(EDITOR_ROOT, 'static');
const PRODUCTION_RECORD = resolve(EDITOR_ROOT, 'assets-source/models/fixtures-production.json');
const ACQUISITION_MANIFEST = resolve(
	EDITOR_ROOT,
	'assets-source/models/fixtures-acquisition-manifest.json',
);

type ProductionTexture = {
	readonly name: string;
	readonly mimeType: string;
	readonly width: number;
	readonly height: number;
	readonly bytes: number;
};

type ProductionFixture = {
	readonly id: string;
	readonly label: string;
	readonly mount: string;
	readonly verificationId: string;
	readonly productionFile: string;
	readonly sha256: string;
	readonly byteSize: number;
	readonly triangles: number;
	readonly materials: number;
	readonly textures: readonly ProductionTexture[];
	readonly bounds: { readonly min: readonly number[]; readonly max: readonly number[] };
	readonly mountDatum: readonly number[];
	readonly contactMinY: number;
	readonly footprint: { readonly width: number; readonly depth: number };
	readonly emitterAnchor: readonly number[];
	readonly beamAxis: readonly number[] | null;
	readonly emitter: {
		readonly light: string;
		readonly color: string;
		readonly intensity: number;
		readonly range: number;
		readonly castShadow: boolean;
	};
	readonly qualifiedDerivative: { readonly variant: string; readonly sha256: string };
};

type ProductionRecord = {
	readonly formatVersion: number;
	readonly fixtures: readonly ProductionFixture[];
};

const record = JSON.parse(readFileSync(PRODUCTION_RECORD, 'utf8')) as ProductionRecord;
const manifest = JSON.parse(readFileSync(ACQUISITION_MANIFEST, 'utf8')) as {
	readonly formatVersion: number;
	readonly qualification: Record<string, unknown>;
	readonly fixtures: readonly {
		readonly assetId: string;
		readonly rights: string;
		readonly licence: string;
		readonly sourcePage: string;
		readonly licenceRecord: string;
		readonly verificationId: string;
		readonly production: {
			readonly file: string;
			readonly sha256: string;
			readonly byteSize: number;
		};
	}[];
};

const io = new NodeIO()
	.registerExtensions(ALL_EXTENSIONS)
	.registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

function sha256(file: string): string {
	return createHash('sha256').update(new Uint8Array(readFileSync(file))).digest('hex');
}

function applyMatrix(matrix: readonly number[], point: readonly number[]): number[] {
	return [
		matrix[0]! * point[0]! + matrix[4]! * point[1]! + matrix[8]! * point[2]! + matrix[12]!,
		matrix[1]! * point[0]! + matrix[5]! * point[1]! + matrix[9]! * point[2]! + matrix[13]!,
		matrix[2]! * point[0]! + matrix[6]! * point[1]! + matrix[10]! * point[2]! + matrix[14]!,
	];
}

async function measure(file: string) {
	const document = await io.read(file);
	const root = document.getRoot();
	const points: number[][] = [];
	for (const node of root.listNodes()) {
		const mesh = node.getMesh();
		if (mesh === null) continue;
		const matrix = node.getWorldMatrix();
		for (const primitive of mesh.listPrimitives()) {
			const positions = primitive.getAttribute('POSITION');
			if (positions === null) continue;
			for (let index = 0; index < positions.getCount(); index += 1) {
				points.push(applyMatrix(matrix, positions.getElement(index, [0, 0, 0])));
			}
		}
	}
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (const point of points) {
		for (let axis = 0; axis < 3; axis += 1) {
			min[axis] = Math.min(min[axis]!, point[axis]!);
			max[axis] = Math.max(max[axis]!, point[axis]!);
		}
	}
	const top = points.filter((point) => point[1]! > max[1]! - 0.01);
	const topCentre = [
		top.reduce((sum, point) => sum + point[0]!, 0) / top.length,
		max[1]!,
		top.reduce((sum, point) => sum + point[2]!, 0) / top.length,
	];
	let triangles = 0;
	for (const mesh of root.listMeshes()) {
		for (const primitive of mesh.listPrimitives()) {
			triangles += (primitive.getIndices()?.getCount() ?? primitive.getAttribute('POSITION')?.getCount() ?? 0) / 3;
		}
	}
	return {
		document,
		root,
		points,
		min,
		max,
		topCentre,
		triangles,
		materials: root.listMaterials(),
		textures: root.listTextures(),
	};
}

describe('D8c.2 qualified fixture catalogue', () => {
	it('ships the three qualified ceiling fixtures', () => {
		expect(CURATED_FIXTURES.map((fixture) => fixture.id)).toEqual([
			'fixture-hanging-industrial',
			'fixture-lantern-chandelier-01',
			'fixture-modern-ceiling-lamp-01',
		]);
		expect(new Set(CURATED_FIXTURES.map((fixture) => fixture.id)).size).toBe(3);
		for (const fixture of CURATED_FIXTURES) {
			expect(fixture.mount, fixture.id).toBe('ceiling');
			expect(fixture.template.name, fixture.id).toBe(fixture.label);
			expect(fixture.template.members.map((member) => member.kind)).toEqual(['model', 'light']);
			const verification = curatedFixtureVerification(fixture.id);
			expect(verification, fixture.id).toBeDefined();
			expect(verification?.mount, fixture.id).toBe('ceiling');
		}
		// No wall fixture is admitted: P8 deferred the only wall candidate.
		expect(CURATED_FIXTURES.some((fixture) => fixture.mount === 'wall')).toBe(false);
		expect(CURATED_FIXTURE_VERIFICATIONS.map((entry) => entry.mount)).toEqual([
			'ceiling',
			'ceiling',
			'ceiling',
		]);
	});

	it('records every catalogue asset as approved, ceiling-mounted and non-shadowing', () => {
		for (const fixture of CURATED_FIXTURES) {
			const asset = getAssetById(fixture.id);
			expect(asset, fixture.id).toBeDefined();
			expect(asset?.status, fixture.id).toBe('approved');
			expect(asset?.category, fixture.id).toBe('lamp');
			expect(asset?.placementSurface, fixture.id).toBe('ceiling');
			expect(asset?.defaultScale, fixture.id).toBe(1);
			expect(asset?.castShadow, fixture.id).toBe(false);
			expect(asset?.license, fixture.id).toBe('CC0 1.0');
			expect(asset?.productionFile, fixture.id).toBe(
				`/models/fixtures/${fixture.id}.glb`,
			);
		}
		expect(assets.filter((asset) => asset.id.startsWith('fixture-'))).toHaveLength(3);
	});

	it('pins the exact production bytes in the registry, ledger and production record', () => {
		expect(record.formatVersion).toBe(1);
		expect(record.fixtures).toHaveLength(3);
		for (const production of record.fixtures) {
			const fixture = CURATED_FIXTURES.find((entry) => entry.id === production.id);
			const asset = getAssetById(production.id);
			const shipped = getShippedModelByAssetId(production.id);
			expect(fixture, production.id).toBeDefined();
			expect(asset, production.id).toBeDefined();
			expect(shipped?.productionFile, production.id).toBe(production.productionFile);
			expect(shipped?.productionFile, production.id).toBe(asset?.productionFile);
			expect(shipped?.fallbackOnly, production.id).toBe(false);
			expect(shipped?.pin?.sha256, production.id).toBe(production.sha256);
			expect(shipped?.pin?.byteSize, production.id).toBe(production.byteSize);
			expect(shipped?.pin?.mime, production.id).toBe('model/gltf-binary');

			const file = resolve(STATIC_ROOT, production.productionFile.slice(1));
			expect(existsSync(file), production.id).toBe(true);
			expect(sha256(file), production.id).toBe(production.sha256);
			expect(readFileSync(file).byteLength, production.id).toBe(production.byteSize);

			const row = manifest.fixtures.find((entry) => entry.assetId === production.id);
			expect(row, production.id).toBeDefined();
			expect(row?.production.sha256, production.id).toBe(production.sha256);
			expect(row?.production.byteSize, production.id).toBe(production.byteSize);
			expect(row?.verificationId, production.id).toBe(production.verificationId);
			expect(row?.licence, production.id).toBe('CC0-1.0');
			expect(row?.rights, production.id).toBe('A');
		}
	});

	it('enforces the D8c budgets and the qualified delivery format', async () => {
		for (const production of record.fixtures) {
			expect(production.byteSize, production.id).toBeLessThanOrEqual(1024 * 1024);
			expect(production.triangles, production.id).toBeLessThanOrEqual(15_000);
			expect(production.materials, production.id).toBeLessThanOrEqual(3);
			for (const texture of production.textures) {
				expect(texture.mimeType, `${production.id}/${texture.name}`).toBe('image/webp');
				expect(texture.width, `${production.id}/${texture.name}`).toBeLessThanOrEqual(512);
				expect(texture.height, `${production.id}/${texture.name}`).toBeLessThanOrEqual(512);
				expect(texture.bytes, `${production.id}/${texture.name}`).toBeGreaterThan(0);
			}

			const measured = await measure(
				resolve(STATIC_ROOT, production.productionFile.slice(1)),
			);
			expect(measured.triangles, production.id).toBe(production.triangles);
			expect(measured.materials.length, production.id).toBe(production.materials);
			expect(measured.textures.length, production.id).toBe(production.textures.length);
			for (const texture of measured.textures) {
				expect(texture.getMimeType(), `${production.id}/${texture.getName()}`).toBe('image/webp');
				expect(texture.getImage()?.byteLength, `${production.id}/${texture.getName()}`).toBeGreaterThan(0);
			}
			// Budgets are counted from the delivered GLB, not only the record.
			expect(measured.root.listMeshes().length, production.id).toBeGreaterThan(0);
		}
	});

	it('puts the mount datum at the production origin and keeps the measured contact and footprint', async () => {
		for (const production of record.fixtures) {
			const measured = await measure(
				resolve(STATIC_ROOT, production.productionFile.slice(1)),
			);
			const verification = curatedFixtureVerification(production.id);
			expect(verification, production.id).toBeDefined();
			// Canopy top centre is the origin; the body hangs below it. Meshopt
			// quantization can move a top vertex by a few micrometres.
			expect(Math.abs(measured.topCentre[0]), production.id).toBeLessThan(1e-5);
			expect(measured.topCentre[1], production.id).toBeCloseTo(0, 6);
			expect(Math.abs(measured.topCentre[2]), production.id).toBeLessThan(1e-5);
			expect(measured.min[1], production.id).toBeCloseTo(production.contactMinY, 6);
			expect(measured.min[0], production.id).toBeCloseTo(production.bounds.min[0]!, 6);
			expect(measured.max[0], production.id).toBeCloseTo(production.bounds.max[0]!, 6);
			expect(measured.min[2], production.id).toBeCloseTo(production.bounds.min[2]!, 6);
			expect(measured.max[2], production.id).toBeCloseTo(production.bounds.max[2]!, 6);
			expect(measured.max[1], production.id).toBeCloseTo(0, 6);
			expect(production.footprint.width, production.id).toBeCloseTo(
				measured.max[0]! - measured.min[0]!,
				6,
			);
			expect(production.footprint.depth, production.id).toBeCloseTo(
				measured.max[2]! - measured.min[2]!,
				6,
			);
			expect(verification?.contactMinY, production.id).toBeCloseTo(production.contactMinY, 9);
			expect(verification?.footprint.outline, production.id).toEqual([
				[measured.min[0], measured.min[2]],
				[measured.max[0], measured.min[2]],
				[measured.max[0], measured.max[2]],
				[measured.min[0], measured.max[2]],
			]);
		}
	});

	it('preserves the qualified material response and strips baked emission', async () => {
		const hanging = await measure(
			resolve(STATIC_ROOT, 'models/fixtures/fixture-hanging-industrial.glb'),
		);
		const hangingMaterials = new Map(
			hanging.materials.map((material) => [material.getName(), material]),
		);
		const hangingGlass = hangingMaterials.get('hanging_industrial_lamp_glass');
		expect(hangingGlass?.getNormalTexture()).not.toBeNull();
		const transmission = hangingGlass?.getExtension<Transmission>('KHR_materials_transmission');
		expect(transmission?.getTransmissionFactor()).toBe(1);
		expect(hangingMaterials.get('hanging_industrial_lamp')?.getBaseColorTexture()).not.toBeNull();

		const lantern = await measure(
			resolve(STATIC_ROOT, 'models/fixtures/fixture-lantern-chandelier-01.glb'),
		);
		const lanternMaterials = new Map(
			lantern.materials.map((material) => [material.getName(), material]),
		);
		const lanternGlass = lanternMaterials.get('lantern_chandelier_01_glass');
		expect(lanternGlass?.getAlphaMode()).toBe('BLEND');
		expect(lanternGlass?.getBaseColorTexture()).not.toBeNull();
		expect(lanternGlass?.getNormalTexture()).not.toBeNull();
		expect(lanternGlass?.getMetallicRoughnessTexture()).not.toBeNull();
		expect(lanternMaterials.get('lantern_chandelier_01_lamp')).toBeDefined();

		for (const production of record.fixtures) {
			const measured = await measure(
				resolve(STATIC_ROOT, production.productionFile.slice(1)),
			);
			for (const material of measured.materials) {
				// P2 excludes baked emission: the template light is the only source.
				expect(material.getEmissiveFactor(), `${production.id}/${material.getName()}`).toEqual([
					0, 0, 0,
				]);
			}
		}
	});

	it('carries the qualified emitter at the transformed anchor, with no shadow', () => {
		for (const production of record.fixtures) {
			const fixture = CURATED_FIXTURES.find((entry) => entry.id === production.id)!;
			const model = fixture.template.members.find((member) => member.kind === 'model');
			const light = fixture.template.members.find((member) => member.kind === 'light');
			expect(model?.position, production.id).toEqual([0, 0, 0]);
			expect(light?.kind, production.id).toBe('light');
			if (light?.kind !== 'light') continue;
			expect(light.position, production.id).toEqual(production.emitterAnchor);
			expect(light.light, production.id).toBe(production.emitter.light);
			expect(light.color, production.id).toBe('#ffd6a5');
			expect(light.color, production.id).toBe(production.emitter.color);
			expect(light.intensity, production.id).toBe(production.emitter.intensity);
			expect(light.range, production.id).toBe(6);
			expect(light.castShadow, production.id).toBe(false);
			expect(production.beamAxis, production.id).toBeNull();

			const verification = curatedFixtureVerification(production.id)!;
			const anchor = verification.emitterAnchor;
			expect(
				Math.hypot(
					light.position[0] - anchor[0],
					light.position[1] - anchor[1],
					light.position[2] - anchor[2],
				),
				production.id,
			).toBeLessThanOrEqual(1e-3);
		}
	});

	it('admits each fixture only through place-group-copy on a ceiling', async () => {
		for (const production of record.fixtures) {
			const definition = await curatedFixtureDefinition(production.id);
			expect(definition, production.id).not.toBeNull();
			expect(definition?.definitionKey, production.id).toBe(
				modelDefinitionKey(production.id),
			);
			expect(definition?.admission.operations, production.id).toEqual(['place-group-copy']);
			expect(definition?.admission.supportedSurfaces, production.id).toEqual(['ceiling']);
			expect(definition?.admission.uprightOnly, production.id).toBe(true);
			expect(definition?.admission.provenance, production.id).toEqual({
				kind: 'verified-model',
				verificationId: production.verificationId,
			});
			expect(definition?.admission.exclusions, production.id).toEqual([]);
			expect(definition?.contactMinY, production.id).toBeCloseTo(production.contactMinY, 9);
			expect(definition?.renderNormalization.defaultScale, production.id).toBe(1);
			const verification = curatedFixtureVerification(production.id)!;
			expect(definition?.footprintMeters, production.id).toEqual(
				verification.footprint.outline,
			);
			// A fixture is never offered as a standalone place-object model.
			expect(definition?.admission.operations, production.id).not.toContain('place-object');
		}
	});

	it('captures a stable admission identity across reads', async () => {
		for (const production of record.fixtures) {
			const first = await curatedFixtureDefinition(production.id);
			const second = await curatedFixtureDefinition(production.id);
			expect(second, production.id).toEqual(first);
			expect(second?.metadataContentId, production.id).toMatch(/^sha256-[0-9a-f]{64}$/);
		}
	});

	it('classifies both sources as rights A under the P24A gate', () => {
		for (const row of manifest.fixtures) {
			const result = classifyRights({
				sourceUrl: row.sourcePage,
				sourceProvider: 'Poly Haven',
				assetOrPackId: row.assetId,
				licenseId: row.licence,
				commercialUse: true,
				derivatives: true,
				redistribution: true,
				attributionRequired: false,
				acquiredAt: '2026-11-27',
			});
			expect(result, row.assetId).toEqual({ decision: 'approve', confidence: 'A' });
			expect(row.rights, row.assetId).toBe('A');
		}
	});

	it('keeps licence records and their exact production hashes', () => {
		for (const row of manifest.fixtures) {
			const licence = readFileSync(resolve(REPO_ROOT, row.licenceRecord), 'utf8');
			expect(licence, row.assetId).toContain(`Catalogue asset ID: \`${row.assetId}\``);
			expect(licence, row.assetId).toContain('CC0 1.0 Universal');
			expect(licence, row.assetId).toContain(row.production.sha256);
			expect(licence.replaceAll(',', ''), row.assetId).toContain(String(row.production.byteSize));
		}
		expect(manifest.qualification).toMatchObject({ slice: 'D8c.2' });
	});

	it('never ships an unqualified wall fixture or a deferred candidate', () => {
		for (const deferred of [
			'fixture-industrial-wall-sconce',
			'fixture-street-lamp-02',
		]) {
			expect(getAssetById(deferred), deferred).toBeUndefined();
			expect(getShippedModelByAssetId(deferred), deferred).toBeUndefined();
			expect(curatedFixtureVerification(deferred), deferred).toBeUndefined();
		}
	});
});
