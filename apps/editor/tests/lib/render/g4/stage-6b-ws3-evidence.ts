/**
 * G4 Stage 6b WS3 · production-path evidence.
 *
 * Drives the production optical client, coordinator, scene host, caustic
 * controller, publication binding and trace host through the real bounded
 * worker payload boundary (encode/decode per request and page) using the
 * in-process production harness. It is not a browser/M2 hardware qualification;
 * see docs/qa/g4-stage-6b/ws3-evidence.md for the boundary and handoff.
 */
import { execFileSync } from 'node:child_process';
import { PerspectiveCamera } from 'three';
import { MAX_BOUNDED_PAGE_BYTES } from '$lib/render/optics/bounded-protocol';
import { encodePackedPayload } from '$lib/render/optics/payload';
import { surfaceShading } from '$lib/render/transport/shading';
import type { TraceJob } from '$lib/render/transport/host';
import {
	CAUSTIC_TRACE_CONTRACT,
	CAUSTIC_TRACE_REFERENCE_CONTRACT,
	buildCausticPublication,
} from '$lib/render/g4/publication';
import { createCausticGenerationStore } from '$lib/render/g4/resident-generation';
import {
	loadStage3cWitness,
	witnessBindingIdentity,
	witnessPublication,
} from './stage-3c-fixtures';
import type { CausticOutcome } from '$lib/render/g4/caustic-producer';
import { STAGE3C_EPOCH } from './stage-3c-fixtures';
import { SMALL_BUDGET, setup, until } from './stage-6a-worker-harness';

type Transfer = {
	requests: number;
	requestBytes: number;
	responseBytes: number;
	pages: number;
	requestSchemaBytes: number;
	responseSchemaBytes: number;
};

function transferOf(state: ReturnType<typeof setup>, producer: string): Transfer {
	const transfers = state.queries.stats().transfers as Record<string, Transfer>;
	return (
		transfers[producer] ?? {
			requests: 0,
			requestBytes: 0,
			responseBytes: 0,
			pages: 0,
			requestSchemaBytes: 0,
			responseSchemaBytes: 0,
		}
	);
}

function transferTotals(transfer: Transfer) {
	return {
		...transfer,
		requestTotalBytes: transfer.requestBytes + transfer.requestSchemaBytes,
		responseTotalBytes: transfer.responseBytes + transfer.responseSchemaBytes,
	};
}

function traceJob(state: ReturnType<typeof setup>, key: string, caustic?: TraceJob['caustic']): TraceJob {
	const camera = new PerspectiveCamera(45, 4 / 3, 0.1, 50);
	camera.position.set(1.5, 1.4, 2);
	camera.lookAt(-1, 0.9, 0);
	camera.updateMatrixWorld(true);
	const shading = [
		[state.floorMaterial.uuid, surfaceShading(state.floorMaterial, [0.5, 0.5, 0.5])],
		[state.mirrorMaterial.uuid, surfaceShading(state.mirrorMaterial, [0, 0, 0])],
	] as TraceJob['shading'];
	return {
		view: {
			key,
			width: 24,
			height: 18,
			inverseProjection: camera.projectionMatrixInverse.elements.slice(),
			world: camera.matrixWorld.elements.slice(),
		},
		sources: state.sources,
		shading,
		passes: [1],
		...(caustic ? { caustic } : {}),
	};
}

function encodedBytes(value: unknown) {
	const encoded = encodePackedPayload(value, MAX_BOUNDED_PAGE_BYTES);
	const binaryBytes = encoded.buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0);
	const schemaBytes = new TextEncoder().encode(JSON.stringify(encoded.schema)).byteLength;
	return { binaryBytes, schemaBytes, totalBytes: binaryBytes + schemaBytes };
}

function witnessEncodedComparison(witness: Awaited<ReturnType<typeof loadStage3cWitness>>) {
	const inlinePublication = witnessPublication(witness);
	if (inlinePublication.trace.contract !== CAUSTIC_TRACE_CONTRACT)
		throw new Error('expected inline witness trace');
	const inline = encodedBytes(inlinePublication.trace);

	const store = createCausticGenerationStore();
	const outcome: Extract<CausticOutcome, { status: 'published' }> = {
		status: 'published',
		epoch: STAGE3C_EPOCH,
		sourcesKey: 'sky',
		candidate: {
			readback: witness.readback,
			field: witness.field,
			mesh: witness.mesh,
			bindings: witness.bindings,
		},
		identity: witness.identity,
		reflectance: [...witness.reflectance].map(([id, entry]) => [
			id,
			{ rho: [entry.rho[0], entry.rho[1], entry.rho[2]] },
		]),
		casterKey: 'mirror',
		maxCasterRoughness: 0.04,
		report: { cellSizeM: 0.84 } as never,
	};
	const descriptor = store.install(outcome, STAGE3C_EPOCH);
	const resident = buildCausticPublication(
		{ generation: descriptor },
		{
			...witnessBindingIdentity(witness),
			surface: 'stage',
			viewKey: 'cabinet-view',
			width: 64,
			height: 48,
		},
	);
	if (!resident.ok) throw new Error(`resident witness publication failed: ${resident.reason}`);
	if (resident.publication.trace.contract !== CAUSTIC_TRACE_REFERENCE_CONTRACT)
		throw new Error('expected resident trace reference');
	const reference = encodedBytes(resident.publication.trace);
	store.dispose();
	return {
		inlineTrace: inline,
		referenceTrace: reference,
		referenceReductionFactor: Number((inline.totalBytes / Math.max(1, reference.totalBytes)).toFixed(1)),
		referenceBinaryBytes: reference.binaryBytes,
		descriptorResidentBytes: descriptor.residentBytes,
	};
}

