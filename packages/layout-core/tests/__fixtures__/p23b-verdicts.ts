/**
 * Test-owned verdicts for the P23B fixture set.
 *
 * These are the deterministic expectations the suite pins for every fixture the
 * builders in `./p23b-fixtures.ts` can construct: the canonical serialization
 * identity (sha256 of the canonical Layout JSON), the document shape, and the
 * shipped codec/topology/compiler verdict.
 *
 * The values were transcribed from the P23B measurement ledger document under
 * the P23B roadmap when the suite stopped reading it (plan §7.6 area 4) — the 12
 * `canonicalSha256` digests excepted, because the format-6 cutover re-shaped what
 * they hash; see the note at the end of this header — so that
 * its measurement provenance — machine, browser session, sampling, commit, date
 * and the class/role bookkeeping that belongs to a recorded measurement — is no
 * longer part of any test. WP4 may now delete that document, and no test under
 * `apps/editor/tests` reads it.
 *
 * The ledger held a 16th row, the retired `owner-40-curved-v1` owner payload. It
 * has no builder here (see `P23B_RETIRED_OWNER_FIXTURE_ID`), so it is
 * deliberately absent: it is historical identity, never a live fixture
 * expectation.
 *
 * T1.P02.S01 — FORMAT 6 DIGEST RE-DERIVATION (2026-10-22). Format 6 removed the
 * authored Wall `role`, so every fixture's canonical serialization changed shape
 * and its `canonicalSha256` no longer equals the ledger's value. Each of the 12
 * digests was re-derived at the cutover from
 * `serializeWallFirstLayoutDocument` over the format-6 fixture; the suite pins
 * that equality, so the digest is a serialization identity of the current
 * document, not an independent record of what the code decides. The deliberate
 * scope of the re-derivation: `shape`, `topology` and `compilerIssues` are still
 * the ledger's transcriptions, unchanged, and they remain the behavioural
 * expectations. A digest is expected to move with a format that changes the
 * serialized fields; a shape, topology or issue-code move is a finding.
 *
 * C2 FORMAT 7 RE-DERIVATION (2026-11-09). The closed-Wall schema bump changes
 * the serialized `formatVersion`, so every canonical digest moved. Each value
 * below was re-derived from `serializeWallFirstLayoutDocument` at format 7;
 * shape, topology and compiler issue expectations are unchanged.
 *
 * C3 FORMAT 8 RE-DERIVATION (2026-11-17). Every Room now serializes required
 * `virtualEdges` and `overhead`, so every canonical digest moved again. Each
 * value below was re-derived from `serializeWallFirstLayoutDocument` at format 8;
 * shape, topology and compiler issue expectations are unchanged.
 *
 * V2A FORMAT 11 RE-DERIVATION (2026-11-27). Every Wall now serializes the
 * required `top` profile, so every canonical digest moved again. Each value below
 * was re-derived from `serializeWallFirstLayoutDocument` at format 11; shape,
 * topology and compiler issue expectations are unchanged.
 *
 * V3A FORMAT 12 RE-DERIVATION (2026-11-27). The Region form widening changes the
 * serialized `formatVersion` (these fixtures carry no Region), so every canonical
 * digest moved again. Each value below was re-derived from
 * `serializeWallFirstLayoutDocument` at format 12; shape, topology and compiler
 * issue expectations are unchanged.
 *
 * ML11B FORMAT 15 RE-DERIVATION (2026-12-05). The additive Wall `baseOffset`
 * schema bump moves the serialized `formatVersion`, so every canonical digest
 * moved again. Each value below was re-derived from
 * `serializeWallFirstLayoutDocument` at format 15; shape, topology and compiler
 * issue expectations are unchanged.
 *
 * SP3 FORMAT 16 RE-DERIVATION (2026-12-05). The additive Room `floorRegionId`
 * schema bump moves the serialized `formatVersion` again; each value below was
 * re-derived from `serializeWallFirstLayoutDocument` at format 16. Shape,
 * topology and compiler issue expectations are unchanged.
 */
import type { P23BCorrectnessCaseId } from './p23b-fixtures';

