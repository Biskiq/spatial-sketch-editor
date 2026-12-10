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

	// First/any hit, distance, exclusive endpoint, and traversal constants.
	const rays = await page.evaluate(() => window.testRays());
	assert.deepEqual(rays, [1, 1, 300, 0, 0, 1, 0, 0, 1, 3], `testRays ${JSON.stringify(rays)}`);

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

	// Occurrence, original triangle, material group, interleaved attributes and
	// a disjoint draw range all survive packing.
	const identity = await page.evaluate(() => window.testIdentity());
	assert.deepEqual(identity.mismatches, [], 'identity: GPU matches CPU brute force');
	assert.equal(identity.excludedHits, 0, 'identity: draw-range and group gaps are excluded');
	assert.equal(identity.occurrences, 2, 'identity: two occurrences are distinct records');
	assert.equal(identity.records.length, 2, 'identity: two packed object records');
	assert.equal(identity.records.every((record) => record.group === 0), true, 'identity: indirect root has one group');
	assert.deepEqual(identity.records.map((record) => record.primitiveCount), [5, 5], 'identity: only drawn group triangles are packed');
	assert.deepEqual(
		identity.layout.members.map((member) => [member.name, member.offset, member.size]),
		[['position', 0, 3], ['uv', 3, 2], ['uv1', 5, 2]],
		'identity: interleaved attribute layout',
	);
	assert.equal(identity.layout.stride, 7, 'identity: interleaved attribute stride');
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

	// Controlled stale completion: latest installed, stale write dropped.
	assert.equal(fixture.staleCompletion.resolved, true, 'stale update resolves');
	assert.deepEqual(fixture.staleCompletion.during.mismatches, [], 'latest update is installed while stale is pending');
	assert.equal(fixture.staleCompletion.storageUnchanged, true, 'stale completion does not replace storage');

	// Lifecycle and install refusal evidence.
	assert.equal(fixture.disposal.resolved, true, 'pending update resolves after dispose');
	assert.deepEqual(fixture.disposal.released, ['geometry', 'nodes', 'objects'], 'dispose releases every packed buffer');
	assert.equal(fixture.disposal.storageUnchanged, true, 'pending write after dispose is dropped');
	assert.equal(fixture.limits.actual, null, 'packed fixture fits the device limits and generation budget');
	assert.match(fixture.limits.binding, /maxStorageBufferBindingSize/, 'binding overrun is refused');
	assert.match(fixture.limits.buffer, /maxBufferSize/, 'buffer overrun is refused');
	assert.match(fixture.limits.generationPrimitives, /primitive count/, 'primitive budget overrun is refused');
	assert.match(fixture.limits.generationNodes, /node count/, 'node budget overrun is refused');

	// Failure paths: real device loss and an over-depth rebuild release scratch.
	const failure = await page.evaluate(() => window.testFailurePaths());
	assert.ok(failure.deviceLoss.reason, 'a real device loss is observed');
	assert.equal(failure.deviceLoss.message, 'Device was destroyed.', 'the loss reason is reported');
	assert.deepEqual(failure.deviceLoss.released, ['geometry', 'nodes', 'objects'], 'device loss releases every packed buffer');
	assert.ok(failure.deviceLoss.bytes.geometry > 0, 'the lost device had packed bytes');
	assert.equal(failure.deviceLoss.pendingUpdateDropped, true, 'a pending update at device loss does not replace storage');
	assert.equal(failure.deviceLoss.pendingResolved, true, 'a pending update at device loss resolves');
	assert.equal(failure.depth.rejected, true, 'an over-depth build is refused');
	assert.match(failure.depth.error, /depth|stack/i, 'the depth error names the traversal stack');
	assert.deepEqual(failure.depth.released, ['geometry', 'nodes', 'objects'], 'the failed rebuild releases the previous scratch');

	assert.equal(errors.length, 0, `browser errors: ${errors.join('; ')}`);
	await writeFile(join(output, 'bv1.json'), JSON.stringify({ rays, getVertex: true, triangleIndices: ti, identity, fixture, failure, errors }, null, 2));
	await page.close();
} finally {
	await browser.close();
}
console.log('BV1 fixture OK');
