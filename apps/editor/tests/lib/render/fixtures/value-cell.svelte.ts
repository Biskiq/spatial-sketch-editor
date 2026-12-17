/** A reactive prop cell of any type; see `lift-cell.svelte.ts`. */
export function valueCell<T>(initial: T) {
	let value = $state.raw<T>(initial);
	return {
		get value(): T {
			return value;
		},
		set value(next: T) {
			value = next;
		}
	};
}
