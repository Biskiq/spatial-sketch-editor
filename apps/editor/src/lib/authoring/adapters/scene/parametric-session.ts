import {
	MAX_OBJECT_BINDINGS,
	MAX_OBJECT_PARAMETERS,
	bindingTargetKey,
	componentForm,
	evaluateObjectDefinition,
	type EvaluatedObjectDefinition,
	type ObjectAffineTerm,
	type ObjectBinding,
	type ObjectBindingTarget,
	type ObjectDefinition,
	type ObjectLinearRepeat,
	type ObjectParameter,
	type SceneAssemblyEntity,
} from '@portfolio/project-model/scene-planning';
import type { StageAdapterServices, StageGhostMesh } from '$lib/authoring/stage/stage-adapter-host';
import { assemblyOf } from './assembly-commands';
import {
	buildInitialRepeatDraft,
	buildParametricIntent,
	prepareParametricPreview,
	type ParametricTaskFocus,
	type RepeatDraft,
} from './parametric-session-draft';

export type { ParametricTaskFocus, RepeatDraft };

let pendingFocus: ParametricTaskFocus | null = null;
export function requestParametricFocus(focus: ParametricTaskFocus | null): void {
	pendingFocus = focus;
}
export function consumeParametricFocus(): ParametricTaskFocus | null {
	const value = pendingFocus;
	pendingFocus = null;
	return value;
}

export type ParametricSessionState = {
	readonly mode: 'parameters' | 'repeat';
	readonly rootId: string;
	readonly rootName: string;
	readonly definition: ObjectDefinition;
	readonly parameters: readonly ObjectParameter[];
	readonly bindings: readonly ObjectBinding[];
	readonly repeats: readonly ObjectLinearRepeat[];
	readonly repeatDraft: RepeatDraft | null;
	readonly evaluated: EvaluatedObjectDefinition | null;
	readonly dirty: boolean;
	readonly refusal: string | null;
	readonly focusedTarget: ObjectBindingTarget | null;
};

export type ParametricApplyOutcome =
	| { readonly kind: 'applied' }
	| { readonly kind: 'refused'; readonly message: string };

export class ParametricSessionController {
	private mode: 'parameters' | 'repeat' = 'parameters';
	private root: SceneAssemblyEntity | null = null;
	private baseDefinition: ObjectDefinition | null = null;
	private capturedRevision: {
		readonly projectId: string;
		readonly revisionId: string;
		readonly sceneRevision: string;
	} | null = null;
	private parameters: ObjectParameter[] = [];
	private bindings: ObjectBinding[] = [];
	private repeatDraft: RepeatDraft | null = null;
	private focusedTarget: ObjectBindingTarget | null = null;
	private evaluated: EvaluatedObjectDefinition | null = null;
	private refusal: string | null = null;
	private proposal: ReturnType<
		StageAdapterServices['stage']['session']['registerProposal']
	> | null = null;
	private readonly listeners = new Set<() => void>();

	constructor(private readonly services: StageAdapterServices) {}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private notify(): void {
		for (const listener of this.listeners) listener();
		this.services.stage.notifySurfaceChange();
	}

	open(
		mode: 'parameters' | 'repeat',
		rootId: string | null,
		componentId: string | null = null,
	): boolean {
		const focus = consumeParametricFocus();
		if (rootId === null) return false;
		const snapshot = this.services.stage.snapshot();
		const assembly = assemblyOf(snapshot, rootId);
		if (assembly === null) return false;

		this.mode = mode;
		this.root = assembly.root;
		this.baseDefinition = assembly.definition;
		this.capturedRevision = {
			projectId: snapshot.acceptedRevision.projectId,
			revisionId: snapshot.acceptedRevision.revisionId,
			sceneRevision: snapshot.domain.unitRevisions.scene,
		};
		this.parameters = (assembly.definition.parameters ?? []).map((p) => ({ ...p }));
		this.bindings = (assembly.definition.bindings ?? []).map((b) => ({
			...b,
			target: { ...b.target },
			expression:
				b.expression.kind === 'integer-parameter'
					? { ...b.expression }
					: { ...b.expression, terms: b.expression.terms.map((t) => ({ ...t })) },
		}));
		this.focusedTarget = focus?.kind === 'parameters' ? (focus.target ?? null) : null;
		this.repeatDraft =
			mode === 'repeat' ? buildInitialRepeatDraft(assembly.definition, componentId, focus) : null;

		if (this.proposal !== null && this.proposal.active) this.proposal.release();
		this.proposal = this.services.stage.session.registerProposal({
			owner: mode === 'parameters' ? 'scene-parameters' : 'scene-repeat',
			reason: 'Apply or discard the parametric assembly edit first.',
		});
		this.replan();
		return true;
	}

