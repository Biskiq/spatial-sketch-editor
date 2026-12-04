/**
 * Candidate and state mechanics for the one group-copy placement session.
 *
 * The preview and acceptance builder, origin resolution and lease state live
 * here; the session in `group-copy-placement-session.ts` owns the public
 * lifecycle and presentation. There is still one candidate authority.
 */
import type { AuthoringIntent } from '@portfolio/project-model/f4';
import type { SceneEntity, Vec3 } from '@portfolio/project-model/scene';
import type { SceneGroupCopyOrigin } from '@portfolio/project-model/scene-planning';
import {
	prepareGroupCopyCandidate,
	qualifySceneFixtureMount,
	shippedAssetGrantRefusal,
	type SceneFixtureMountWitness,
} from '@portfolio/project-model/scene-planning';
import type { GestureAcquisition } from '$lib/authoring/stage/stage-adapter-host';
import { snapDraftingPlacement } from '$lib/authoring/stage/stage-adapter-host';
import { nextGroupName } from './group-names';
import type { ArmedGroupCopy } from './group-copy-arm';
import type {
	GroupCopyCandidate,
	GroupCopyMountEvidence,
	GroupCopyOutcome,
	GroupCopyPlacementPorts,
	GroupCopyPointer,
} from './group-copy-contract';
import { resolveArm, type ResolvedArm } from './group-copy-arm-resolution';
import { creatorWords, pointerRefusal, type GroupCopyRefusal } from './group-copy-refusals';
import { mountLabel } from './group-copy-presentation';
import { FRAME, PROJECT_WORLD } from './scene-placement-support';

const MOUNT_ARITHMETIC = 1e-9;
const WALL_MAX_NORMAL_Y = 0.2;

export type CapturedIdentities = {
	readonly entityIds: readonly string[];
	readonly clusterId: string;
};

type DisplayProposal = { readonly members: readonly SceneEntity[] };

export type SessionState = {
	readonly ports: GroupCopyPlacementPorts;
	readonly mint: () => string;
	armed: ArmedGroupCopy | null;
	resolved: ResolvedArm | null;
	captured: CapturedIdentities | null;
	lease: GestureAcquisition | null;
	candidate: GroupCopyCandidate | null;
	proposal: DisplayProposal | null;
	refusal: GroupCopyRefusal | null;
};

export function releaseLease(state: SessionState): void {
	if (state.lease !== null && state.lease.kind === 'granted') state.lease.lease.release();
	state.lease = null;
}

export function live(state: SessionState): boolean {
	return state.lease !== null && state.lease.kind === 'granted' && state.lease.lease.active;
}

export function withdraw(state: SessionState): void {
	releaseLease(state);
	state.candidate = null;
	state.proposal = null;
	state.refusal = null;
}

export function disarm(state: SessionState): void {
	withdraw(state);
	state.armed = null;
	state.resolved = null;
	state.captured = null;
}

export function currentArm(state: SessionState): ResolvedArm | null {
	if (state.armed === null) return null;
	const resolution = resolveArm(state.armed, state.ports.read());
	if (resolution.kind === 'refused') {
		state.resolved = null;
		state.refusal = resolution.refusal;
		return null;
	}
	state.resolved = resolution.arm;
	return state.resolved;
}

export function capturedIdentities(state: SessionState, memberCount: number): CapturedIdentities {
	if (state.captured === null) {
		state.captured = {
			entityIds: Array.from({ length: memberCount }, () => `entity-${state.mint()}`),
			clusterId: `cluster-${state.mint()}`,
		};
	}
	return state.captured;
}

export function refuse(
	state: SessionState,
	code: string,
	message: string,
	at: Vec3 | null,
): GroupCopyOutcome {
	state.candidate = null;
	state.proposal = null;
	state.refusal = { code, message, at };
	return { kind: 'refused', code, message };
}

type MountQualification =
	| { readonly kind: 'qualified'; readonly witness?: SceneFixtureMountWitness }
	| GroupCopyOutcome;

