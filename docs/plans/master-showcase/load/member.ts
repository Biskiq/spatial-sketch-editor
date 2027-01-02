// Change the actual marked address, then prove which neighbours survived.
import assert from 'node:assert/strict';
import { EDIT_OBJECT_PARAMETRIC } from '@portfolio/project-model/scene-planning';
import {
	serializeProjectEnvelope,
	prepareUnitRuntime,
	readUnitEnvelopeForSave,
	captureUnitSave,
} from '@portfolio/project-model/units';
import { sceneEntityReference } from '$lib/authoring/adapters/scene/scene-placement-support';
import { createSceneEntityRepresentation } from '$lib/render/scene-entity-representation';
import { describeSceneRender } from '$lib/render/scene-render-description';
import { sceneFormSupport } from '$lib/render/scene-form-support';
import { createGeometryStore } from '$lib/render/resources/geometry-store';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { boot } from './author';
import { fixture, shell, folio } from './workload';
import { report, digest } from './meta';

const rows = [];
const layout = shell();
for (const n of [1, 2, 3, 6, 0] as const) {
	const env = await fixture(
		{ cases: 6, kind: 'repeat', rowsPerRoot: n || 6, extras: n ? undefined : 'beds' },
		layout,
	);
	const { host, accept } = await boot(env, { member: true });
	const geometry = createGeometryStore(),
		store = createMaterialStore();
	const view = createSceneEntityRepresentation({ geometry, store, onRoot: () => {} });
	function describe(source: typeof env) {
		const runtime = prepareUnitRuntime(source);
		assert(runtime.kind === 'ready' && !runtime.issues.length);
		return describeSceneRender(runtime.runtimeScene, sceneFormSupport);
	}
	const original = describe(env);
	const root = original.items.find((i) => i.component?.id === folio)!.component!.rootId;
	view.update(original);
	const samples = [];
	for (let i = 0; i < 8; i++) {
		const before = host.current();
		const suppressed = i % 2 === 0;
		const timing = await accept({
			version: 1,
			kind: EDIT_OBJECT_PARAMETRIC,
			operationId: 'edit-' + i,
			expectedRevision: before.revision,
			targets: [sceneEntityReference(root, before.source.units.scene.header.contentRevision)],
			allocatedIds: [{ kind: 'object-definition-revision', id: 'revision-' + i }],
			capturedInputs: [],
			payload: {
				action: 'set-repeat-member-suppressed',
				repeatId: 'case-2-row-2',
				memberId: folio,
				suppressed,
			},
		});
		const after = host.current();
		const saved = await captureUnitSave({
			snapshot: host.acceptedSnapshot(),
			operationId: 'capture-' + i,
			precondition: { kind: 'create-only' },
		});
		assert(saved.kind === 'captured');
		const read = await readUnitEnvelopeForSave(saved.capture.canonicalJson);
		assert(read.kind === 'read');
		const desc = describe(read.envelope);
		const patch = view.update(desc);
		const expected = original.items.filter((item) => !suppressed || item.component?.id !== folio);
		assert.deepStrictEqual(
			desc.items.map((item) => [item.id, item.component?.id, item.transform]),
			expected.map((item) => [item.id, item.component?.id, item.transform]),
		);
		assert.equal((await host.undo()).kind, 'restored');
		assert.equal(host.current().canonicalJson, before.canonicalJson);
		assert.equal((await host.redo()).kind, 'restored');
		assert.equal(host.current().canonicalJson, after.canonicalJson);
		samples.push({
			...timing,
			suppressed,
			retained: patch.retained,
			built: patch.built,
			bytes: Buffer.byteLength(saved.capture.canonicalJson),
		});
	}
	rows.push({
		root,
		n,
		initialItems: original.items.length,
		sha256: digest(serializeProjectEnvelope(env)),
		samples,
	});
	console.log(n, samples.slice(2, 4));
	view.dispose();
	geometry.dispose();
	store.dispose();
}
report('/tmp/house-member.json', rows);
