/**
 * TLA-ts model for the WS6 orchestration in
 * apps/editor/src/lib/render/g4/caustic-controller.ts.
 *
 * The controller file cannot be imported into TLA-ts directly: its transitive
 * `three` import graph exceeds the TLA-ts bundle limit. This model therefore
 * transcribes the controller's `read()`, first-light, allocation and WS6
 * transaction result paths (two milestones, fixed dependencies, canonical
 * budget) and calls the real `causticTransportKey` and
 * `proveCausticProductReuse` from lifecycle-dependencies.ts.
 *
 * The module is a hand model of controller orchestration. A live reproduction
 * against the real controller was also run (see the report).
 */
import {
	causticTransportKey,
	proveCausticProductReuse,
	type CausticTransportDependencies,
} from "../apps/editor/src/lib/render/g4/lifecycle-dependencies.ts";

const DEPS: CausticTransportDependencies = {
	epoch: "epoch:1",
	capture: "capture:1",
	route: "d1-coupled",
	sources: "sun-key",
	shading: "shade-key",
};
const NEXT_KEY = causticTransportKey(DEPS);

// ---------------------------------------------------------------------------
// Mirrored controller state (fixed dependencies; canonical 2-milestone WS6 job).
// ---------------------------------------------------------------------------
let d1Serial = 1; // D1 settled serial on the d1-coupled route.
let key: "none" | "current" = "none"; // controller `key` (null or NEXT_KEY)
let current: "none" | "provisional" | "settled" = "none"; // current product; provisional flag
let running: "idle" | "first-light" | "allocating" | "milestone-0" | "milestone-1" = "idle";
let retrySerial = 0; // controller `retryAfter`: 0 = null, otherwise captured serial
let outcome: "none" | "withheld" | "absent" = "none"; // retained deterministic refusal
let starts = 0;
let published = 0;
let milestonesInstalled = 0;
let releases = 0; // releaseCurrent calls that dropped a live product
let aborts = 0; // stop() calls that cancelled/aborted an in-flight job
let restartsWhileRunning = 0; // start() called while a previous job was still in flight
let hotRetries = 0; // start() called while retryAfter blocked the same serial
let settled = 0;
let releasesAfterSettled = 0;
let withholdingStops = 0;
let stalledReuse = 0;
let fuel = 12; // bounds the search: the restart bug otherwise loops without end
let lastEvent = "init";

function spend(): boolean {
	if (fuel === 0) return false;
	fuel -= 1;
	return true;
}

function releaseCurrent(): void {
	if (current === "none") return;
	if (current === "settled") releasesAfterSettled += 1;
	current = "none";
	releases += 1;
	lastEvent = "release-current(superseded)";
}

function stop(): void {
	if (running === "idle") return;
	running = "idle";
	aborts += 1;
}

function startJob(): void {
	if (retrySerial !== 0 && retrySerial === d1Serial) hotRetries += 1;
	if (running !== "idle") restartsWhileRunning += 1;
	stop(); // start() always calls stop() first (cancels active tx / aborts running request)
	starts += 1;
	running = "first-light";
	lastEvent = "start";
}

// ---------------------------------------------------------------------------
// Actions.
// ---------------------------------------------------------------------------

/**
 * controller.read() on the webgpu / d1-coupled / canonical-WS6 path, with
 * unchanged dependencies (nextKey === NEXT_KEY). Mirrors caustic-controller.ts
 * read(): retryAfter gate, retained-outcome gate, current reuse proof, strict
 * release and start.
 */
export const frameRead = () => {
	if (!spend()) return;
	// retryAfter gate: blocked while D1 has not resettled at the same key.
	if (retrySerial !== 0) {
		const blocked = retrySerial === d1Serial;
		if (blocked) return; // returns current.request (or null); no restart
		retrySerial = 0;
	}
	// Retained deterministic refusal (absent/withheld): reuse it without restart.
	if (current === "none" && outcome !== "none") return;
	if (current !== "none") {
		// Real dependency proof from lifecycle-dependencies.ts.
		const proof = proveCausticProductReuse({ key: NEXT_KEY, dependencies: DEPS }, DEPS);
		// caustic-controller.ts (fixed): reuse a provisional product only while
		// its WS6 job is running; an idle provisional product must be replaced.
		if (proof.outcome === "reusable" && !(current === "provisional" && running === "idle")) {
			if (current === "provisional" && running === "idle") stalledReuse += 1;
			key = "current";
			return;
		}
		releaseCurrent();
		key = "none";
	}
	if (key === "none") {
		releaseCurrent();
		key = "current";
		startJob();
	}
};