export type P23BFixtureShape = {
	rooms: number;
	walls: number;
	junctions: number;
	openings: number;
	curvedWalls: number;
	centerlineKinds: Record<string, number>;
};

export type P23BFixtureVerdict = {
	/** sha256 of the canonical `serializeWallFirstLayoutDocument` output. */
	canonicalSha256: string;
	/** Deterministic document shape of the constructed fixture. */
	shape: P23BFixtureShape;
	/** `admitted`, or the rejecting `validateWallFirstTopology` code. */
	topology: string;
	/** The ordered `compileWallFirstLayoutGeometry` issue codes. */
	compilerIssues: readonly string[];
};

/** The six CLASS 5 matrix cells, straight / target-curved / all-curved per size. */
export const P23B_MATRIX_VERDICTS: Record<string, P23BFixtureVerdict> = {
	'p23b-12-wall-straight-v1': {
		canonicalSha256: 'c033e24b11ffb26c5be3f5f9a7c3675a0650d7879a76e11ecaa17144c17b9972',
		shape: {
			rooms: 3,
			walls: 12,
			junctions: 12,
			openings: 0,
			curvedWalls: 0,
			centerlineKinds: { line: 12 }
		},
		topology: 'admitted',
		compilerIssues: []
	},
	'p23b-12-wall-target-curved-v1': {
		canonicalSha256: '77df7f6722b43252a44986a71ffb3f8630f19f6054e934021fd863baca673e90',
		shape: {
			rooms: 3,
			walls: 12,
			junctions: 12,
			openings: 0,
			curvedWalls: 1,
			centerlineKinds: { 'cubic-chain': 1, line: 11 }
		},
		topology: 'admitted',
		compilerIssues: []
	},
	'p23b-12-wall-all-curved-v1': {
		canonicalSha256: 'd2a041d73bf0387b40a91309e698410db788e42bacd7ec6c6ada83b6b12a4cdd',
		shape: {
			rooms: 3,
			walls: 12,
			junctions: 12,
			openings: 0,
			curvedWalls: 12,
			centerlineKinds: { 'cubic-chain': 12 }
		},
		topology: 'admitted',
		compilerIssues: []
	},
	'p23b-40-wall-straight-v1': {
		canonicalSha256: 'd14da372c2daf3601b4636f90988b6a84c3bba022afb29d3c30f1d53afcbcb54',
		shape: {
			rooms: 10,
			walls: 40,
			junctions: 40,
			openings: 0,
			curvedWalls: 0,
			centerlineKinds: { line: 40 }
		},
		topology: 'admitted',
		compilerIssues: []
	},
	'p23b-40-wall-target-curved-v1': {
		canonicalSha256: 'ac7af9d3039dff7c7c545c1de6830ebd26d881ecb4fb3890d5e2d3045b0d6367',
		shape: {
			rooms: 10,
			walls: 40,
			junctions: 40,
			openings: 0,
			curvedWalls: 1,
			centerlineKinds: { 'cubic-chain': 1, line: 39 }
		},
		topology: 'admitted',
		compilerIssues: []
	},
	'p23b-40-wall-all-curved-v1': {
		canonicalSha256: '229f9b0287dc1aad2ebf2089f4e9f357ebef11b8877acddde256465c326ffae5',
		shape: {
			rooms: 10,
			walls: 40,
			junctions: 40,
			openings: 0,
			curvedWalls: 40,
			centerlineKinds: { 'cubic-chain': 40 }
		},
		topology: 'admitted',
		compilerIssues: []
	}
};

/**
 * The correctness rows: D-12 identity regressions (class 2), the admitted
 * independent-component crossing (class 3), and the refusals (class 4).
 */