/** Admit the armed fixture only through the one support predicate. */
function qualifyMountEvidence(
	state: SessionState,
	arm: ResolvedArm,
	pointer: GroupCopyPointer,
	mount: GroupCopyMountEvidence | undefined,
): MountQualification {
	let mountWitness: SceneFixtureMountWitness | undefined;
	const installed = arm.copy.fixture;
	if (installed !== undefined) {
		if (mount === undefined) {
			return refuse(
				state,
				'mount-unqualified',
				'This Stage cannot measure a fixture mount.',
				pointer.point,
			);
		}
		if (mount.kind === 'refused') return refuse(state, mount.code, mount.message, pointer.point);
		if (mount.witness.fixtureId !== installed.id) {
			return refuse(
				state,
				'mount-unqualified',
				'The mount evidence names another fixture.',
				pointer.point,
			);
		}
		const qualified = qualifySceneFixtureMount(mount.witness);
		if (qualified.kind === 'refused') {
			return refuse(state, qualified.code, qualified.message, pointer.point);
		}
		mountWitness = mount.witness;
	}

	return mountWitness === undefined
		? { kind: 'qualified' }
		: { kind: 'qualified', witness: mountWitness };
}

export function buildCandidate(
	state: SessionState,
	arm: ResolvedArm,
	pointer: GroupCopyPointer,
	snappedStep: number | null,
	mount: GroupCopyMountEvidence | undefined,
): GroupCopyOutcome {
	const source = state.ports.read();
	const preparedFor = {
		revisionId: state.ports.acceptedRevisionId(),
		sourceContentId: source.sourceContentId,
	};
	const mode = arm.copy.origin;
	const visibleSupport = mode === 'support' ? pointer.support : null;
	const step = snappedStep !== null && snappedStep > 0 ? snappedStep : null;
	// A fixture is admitted only by the one support predicate, run here on the
	// exact evidence the Stage measured and re-run again at press. A saved group
	// carries no fixture facts, so none of this applies to it.
	const qualification = qualifyMountEvidence(state, arm, pointer, mount);
	if (qualification.kind !== 'qualified') return qualification;
	const mountWitness = qualification.witness;
	let origin: SceneGroupCopyOrigin;
	let yaw = 0;
	if (mode === 'wall') {
		const normal = pointer.wallNormal;
		if (
			normal === null ||
			!normal.every(Number.isFinite) ||
			Math.abs(normal[1]) > WALL_MAX_NORMAL_Y
		) {
			return refuse(state, 'not-a-wall', 'Point at a wall', pointer.point);
		}
		origin =
			mountWitness === undefined
				? { kind: 'wall', position: [pointer.point[0], pointer.point[1], pointer.point[2]] }
				: {
						kind: 'wall',
						position: [
							mountWitness.frame.origin[0],
							mountWitness.frame.origin[1],
							mountWitness.frame.origin[2],
						],
					};
		yaw =
			mountWitness === undefined
				? Math.atan2(normal[0], normal[2])
				: Math.atan2(mountWitness.frame.normal[0], mountWitness.frame.normal[2]);
	} else if (mode === 'support') {
		// The visible support Place would commit: already snapped and pinned to
		// the witness the creator saw, never the raw ray hit or a re-snap.
		if (visibleSupport === null) {
			const words = pointerRefusal('support');
			return refuse(state, words.code, words.message, pointer.point);
		}
		origin = {
			kind: 'support',
			worldXZ: [visibleSupport.x, visibleSupport.z],
			choice: visibleSupport.choice,
		};
	} else {
		// A picked underside qualifies its own floor context. Preserve its
		// refusal when no unique floor can be chosen beneath it.
		const floor = pointer.overheadFloor;
		if (floor?.kind === 'refused') return refuse(state, floor.code, floor.message, pointer.point);
		if (mountWitness !== undefined) {
			const support = mountWitness.support;
			if (support === null) {
				return refuse(
					state,
					'mount-unqualified',
					'The ceiling fixture resolved no support witness.',
					pointer.point,
				);
			}
			// The planner first resolves the floor under the mount and then the
			// overhead above it. Its choice input is a floor choice, never the
			// overhead order key the witness certifies. Prefer the picked floor
			// context; otherwise let a unique floor resolve.
			const choice = floor ?? pointer.support?.choice;
			origin = {
				kind: 'overhead',
				worldXZ: [mountWitness.frame.origin[0], mountWitness.frame.origin[2]],
				...(choice === undefined ? {} : { choice }),
			};
		} else {
			const snapped = snapDraftingPlacement([pointer.point[0], pointer.point[2]], step);
			const choice = floor ?? pointer.support?.choice;
			origin = {
				kind: 'overhead',
				worldXZ: [snapped.x, snapped.z],
				...(choice === undefined ? {} : { choice }),
			};
		}
	}
	const identities = capturedIdentities(state, arm.template.members.length);
	const name = nextGroupName(source.scene, arm.name);
	let proposed: readonly SceneEntity[] = [];
	const prepared = prepareGroupCopyCandidate({
		context: {
			layout: source.layout,
			scene: source.scene,
			sourceContentId: source.sourceContentId,
		},
		template: arm.template,
		name,
		origin,
		yaw,
		frame: FRAME,
		entityIds: identities.entityIds,
		clusterId: identities.clusterId,
		contacts: arm.contacts,
		definitions: source.definitions,
		onProposed: (members) => {
			proposed = members;
		},
	});
	if (prepared.kind === 'rejected') {
		const words = creatorWords({
			refusal: prepared,
			template: arm.template,
			entityIds: identities.entityIds,
			name,
		});
		state.candidate = null;
		state.proposal = proposed.length === 0 ? null : { members: proposed };
		state.refusal = { code: prepared.code, message: words, at: pointer.point };
		return { kind: 'refused', code: prepared.code, message: words };
	}
	if (mountWitness !== undefined && mountWitness.basis === 'overhead') {
		// The planner's own overhead host must be the one the witness certified:
		// same order key and elevation. A different floor context is not a mount.
		if (
			prepared.support === undefined ||
			(mountWitness.support !== null &&
				prepared.support.orderKey !== mountWitness.support.orderKey) ||
			Math.abs(prepared.support.elevation - mountWitness.frame.origin[1]) > MOUNT_ARITHMETIC
		) {
			return refuse(
				state,
				'mount-unqualified',
				'The placement resolved a different overhead host than the certified mount.',
				pointer.point,
			);
		}
	}
	const members = prepared.entityIds.flatMap((entityId) => {
		const entity = prepared.scene.entities.find((entry) => entry.id === entityId);
		return entity === undefined ? [] : [entity];
	});
	// The D8a grant rule is read here, before anything is committable. A held
	// asset or orphan lock that acceptance refuses must refuse the preview with
	// the same reason instead of drawing a ghost the install could never take.
	const grantRefusal = shippedAssetGrantRefusal(source.envelope, prepared.assets);
	if (grantRefusal !== null) {
		const words = creatorWords({
			refusal: grantRefusal,
			template: arm.template,
			entityIds: identities.entityIds,
			name,
		});
		state.candidate = null;
		state.proposal = members.length === 0 ? null : { members };
		state.refusal = { code: grantRefusal.code, message: words, at: pointer.point };
		return { kind: 'refused', code: grantRefusal.code, message: words };
	}
	const anchor: Vec3 =
		mountWitness !== undefined
			? [mountWitness.frame.origin[0], mountWitness.frame.origin[1], mountWitness.frame.origin[2]]
			: origin.kind === 'wall'
				? [origin.position[0], origin.position[1], origin.position[2]]
				: [
						origin.worldXZ[0],
						prepared.support?.elevation ?? visibleSupport?.elevation ?? pointer.point[1],
						origin.worldXZ[1],
					];
	const next: GroupCopyCandidate = {
		template: arm.template,
		name,
		origin,
		yaw,
		anchor,
		mount:
			mountWitness === undefined
				? mountLabel({ mode, layout: source.layout, anchor, evidence: prepared.support })
				: `${mountWitness.basis === 'wall' ? 'Rests on' : 'Hangs from'} ${mountWitness.surface}`,
		entityIds: [...identities.entityIds],
		clusterId: identities.clusterId,
		contacts: [...arm.contacts],
		preparedFor,
		members,
		...(mountWitness === undefined ? {} : { mountWitness }),
	};
	state.candidate = next;
	state.proposal = null;
	state.refusal = null;
	return { kind: 'candidate', candidate: next };
}