	state(): ParametricSessionState | null {
		if (this.root === null || this.baseDefinition === null) return null;
		return {
			mode: this.mode,
			rootId: this.root.id,
			rootName: this.root.name,
			definition: this.baseDefinition,
			parameters: this.parameters,
			bindings: this.bindings,
			repeats: this.baseDefinition.repeats ?? [],
			repeatDraft: this.repeatDraft,
			evaluated: this.evaluated,
			dirty: this.dirty(),
			refusal: this.refusal,
			focusedTarget: this.focusedTarget,
		};
	}

	private dirty(): boolean {
		if (this.baseDefinition === null) return false;
		if (this.mode === 'parameters') {
			return (
				JSON.stringify(this.parameters) !== JSON.stringify(this.baseDefinition.parameters ?? []) ||
				JSON.stringify(this.bindings) !== JSON.stringify(this.baseDefinition.bindings ?? [])
			);
		}
		if (this.repeatDraft === null) return false;
		if (this.repeatDraft.mode === 'create') return true;
		const orig = (this.baseDefinition.repeats ?? []).find(
			(r) => r.id === this.repeatDraft!.repeatId,
		);
		if (orig === undefined) return false;
		return (
			orig.name !== this.repeatDraft.name ||
			orig.axis !== this.repeatDraft.axis ||
			orig.spacing !== this.repeatDraft.spacing ||
			orig.members.length !== this.repeatDraft.count ||
			JSON.stringify(orig.origin) !== JSON.stringify(this.repeatDraft.origin)
		);
	}

	private replan(): void {
		if (this.root === null || this.baseDefinition === null) {
			this.evaluated = null;
			this.refusal = 'No active object.';
			this.notify();
			return;
		}
		if (!this.dirty()) {
			const baseline = evaluateObjectDefinition(this.baseDefinition);
			if (baseline.kind === 'invalid') {
				this.evaluated = null;
				this.refusal = baseline.message;
			} else {
				this.evaluated = baseline;
				this.refusal = null;
			}
			this.notify();
			return;
		}
		const preview = prepareParametricPreview({
			snapshot: this.services.stage.snapshot(),
			rootId: this.root.id,
			mode: this.mode,
			baseDefinition: this.baseDefinition,
			parameters: this.parameters,
			bindings: this.bindings,
			repeatDraft: this.repeatDraft,
		});
		this.evaluated = preview.evaluated;
		this.refusal = preview.refusal;
		this.notify();
	}

	addParameter(type: 'length' | 'integer'): void {
		if (this.parameters.length >= MAX_OBJECT_PARAMETERS) return;
		const id = crypto.randomUUID();
		const index = this.parameters.length + 1;
		this.parameters = [
			...this.parameters,
			type === 'length'
				? { id, name: `Length ${index}`, type: 'length', value: 1, min: 0.01, max: 10 }
				: { id, name: `Count ${index}`, type: 'integer', value: 3, min: 1, max: 32 },
		];
		this.replan();
	}

	updateParameter(id: string, patch: Partial<Omit<ObjectParameter, 'id' | 'type'>>): void {
		this.parameters = this.parameters.map((p) => (p.id === id ? { ...p, ...patch } : p));
		this.replan();
	}

	removeParameter(id: string): void {
		this.parameters = this.parameters.filter((p) => p.id !== id);
		this.replan();
	}