export const P23B_CORRECTNESS_VERDICTS: Record<P23BCorrectnessCaseId, P23BFixtureVerdict> = {
	'd12-exact-coincidence-v1': {
		canonicalSha256: '9aaaf1286e58e510ec64cf6edf1225118159320aa541c9dd07c0facc3be076a0',
		shape: {
			rooms: 2,
			walls: 8,
			junctions: 8,
			openings: 1,
			curvedWalls: 0,
			centerlineKinds: { line: 8 }
		},
		topology: 'admitted',
		compilerIssues: []
	},
	'd12-partial-overlap-v1': {
		canonicalSha256: '374fe398026d13fd19fe5d85e007aec36d692e8615a1199556232d6f980ee4fa',
		shape: {
			rooms: 2,
			walls: 8,
			junctions: 8,
			openings: 1,
			curvedWalls: 0,
			centerlineKinds: { line: 8 }
		},
		topology: 'admitted',
		compilerIssues: []
	},
	'd12-full-containment-v1': {
		canonicalSha256: 'b2cad25e217a297923b70a86f6f44a6d4955a526defea3afaaa7131b5df0bf29',
		shape: {
			rooms: 2,
			walls: 8,
			junctions: 8,
			openings: 1,
			curvedWalls: 0,
			centerlineKinds: { line: 8 }
		},
		topology: 'admitted',
		compilerIssues: []
	},
	'N-2': {
		canonicalSha256: '734778be37702b758b625954b5cd42b5ea2f1b2601800b1626784b16b59e4c61',
		shape: {
			rooms: 0,
			walls: 2,
			junctions: 4,
			openings: 0,
			curvedWalls: 1,
			centerlineKinds: { line: 1, 'cubic-chain': 1 }
		},
		topology: 'admitted',
		compilerIssues: []
	},
	'N-2i': {
		canonicalSha256: '8306aff56d0bf2c6ca8f182597738f43b774c77d79bbdc1afd4c2f5499b09d0d',
		shape: {
			rooms: 0,
			walls: 2,
			junctions: 3,
			openings: 0,
			curvedWalls: 1,
			centerlineKinds: { line: 1, 'cubic-chain': 1 }
		},
		topology: 'unsupported_wall_topology',
		compilerIssues: []
	},
	'class4-self-intersection-v1': {
		canonicalSha256: 'cf94cdfb2e595a8a18fec22a791ccd68dce03b2fd0f7e71c2cc8b5f862c6947d',
		shape: {
			rooms: 0,
			walls: 1,
			junctions: 2,
			openings: 0,
			curvedWalls: 1,
			centerlineKinds: { 'cubic-chain': 1 }
		},
		topology: 'unsupported_wall_topology',
		compilerIssues: ['wall_offset_overlap']
	},
	'class4-zero-length-wall-v1': {
		canonicalSha256: '1b8923cbc2c191fc43ca8b22a8f9149817a397d7d0be3fe763be95aaefbd7514',
		shape: {
			rooms: 0,
			walls: 1,
			junctions: 2,
			openings: 0,
			curvedWalls: 0,
			centerlineKinds: { line: 1 }
		},
		topology: 'duplicate_junction_point',
		compilerIssues: []
	},
	'class4-open-room-boundary-v1': {
		canonicalSha256: '47a38a1b52b17703cee5541521ddacee2f77ea23ab00629606cdefa6793f1b00',
		shape: {
			rooms: 1,
			walls: 3,
			junctions: 4,
			openings: 0,
			curvedWalls: 0,
			centerlineKinds: { line: 3 }
		},
		topology: 'unsupported_wall_topology',
		compilerIssues: ['disconnected_boundary']
	},
	'class4-component-duplicate-junction-v1': {
		canonicalSha256: '7a8cda1d01811fca8ed83fb2fea6f4066d2c4bb72dbb78a3420d0220fb53cd9f',
		shape: {
			rooms: 1,
			walls: 5,
			junctions: 5,
			openings: 0,
			curvedWalls: 0,
			centerlineKinds: { line: 5 }
		},
		topology: 'duplicate_junction_point',
		compilerIssues: ['junction_partition_failed', 'junction_seam_uncovered']
	}
};

/** Look up one matrix cell's expectations, failing loudly on a missing row. */
export function p23bMatrixVerdict(id: string): P23BFixtureVerdict {
	const verdict = P23B_MATRIX_VERDICTS[id];
	if (verdict === undefined) throw new Error(`Missing P23B matrix verdict: ${id}`);
	return verdict;
}

/** Look up one correctness row's expectations; the record type makes it total. */
export function p23bCorrectnessVerdict(id: P23BCorrectnessCaseId): P23BFixtureVerdict {
	return P23B_CORRECTNESS_VERDICTS[id];
}
