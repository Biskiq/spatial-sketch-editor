/**
 * X1 · the session's presentation choice, scoped to one World.
 *
 * A style is a **comparison of the same accepted World**, so it is held per
 * World signature and never written to the document. Two projects open in one
 * session cannot inherit each other's transient style: a different signature
 * has its own (absent) choice. Stage and Preview compute the same signature from
 * the same accepted Scene and geometry, so both surfaces show one treatment
 * without a second authority. Selecting `null` is the physical presentation.
 */
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import { hash32 } from './hash';
import { STYLE_PRESETS, normalizeStyleRecipe, type StyleChoice, type StyleKind } from './recipe';

/**
 * Stable identity of the accepted World content. Entity ids and kinds are the
 * authored identity; a moved object keeps its style, a replaced World does not.
 */
export function worldSignature(
	geometry: CompiledLayoutGeometry | null,
	scene: RuntimeScene | null,
): string {
	const parts: string[] = [];
	for (const room of geometry?.rooms ?? []) parts.push(`r:${room.roomId}`);
	for (const wall of geometry?.walls ?? []) parts.push(`w:${wall.wallId}`);
	for (const entity of scene?.entities ?? []) parts.push(`e:${entity.kind}:${entity.id}`);
	let signature = 0x2545f491;
	for (const part of parts) {
		for (let index = 0; index < part.length; index += 1) {
			signature = hash32(signature, part.charCodeAt(index));
		}
	}
	return `world-${parts.length}-${(signature >>> 0).toString(16)}`;
}

class StyleSession {
	/** The World the mounted surfaces currently present. */
	world = $state<string | null>(null);
	/** Session-only choices, keyed by World signature. */
	choices = $state<Record<string, StyleChoice>>({});

	/** The active World's choice; another World never reads this one's. */
	get choice(): StyleChoice {
		const key = this.world;
		return key === null ? null : (this.choices[key] ?? null);
	}

	/** Called by a mounted surface: the accepted World now owns the session. */
	register(world: string): void {
		this.world = world;
	}

	select(kind: StyleKind | null): void {
		this.apply(kind === null ? null : normalizeStyleRecipe(STYLE_PRESETS[kind]));
	}

	set(choice: StyleChoice): void {
		this.apply(choice === null ? null : normalizeStyleRecipe(choice));
	}

	private apply(choice: StyleChoice): void {
		const key = this.world;
		if (key === null) return;
		this.choices = { ...this.choices, [key]: choice };
	}

	/** Drop one World's transient choice, e.g. when its session ends. */
	clear(world: string): void {
		if (this.choices[world] === undefined) return;
		const next = { ...this.choices };
		delete next[world];
		this.choices = next;
	}
}

export const styleSession = new StyleSession();

/** A creator-facing name for the active treatment, or `Physical`. */
export function styleLabel(choice: StyleChoice): string {
	return choice === null ? 'Physical' : choice.kind === 'illustrated' ? 'Illustrated' : 'Painterly';
}