	setBinding(
		target: ObjectBindingTarget,
		expression:
			| { readonly kind: 'integer-parameter'; readonly parameterId: string }
			| {
					readonly kind: 'affine-length';
					readonly constant: number;
					readonly terms: readonly ObjectAffineTerm[];
			  },
	): void {
		const key = bindingTargetKey(target);
		const existing = this.bindings.find((b) => bindingTargetKey(b.target) === key);
		const normalized =
			expression.kind === 'integer-parameter'
				? expression
				: {
						kind: 'affine-length' as const,
						constant: expression.constant,
						terms: [...expression.terms].sort((a, b) =>
							a.parameterId < b.parameterId ? -1 : a.parameterId > b.parameterId ? 1 : 0,
						),
					};
		if (existing !== undefined) {
			this.bindings = this.bindings.map((b) =>
				b.id === existing.id ? { ...b, expression: normalized } : b,
			);
		} else if (this.bindings.length < MAX_OBJECT_BINDINGS) {
			this.bindings = [
				...this.bindings,
				{ id: crypto.randomUUID(), target, expression: normalized },
			];
		}
		this.replan();
	}

	removeBinding(bindingId: string): void {
		this.bindings = this.bindings.filter((b) => b.id !== bindingId);
		this.replan();
	}

	updateRepeatDraft(patch: Partial<RepeatDraft>): void {
		if (this.repeatDraft === null) return;
		this.repeatDraft = { ...this.repeatDraft, ...patch };
		this.replan();
	}

	ghosts(): readonly StageGhostMesh[] {
		if (this.root === null || this.evaluated === null || !this.dirty()) return [];
		return this.evaluated.activeComponents.map((component, index) => {
			const form = componentForm(this.root!, component);
			return {
				id: `parametric-preview:${index}`,
				center: [...form.position],
				yaw: form.rotation[1],
				rotation: [...form.rotation],
				treatment: 'subject' as const,
				shape: { kind: 'form' as const, form: form.form },
			};
		});
	}

	async apply(): Promise<ParametricApplyOutcome> {
		if (this.root === null || this.baseDefinition === null || this.capturedRevision === null) {
			return { kind: 'refused', message: 'No active object.' };
		}
		if (this.refusal !== null) return { kind: 'refused', message: this.refusal };
		if (!this.dirty()) return { kind: 'refused', message: 'No changes to apply.' };
		const snapshot = this.services.stage.snapshot();
		if (
			snapshot.acceptedRevision.revisionId !== this.capturedRevision.revisionId ||
			snapshot.domain.unitRevisions.scene !== this.capturedRevision.sceneRevision
		) {
			return {
				kind: 'refused',
				message: 'The accepted source changed while editing. Discard and reopen.',
			};
		}

		const intent = buildParametricIntent({
			snapshot,
			rootId: this.root.id,
			mode: this.mode,
			baseDefinition: this.baseDefinition,
			parameters: this.parameters,
			bindings: this.bindings,
			repeatDraft: this.repeatDraft,
			nextId: () => crypto.randomUUID(),
		});
		if (intent === null) return { kind: 'refused', message: 'No repeat selected.' };

		const outcome = await this.services.authoring.accept(intent);
		if (outcome.kind === 'refused') return { kind: 'refused', message: outcome.message };
		this.discard();
		return { kind: 'applied' };
	}

	discard(): void {
		const wasActive = this.root !== null || this.proposal !== null;
		if (this.proposal !== null && this.proposal.active) this.proposal.release();
		this.proposal = null;
		this.root = null;
		this.baseDefinition = null;
		this.capturedRevision = null;
		this.parameters = [];
		this.bindings = [];
		this.repeatDraft = null;
		this.evaluated = null;
		this.refusal = null;
		if (wasActive) this.notify();
	}

	dispose(): void {
		if (this.proposal !== null && this.proposal.active) this.proposal.release();
		this.proposal = null;
		this.root = null;
		this.baseDefinition = null;
		this.capturedRevision = null;
		this.parameters = [];
		this.bindings = [];
		this.repeatDraft = null;
		this.evaluated = null;
		this.refusal = null;
		this.listeners.clear();
	}
}

let activeSession: ParametricSessionController | null = null;
export function publishParametricSession(session: ParametricSessionController | null): void {
	activeSession = session;
}
export function parametricSession(): ParametricSessionController | null {
	return activeSession;
}