export async function runStage6bWs3Evidence() {
	const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
	const sourceBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
		encoding: 'utf8',
	}).trim();
	const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
	if (dirty.length > 0)
		throw new Error(`WS3 evidence requires a clean worktree at the source commit:\n${dirty}`);

	// Production worker path: publish by descriptor, trace by generation id over
	// four independent tile views, hold memoized publication/shading over repeated
	// frames, then release on supersession and observe disposal.
	const state = setup();
	const production: Record<string, unknown> = {};
	try {
		await state.settle();
		for (let i = 0; i < 4; i++) state.frame();
		await until(() => state.controller.stats().published === 1, 'first publication');
		const first = state.frame();
		if (first.state !== 'valid') throw new Error(`first frame not valid: ${first.state}`);
		const publication = state.binding.current();
		if (!publication || publication.trace.contract !== CAUSTIC_TRACE_REFERENCE_CONTRACT)
			throw new Error('expected resident trace reference');
		const trace = publication.trace;
		const initialController = state.controller.stats();
		const initialCausticTransfer = transferOf(state, 'g4-caustic');
		const workerEventsAfterInstall = state.generationEvents().map((event) => ({
			event: event.event,
			generationId: event.generationId,
			reason: event.reason ?? null,
			stats: event.stats,
		}));
		const initialDescriptor = {
			contract: trace.contract,
			generationId: trace.generationId,
			epochKey: trace.epochKey,
			publicationVersion: trace.publicationVersion,
			qualified: trace.qualified,
			diagnostic: trace.diagnostic,
			labels: [...trace.labels],
			reflectanceEntries: trace.reflectance.length,
			responseByCellCells: trace.responseByCell ? Object.keys(trace.responseByCell).length : 0,
			uStorePresent: trace.uStore !== null,
			publicationEstimatedBytes: publication.estimatedBytes,
		};

		// Repeated presentation frames reuse the publication and shading tables.
		const beforeRepeats = state.binding.status();
		const repeats = 12;
		for (let i = 0; i < repeats; i++) state.frame();
		const afterRepeats = state.binding.status();
		const repeatedController = state.controller.stats();
		const repeatedCaustic = transferOf(state, 'g4-caustic');

		// Four independent tile trace requests reference the resident generation by ID.
		const tracePasses: Array<{
			key: string;
			status: string;
			ownedPixels: number | null;
			publicationVersion: string | null;
			labels: string[];
		}> = [];
		for (let i = 0; i < 4; i++) {
			const key = `ws3-tile-${i}`;
			const outcome = await state.queries.trace(traceJob(state, key, trace), () => {});
			tracePasses.push({
				key,
				status: outcome.status,
				ownedPixels: outcome.status === 'pass' ? (outcome.pass.g4?.ownedPixels ?? 0) : null,
				publicationVersion:
					outcome.status === 'pass' ? (outcome.pass.g4?.publicationVersion ?? null) : null,
				labels: outcome.status === 'pass' ? [...outcome.pass.labels] : [],
			});
		}
		const traceTransfer = transferOf(state, 'g3-trace');
		const afterTraces = state.controller.stats();

		// Supersession: a non-caster edit releases the generation fail-closed.
		const oldGenerationId = trace.generationId;
		state.mirrorMaterial.roughness = 0.6;
		const withheld = state.frame();
		await until(() => state.controller.stats().absent === 1, 'rough mirror absent');
		await until(
			() => state.generationEvents().some((event) => event.event === 'released'),
			'generation release',
		);
		await until(
			() => state.controller.stats().pendingReleases === 0,
			'release acknowledged by worker',
		);
		const releaseEvents = state.generationEvents().map((event) => ({
			event: event.event,
			generationId: event.generationId,
			reason: event.reason ?? null,
			stats: event.stats,
		}));
		const obsolete = await state.queries.trace(traceJob(state, 'ws3-tile-obsolete', trace), () => {});
		const baseline = await state.queries.trace(traceJob(state, 'ws3-tile-baseline'), () => {});
		const obsoleteLabels =
			obsolete.status === 'pass' ? [...obsolete.pass.labels] : [`status:${obsolete.status}`];
		const radianceEqual =
			obsolete.status === 'pass' && baseline.status === 'pass'
				? JSON.stringify(obsolete.pass.radiance) === JSON.stringify(baseline.pass.radiance)
				: false;

		production.source = {
			harness: 'in-process production worker boundary (stage-6a-worker-harness)',
			budget: SMALL_BUDGET,
			isM2HardwareQualification: false,
		};
		const report = initialController.lastReport;
		const reportMemory = report?.memory ?? null;
		production.publication = {
			descriptor: initialDescriptor,
			firstFrame: {
				state: first.state,
				publicationVersion: publication.version,
				publicationBuilds: first.publicationBuilds,
				publicationReuses: first.publicationReuses,
			},
			controller: {
				starts: initialController.starts,
				published: initialController.published,
				absent: initialController.absent,
				withheld: initialController.withheld,
				cancelled: initialController.cancelled,
				superseded: initialController.superseded,
				failed: initialController.failed,
				staleRejected: initialController.staleRejected,
				running: initialController.running,
				generationId: initialController.generationId,
				residentBytes: initialController.residentBytes,
				releasedGenerations: initialController.releasedGenerations,
				acknowledgedReleases: initialController.acknowledgedReleases,
				releaseFailures: initialController.releaseFailures,
				pendingReleases: initialController.pendingReleases,
				releaseRequests: initialController.releaseRequests,
				releaseAttempts: initialController.releaseAttempts,
				shadingMemo: initialController.shadingMemo,
				lastStatus: initialController.lastStatus,
				lastReason: initialController.lastReason,
			},
			producer: report
				? {
						cellSizeM: report.cellSizeM,
						roots: report.roots,
						receiverLeaves: reportMemory?.receiverLeaves ?? null,
						fieldBytes: reportMemory?.fieldBytes ?? null,
						storeMomentBytes: reportMemory?.storeMomentBytes ?? null,
						reconstruction: report.reconstruction,
						labels: report.labels,
					}
				: null,
			causticTransfer: transferTotals(initialCausticTransfer),
			workerGenerationEvents: workerEventsAfterInstall,
		};
		production.repeatedFrames = {
			frames: repeats,
			publicationBuildsDelta: afterRepeats.publicationBuilds - beforeRepeats.publicationBuilds,
			publicationReusesDelta: afterRepeats.publicationReuses - beforeRepeats.publicationReuses,
			shadingBuildsDelta:
				repeatedController.shadingMemo.builds - initialController.shadingMemo.builds,
			shadingReusesDelta:
				repeatedController.shadingMemo.reuses - initialController.shadingMemo.reuses,
			causticRequestsDelta: repeatedCaustic.requests - initialCausticTransfer.requests,
			shadingMemo: repeatedController.shadingMemo,
		};
		production.tileTrace = {
			tiles: 4,
			passes: tracePasses,
			transfer: transferTotals(traceTransfer),
			controllerStats: {
				generationId: afterTraces.generationId,
				residentBytes: afterTraces.residentBytes,
				shadingMemo: afterTraces.shadingMemo,
			},
			note: 'Worker generation resolver/reuse totals after these tiles are recorded on the release event stats below (resolverCalls/resolverHits/runtimeBuilds/runtimeReuses).',
		};
		production.lifecycle = {
			oldGenerationId,
			withheldState: withheld.state,
			releaseRequests: state.controller.stats().releaseRequests,
				releasedGenerations: state.controller.stats().releasedGenerations,
			acknowledgedReleases: state.controller.stats().acknowledgedReleases,
			releaseFailures: state.controller.stats().releaseFailures,
			pendingReleases: state.controller.stats().pendingReleases,
			releaseAttempts: state.controller.stats().releaseAttempts,
			events: releaseEvents,
			obsoleteReference: {
				labels: obsoleteLabels,
				radianceEqualsNoG4Baseline: radianceEqual,
			},
		};
	} finally {
		state.dispose();
	}

	const witness = await loadStage3cWitness();
	const comparison = witnessEncodedComparison(witness);

	return {
		workStream: 'G4 Stage 6b WS3 · Resident Generation and Publication',
		generatedAtUtc: new Date().toISOString(),
		sourceCommit,
		sourceBranch,
		hardwareQualification: {
			m2Run: false,
			reason:
				'M2 hardware qualification was not run: WS6-measure holds exclusive M2 access to avoid concurrent hardware-sensitive measurement. Production-path evidence here uses the in-process real worker boundary with actual payload encode/decode and WS0 telemetry counters.',
		},
		production,
		witnessEncodedComparison: comparison,
	};
}
