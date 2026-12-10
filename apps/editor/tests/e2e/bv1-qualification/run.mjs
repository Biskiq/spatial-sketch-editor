import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const port = process.env.BV1_PORT ?? '5356';
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the qualification evidence');
await mkdir(output, { recursive: true });
const url = (query = '') => `http://localhost:${port}/tests/e2e/bv1-qualification/index.html${query}`;

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
try {
	const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
	const errors = [];
	page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
	page.on('pageerror', (e) => errors.push(String(e)));
	await page.goto(url());
	await page.waitForFunction(() => window.ready === true || window.initError, null, { timeout: 60_000 });
	const initError = await page.evaluate(() => window.initError);
	if (initError) throw new Error(initError);

	// First/any hit, distance and exclusive endpoint.
	const rays = await page.evaluate(() => window.testRays());
	assert.deepEqual(rays, [1, 1, 300, 0, 0, 1, 0], `testRays ${JSON.stringify(rays)}`);

	// Every vertex, UV1 and normal readback matches the CPU values.
	const gv = await page.evaluate(() => window.testGetVertex());
	assert.equal(gv.values.length, gv.expected.length, 'testGetVertex length');
	for (let i = 0; i < gv.expected.length; i += 1) {
		if (gv.values[i] !== gv.expected[i]) {
			throw new Error(`testGetVertex[${i}]: ${gv.values[i]} != ${gv.expected[i]}`);
		}
	}

	// Shared index storage, indexed/unindexed readback and hit triangle identity.
	const ti = await page.evaluate(() => window.testTriangleIndices());
	assert.deepEqual(ti.triangles, ti.expectedTriangles, 'triangle readback');
	assert.deepEqual(ti.hits, [4.5, 1, 0.5, 0.5, 4, 1, 1, 1], `testTriangleIndices hits ${JSON.stringify(ti.hits)}`);

	// Occurrence, original triangle, material group, interleaved source geometry
	// and a disjoint draw range all survive packing.
	const identity = await page.evaluate(() => window.testIdentity());
	assert.deepEqual(
		identity.sourceLayout.map((member) => [member.name, member.interleaved, member.sharedSource, member.offset, member.itemSize, member.stride]),
		[['position', true, true, 3, 3, 8], ['uv', true, true, 6, 2, 8], ['uv1', true, true, 0, 2, 8]],
		'identity: source attributes are one interleaved buffer, stride 8, in a non-packed order',
	);
	assert.equal(identity.vertexCount, 27, 'identity: every source vertex is read back');
	assert.deepEqual(identity.vertexMismatches, [], 'identity: packed vertices equal the interleaved source word for word');
	assert.equal(identity.sentinelReads, 0, 'identity: the source padding word is never packed');
	assert.deepEqual(identity.mismatches, [], 'identity: GPU matches CPU brute force');
	assert.equal(identity.excludedHits, 0, 'identity: draw-range and group gaps are excluded');
	assert.equal(identity.occurrences, 2, 'identity: two occurrences are distinct records');
	assert.equal(identity.records.length, 2, 'identity: two packed object records');
	assert.equal(identity.records.every((record) => record.group === 0), true, 'identity: indirect root has one group');
	assert.deepEqual(identity.records.map((record) => record.primitiveCount), [5, 5], 'identity: only drawn group triangles are packed');
	assert.deepEqual(
		identity.layout.members.map((member) => [member.name, member.offset, member.size]),
		[['position', 0, 3], ['uv', 3, 2], ['uv1', 5, 2]],
		'identity: packed attribute layout',
	);
	assert.equal(identity.layout.stride, 7, 'identity: packed attribute stride');
	assert.deepEqual(
		identity.active,
		[
			{ triangle: 1, materialIndex: 0 },
			{ triangle: 3, materialIndex: 1 },
			{ triangle: 4, materialIndex: 1 },
			{ triangle: 6, materialIndex: 2 },
			{ triangle: 7, materialIndex: 2 },
		],
		'identity: draw range intersects the material groups',
	);
	assert.equal(identity.slotToOriginal.length, 5, 'identity: five active original triangles');
	assert.deepEqual(identity.slotToOriginal.toSorted((a, b) => a - b), [1, 3, 4, 6, 7], 'identity: original triangles are unique');

	// Two instances: nonuniform and mirrored transforms, shared storage,
	// indexed/unindexed geometry, refit, rebuild, stale completion, dispose.
	const fixture = await page.evaluate(() => window.testRefitRebuild());
	for (const phase of ['first', 'refit', 'rebuild', 'ordered']) {
		assert.deepEqual(fixture[phase].mismatches, [], `${phase}: GPU matches CPU brute force`);
		assert.equal(fixture[phase].cpu[0].hit, 1, `${phase}: first ray hits`);
		assert.equal(fixture[phase].cpu[1].hit, 1, `${phase}: mirrored ray hits`);
		assert.equal(fixture[phase].cpu[2].hit, 1, `${phase}: unindexed ray hits`);
	}
	assert.equal(fixture.first.cpu[3].hit, 0, 'first: maxDist equal to the hit is excluded');
	assert.equal(fixture.first.cpu[4].hit, 1, 'first: maxDist beyond the hit admits it');
	assert.ok(fixture.negative.wrongMapping.length > 0, 'a wrong index mapping fails');
	assert.ok(fixture.negative.wrongEndpoint.length > 0, 'an incorrect endpoint inequality fails');
	assert.ok(fixture.negative.wrongOccurrence.length > 0, 'a wrong occurrence identity fails');
	assert.ok(fixture.negative.wrongTriangle.length > 0, 'a wrong original triangle fails');

	// Controlled stale completion: latest installed, stale reported superseded and dropped.
	assert.equal(fixture.staleCompletion.latest, 'installed', 'latest install is admitted');
	assert.equal(fixture.staleCompletion.stale, 'superseded', 'stale install is reported superseded');
	assert.deepEqual(fixture.staleCompletion.during.mismatches, [], 'latest install dispatches while stale is pending');
	assert.equal(fixture.staleCompletion.storageUnchanged, true, 'stale completion does not replace storage');

	// Packed-byte accounting against an independent count.
	const { accounting } = fixture;
	assert.equal(accounting.layout.geometryBytes, accounting.expectedGeometryBytes, 'geometry bytes match the packed index and vertex words');
	assert.equal(accounting.layout.objectsBytes, accounting.expectedObjectsBytes, 'object bytes match one record per occurrence');
	assert.equal(accounting.layout.primitiveCount, accounting.expectedPrimitives, 'primitive count matches the source triangles');
	assert.equal(accounting.layout.nodesBytes, accounting.layout.nodeCount * 64, 'node bytes are whole packed nodes');
	assert.ok(accounting.layout.nodeCount > 0, 'nodes were packed');

	// Install refusal: the measured layout is admitted, each overrun is refused.
	const { refusals } = fixture;
	assert.equal(refusals.measured, null, 'measured layout fits the device limits and budget');
	assert.match(refusals.geometryBinding ?? '', /geometry buffer .* maxStorageBufferBindingSize/, 'geometry binding overrun is refused');
	assert.match(refusals.nodesBuffer ?? '', /nodes buffer .* maxBufferSize/, 'nodes buffer overrun is refused');
	assert.match(refusals.objectsBinding ?? '', /objects buffer .* maxStorageBufferBindingSize/, 'objects binding overrun is refused');
	assert.match(refusals.unmeasured ?? '', /not a measured byte count/, 'a missing byte count is refused, not admitted');
	assert.match(refusals.primitives ?? '', /primitive count/, 'primitive budget overrun is refused');
	assert.match(refusals.nodes ?? '', /node count/, 'node budget overrun is refused');
	assert.equal(fixture.overBudget.status, 'refused', 'a real over-budget install is refused');
	assert.match(fixture.overBudget.reason, /primitive count \(12\)/, 'the refusal names the measured primitive count');
	assert.deepEqual(fixture.overBudget.released, ['geometry', 'nodes', 'objects'], 'the refused install releases what it packed');

	// Dispose during a pending install.
	assert.equal(fixture.disposal.status, 'superseded', 'a pending install after dispose is superseded');
	assert.deepEqual(fixture.disposal.released, ['geometry', 'nodes', 'objects'], 'dispose releases every packed buffer');
	assert.equal(fixture.disposal.storageUnchanged, true, 'pending write after dispose is dropped');

	// Failure paths.
	const failure = await page.evaluate(() => window.testFailurePaths());
	const { deviceLoss, newGeneration, inPlace } = failure;
	assert.equal(deviceLoss.readBeforeLoss, deviceLoss.expectedX, 'the generation dispatched before loss');
	assert.equal(deviceLoss.reason, 'destroyed', 'a real device loss is observed');
	assert.equal(deviceLoss.message, 'Device was destroyed.', 'the loss message is reported');
	assert.equal(deviceLoss.pendingStatus, 'superseded', 'a pending install at device loss is superseded');
	assert.equal(deviceLoss.storageUnchanged, true, 'a pending install at device loss writes nothing');
	assert.deepEqual(deviceLoss.released, ['geometry', 'nodes', 'objects'], 'the owner releases every packed buffer on loss');
	assert.equal(newGeneration.status, 'refused', 'an over-depth generation is refused');
	assert.match(newGeneration.reason, /compute stack depth/, 'the refusal names the traversal stack');
	assert.deepEqual(newGeneration.candidateStorage, [], 'the refused generation packed no storage');
	assert.deepEqual(newGeneration.validReleased, [], 'the previous generation is not released');
	assert.equal(newGeneration.validRead, newGeneration.expectedX, 'the previous generation still dispatches');
	assert.equal(inPlace.status, 'refused', 'an over-depth in-place rebuild is refused');
	assert.match(inPlace.reason, /compute stack depth/, 'the in-place refusal names the traversal stack');
	assert.deepEqual(inPlace.released, ['geometry', 'nodes', 'objects'], 'the refused in-place data is released');

	assert.equal(errors.length, 0, `browser errors: ${errors.join('; ')}`);
	await writeFile(join(output, 'bv1.json'), JSON.stringify({ rays, getVertex: true, triangleIndices: ti, identity, fixture, failure, errors }, null, 2));
	await page.close();
} finally {
	await browser.close();
}
console.log('BV1 fixture OK');
