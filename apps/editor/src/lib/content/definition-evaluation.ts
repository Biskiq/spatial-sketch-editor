/**
 * The editor's one native-assembly evaluation cache.
 *
 * A definition's source is the only authority for its bodies, so every reader —
 * Stage, Plan, Preview and the correspondence layer — evaluates through this
 * module. The key is the **exact canonical content** of the definition (never a
 * hash, never a member ordinal), so two placed occurrences of equal content
 * share one evaluation and a source edit misses by construction.
 *
 * This module is deliberately Three-free: the render description builds its
 * draw subjects from it, and a headless reader can do the same without a Canvas.
 * Leaf bodies still come from the editor's form cache, so an assembly and a
 * standalone Form authored identically share one canonical mesh.
 *
 * The cache is bounded because a cold project can hold many definitions;
 * eviction only costs a re-evaluation, never correctness.
 */
import {
	evaluateObjectDefinition,
	type EvaluatedObjectDefinition,
	type ObjectDefinition,
} from '@portfolio/project-model/scene-planning';
import { objectDefinitionContentKey } from '@portfolio/project-model/scene-planning';

/** Highest number of distinct definitions retained before the oldest is evicted. */
export const DEFINITION_EVALUATION_LIMIT = 64;

const cache = new Map<string, EvaluatedObjectDefinition | null>();
let evaluated = 0;
let reused = 0;

/**
 * The shared evaluation of one definition, or `null` when the source cannot
 * evaluate. A caller must treat the result as immutable.
 */
export function evaluatedDefinitionOf(
	definition: ObjectDefinition,
): EvaluatedObjectDefinition | null {
	const key = objectDefinitionContentKey(definition);
	const hit = cache.get(key);
	if (hit !== undefined) {
		reused += 1;
		// Refresh recency: Map iteration order is the eviction order.
		cache.delete(key);
		cache.set(key, hit);
		return hit;
	}
	const result = evaluateObjectDefinition(definition);
	const stored = result.kind === 'evaluated' ? result : null;
	cache.set(key, stored);
	evaluated += 1;
	while (cache.size > DEFINITION_EVALUATION_LIMIT) {
		const oldest = cache.keys().next();
		if (oldest.done === true) break;
		cache.delete(oldest.value);
	}
	return stored;
}

/** Test and diagnostic hook: retained definitions and the work they avoided. */
export function definitionEvaluationStats(): {
	readonly live: number;
	readonly evaluated: number;
	readonly reused: number;
} {
	return { live: cache.size, evaluated, reused };
}

/** Test and diagnostic hook: drop every retained evaluation. */
export function clearDefinitionEvaluationCache(): void {
	cache.clear();
	evaluated = 0;
	reused = 0;
}