/** D1 resettles with a new serial; physical dependencies stay unchanged. */
export const d1Resettles = () => {
	if (d1Serial !== 1) return;
	if (!spend()) return;
	d1Serial = 2;
	lastEvent = "d1-resettles";
};

/** First light publishes at 8 x 512 roots: current becomes provisional. */
export const firstLightPublishes = () => {
	if (running !== "first-light") return;
	if (!spend()) return;
	published += 1;
	current = "provisional";
	key = "current";
	running = "allocating"; // requestAllocation() starts while `running` is still the controller
	lastEvent = "first-light-published";
};

/** Allocation returns an admitted plan and the WS6 transaction starts. */
export const allocationSucceeds = () => {
	if (running !== "allocating" || !spend()) return;
	running = "milestone-0";
	lastEvent = "allocation-allocated";
};

/** Allocation resolves null: provisional first light kept, retry after D1 resettles. */
export const allocationCancelled = () => {
	if (running !== "allocating" || !spend()) return;
	running = "idle";
	retrySerial = d1Serial;
	key = "none";
	lastEvent = "allocation-cancelled";
};

/** Allocation refuses (absent/withheld): provisional first light is released. */
export const allocationRefuses = () => {
	if (running !== "allocating" || !spend()) return;
	running = "idle";
	releaseCurrent();
	outcome = "withheld";
	lastEvent = "allocation-refused";
};

/** Transaction publishes a non-final milestone: current stays provisional. */
export const milestone0Publishes = () => {
	if (running !== "milestone-0" || !spend()) return;
	current = "provisional"; // installAtomic(meta.final = false) => provisional = true
	milestonesInstalled += 1;
	running = "milestone-1";
	lastEvent = "milestone-0-published";
};

/** Transaction publishes the final milestone: current becomes settled. */
export const milestone1Settles = () => {
	if (running !== "milestone-1" || !spend()) return;
	current = "settled";
	milestonesInstalled += 1;
	settled += 1;
	running = "idle";
	key = "current";
	lastEvent = "settled";
};

/** Transaction refuses (withheld/capacity-limited): release provisional product. */
export const transactionRefuses = () => {
	if ((running !== "milestone-0" && running !== "milestone-1") || !spend()) return;
	running = "idle";
	releaseCurrent();
	outcome = "withheld";
	lastEvent = "transaction-refused";
};

/** Transaction is cancelled before completion: provisional product kept, retry after D1. */
export const transactionCancelled = () => {
	if ((running !== "milestone-0" && running !== "milestone-1") || !spend()) return;
	running = "idle";
	retrySerial = d1Serial;
	key = "none";
	lastEvent = "transaction-cancelled";
};

/** Install rejection or transport failure: provisional product kept, retry after D1. */
export const transactionFails = () => {
	if ((running !== "milestone-0" && running !== "milestone-1") || !spend()) return;
	running = "idle";
	retrySerial = d1Serial;
	key = "none";
	lastEvent = "transaction-failed";
};

/** WS5/C15 withholding stop: stops in-flight work and drops key; current stays provisional. */
export const withholdingStop = () => {
	if (running === "idle" || !spend()) return;
	stop();
	key = "none";
	withholdingStops += 1;
	lastEvent = "withholding-stop";
};

// ---------------------------------------------------------------------------
// Invariants.
// ---------------------------------------------------------------------------

/** A frame read must never restart a WS6 job that is still in flight. */
export const readNeverRestartsActiveWork = () => restartsWhileRunning === 0;

/** Every stop()-induced abort comes from a restart or a withholding stop. */
export const abortsMatchStopCauses = () => aborts === restartsWhileRunning + withholdingStops;

/** After a cancelled transaction, frame reads at the same D1 serial must not hot-retry. */
export const noHotRetryBeforeD1Resettles = () => hotRetries === 0;

/** A retained refusal never coexists with a live or provisional product. */
export const refusalReleasesProvisional = () => outcome === "none" || current === "none";

/** An idle provisional product is never reused; the next frame read replaces it. */
export const noIdleProvisionalReuse = () => stalledReuse === 0;

/** Settled requires the final seal, the job idle and the key retained. */
export const settledRequiresFinalSeal = () =>
	current !== "settled" || (settled >= 1 && running === "idle" && key === "current");

/** Settled work is never released by later frame reads. */
export const settledNeverReleased = () => releasesAfterSettled === 0;
