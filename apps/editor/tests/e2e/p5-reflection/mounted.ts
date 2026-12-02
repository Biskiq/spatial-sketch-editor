import { mount } from 'svelte';
import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
import { createEmptyUnitEnvelope, createEmptyUnitSceneDocument, prepareUnitRuntime } from '@portfolio/project-model/units';
import { cameraFor, modelEntity, poses, readScenario } from '../d8c-probe/config';
import MountedWorld from './MountedWorld.svelte';

const scenario = readScenario(new URLSearchParams('candidate=wall-sconce&world=salon&view=close&state=off'));
const pose = poses(scenario);
const baseline = createEmptyWallFirstLayoutDocument();
const planned = planWallChain({
	baseline, points: scenario.world.points, close: true, height: scenario.world.height,
	thickness: scenario.world.wallThickness, capture: { nonce: 'p5-salon' }, levelId: baseline.levels[0]!.id,
});
if (planned.kind !== 'success') throw new Error('No accepted Salon fixture');
const projectId = 'p5-salon';
const envelope = await createEmptyUnitEnvelope({
	id: projectId, name: 'P5 Salon',
	acceptedRevision: { projectId, revisionId: 'p5-1' },
	layout: planned.document,
	scene: { ...createEmptyUnitSceneDocument(), entities: [modelEntity(scenario, pose)] },
});
const runtime = prepareUnitRuntime(envelope);
if (runtime.kind !== 'ready') throw new Error('P5 Salon was refused');
mount(MountedWorld, {
	target: document.body,
	props: {
		runtime,
		camera: cameraFor(scenario, pose),
		modelUrls: new Map([['probe-industrial_wall_sconce', '/probe-models/industrial_wall_sconce/probe-stripped.glb']]),
	},
});
