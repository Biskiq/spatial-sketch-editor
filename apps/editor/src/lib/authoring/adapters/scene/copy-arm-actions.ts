import type { ObjectTile } from './shape/armed-tile';
import type {
	ArmedAssemblyCopy,
	ArmedFormCopy,
	SceneCandidate,
	ScenePlacementSession,
} from './placement';

export interface CopyArmHost {
	readonly epoch: () => number;
	readonly ensureSession: () => ScenePlacementSession | null;
	readonly taskKind: () => string | undefined;
	readonly projectId: () => string;
	readonly activeTile: ObjectTile;
	/** Retire a catalogue/form/model arm, a Free draft and the tile's native arm. */
	prepareForSavedCopy(): void;
	/** Put the persistent tile back after a disarm; no other arm is retired. */
	restoreActiveTile(): void;
	setSessionFormCopy(copy: ArmedFormCopy | null): void;
	setSessionAssemblyCopy(copy: ArmedAssemblyCopy | null): void;
	bumpEpoch(): void;
	setArmedFormCopy(copy: ArmedFormCopy | null): void;
	setArmedAssemblyCopy(copy: ArmedAssemblyCopy | null): void;
	setArmedModelPresent(present: boolean): void;
	setCandidate(candidate: SceneCandidate | null): void;
	setReadyMessage(message: string | null): void;
	setMessage(message: string): void;
}

function armCopy(
	host: CopyArmHost,
	copy: ArmedFormCopy | ArmedAssemblyCopy,
	kind: 'form' | 'assembly',
): boolean {
	const current = host.ensureSession();
	if (current === null) return false;
	host.prepareForSavedCopy();
	if (kind === 'form') {
		host.setSessionFormCopy(copy as ArmedFormCopy);
		host.setArmedAssemblyCopy(null);
	} else {
		host.setSessionAssemblyCopy(copy as ArmedAssemblyCopy);
		host.setArmedFormCopy(null);
	}
	host.bumpEpoch();
	if (kind === 'form') host.setArmedFormCopy(copy as ArmedFormCopy);
	else host.setArmedAssemblyCopy(copy as ArmedAssemblyCopy);
	host.setArmedModelPresent(false);
	host.setCandidate(null);
	host.setReadyMessage(
		`${copy.item.name} is ready: click where it goes, or enter an exact position.`,
	);
	host.setMessage(`${copy.item.name} is ready: click where it goes, or enter an exact position.`);
	return true;
}

/** Arm one saved form on the live Place session. */
export function armFormCopy(host: CopyArmHost, copy: ArmedFormCopy): boolean {
	return armCopy(host, copy, 'form');
}

/** Disarm a saved form without closing Place or the panel. */
export function clearFormCopy(host: CopyArmHost): void {
	host.setSessionFormCopy(null);
	host.bumpEpoch();
	host.setArmedFormCopy(null);
	host.restoreActiveTile();
	host.setReadyMessage(null);
	host.setMessage('The saved copy is no longer armed.');
}

/**
 * Arm one saved assembly. The caller captures the epoch before its async
 * library read, so a tile, form, model, Escape or task close that happens
 * meanwhile makes the completed read stale instead of arming it.
 */
export function armAssemblyCopy(
	host: CopyArmHost,
	copy: ArmedAssemblyCopy,
	epoch: number,
): boolean {
	if (epoch !== host.epoch()) return false;
	if (host.ensureSession() === null || epoch !== host.epoch()) return false;
	if (host.taskKind() !== 'place-object') return false;
	return armCopy(host, copy, 'assembly');
}

/** Disarm a saved assembly without closing Place or the panel. */
export function clearAssemblyCopy(host: CopyArmHost): void {
	host.setSessionAssemblyCopy(null);
	host.bumpEpoch();
	host.setArmedAssemblyCopy(null);
	host.restoreActiveTile();
	host.setReadyMessage(null);
	host.setMessage('The saved object is no longer armed.');
}
