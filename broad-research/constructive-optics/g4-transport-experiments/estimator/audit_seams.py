"""Reproducible statistical seam audits for CP2 consolidation (NumPy only, ~3 s).

Verifies three mathematical findings that shape the CP3 production contract:
  1. Exact chi^2_7 false-pass boundary for R = 8 independent replicates (Step 3 gate).
  2. Production-prefix selection bias under correlated heavy-tailed GGX glints vs
     an independent pilot (Step 4).
  3. Exact positive cross-half correlation & t_7 coverage collapse in half-split BYPLACE
     vs independent-pilot IND_BYPLACE (Step 5).
"""
import math
import numpy as np


def chi2_7_cdf(x: float) -> float:
    """Exact CDF of chi^2_7(x) = P(chi^2_7 <= x) via incomplete gamma series/closed form."""
    # For df = 7 = 2*3 + 1: P(chi^2_7 <= x) = erf(sqrt(x/2)) - sqrt(2x/pi)*e^{-x/2}*(1 + x/3 + x^2/15)
    t = math.sqrt(x / 2.0)
    return math.erf(t) - math.sqrt(2.0 * x / math.pi) * math.exp(-x / 2.0) * (1.0 + x / 3.0 + (x * x) / 15.0)


def audit_chi2_false_pass():
    print("=== 1. EXACT CHI^2_7 FALSE-PASS RATE FOR R = 8 REPLICATES (df = 7) ===")
    print("  Even with infinite hits (exact Gaussian replicate means), P(SE_hat <= T | SE_true = k*T):")
    for k in (1.01, 1.05, 1.10, 1.20, 1.35, 1.50, 2.00):
        # SE_hat <= T  <=>  s^2 / sigma^2 <= 1/k^2  <=>  chi^2_7 <= 7 / k^2
        fp = chi2_7_cdf(7.0 / (k * k))
        print(f"    SE_true = {k:4.2f} T  ->  false-pass rate = {100.0 * fp:5.1f}%")
    # 95% upper confidence bound factor for sigma: sqrt(7 / chi^2_{7, 0.05}) where chi^2_{7, 0.05} = 2.16735
    ucb = math.sqrt(7.0 / 2.1673499)
    print(f"  To bound Gaussian boundary false-passes <= 5% requires UCB factor {ucb:.3f} * SE <= T (chi^2_7, 5% = 2.167).")


def audit_prefix_bias(trials: int = 8000):
    print("\n=== 2. PRODUCTION-PREFIX SELECTION BIAS (CORRELATED HEAVY-TAILED GLINT) ===")
    rng = np.random.default_rng(42)
    # 16 correlated goals driven by rare heavy-tailed glints (Hall-like field-noise trigger):
    # Each block of 512 roots hits a shared specular glint with prob p=0.04, Pareto-like heavy weight
    R = 8
    base = 8
    p = 0.04
    # Exact mean of one block: p * E[W] where W ~ Gamma(shape=0.4, scale=2.5) -> E[W] = 1.0
    truth = base * p * 1.0
    for mode in ("prefix_reuse", "independent_pilot"):
        errs = []
        covers = []
        exps = []
        for _ in range(trials):
            def draw(blocks):
                # Shared source-level glint bursts + per-goal weights across R replicates
                cnt = rng.poisson(blocks * p, size=R)
                w = np.where(cnt > 0, rng.gamma(np.maximum(cnt * 0.4, 1e-9), 2.5), 0.0)
                return w
            pilot = draw(base)
            # Allocation decision driven by pilot field noise (SE / target)
            se_p = math.sqrt(pilot.var(ddof=1) / R)
            m_p = pilot.mean()
            rel_p = se_p / max(m_p, 1e-9) if m_p > 0 else 0.0
            # Double source roots if pilot field noise exceeds threshold (0.05) -> up to 8x (e in {0..3})
            e = int(np.clip(math.ceil(math.log2(max(rel_p / 0.15, 0.5)) * 2.0), 0, 3))
            exps.append(e)
            if mode == "prefix_reuse":
                rest = draw(base * (2 ** e - 1)) if e > 0 else np.zeros(R)
                tot = (pilot + rest) / (2 ** e)
            else:
                tot = draw(base * (2 ** e)) / (2 ** e)
            x = tot.mean()
            se = math.sqrt(tot.var(ddof=1) / R)
            errs.append((x - truth) / truth)
            # t_{7, 0.975} = 2.364624
            covers.append(abs(x - truth) <= 2.364624 * se)
        errs = np.array(errs)
        print(
            f"  {mode:18s}: bias = {100*errs.mean():+6.3f}% +- {100*errs.std()/math.sqrt(trials):.3f}% | "
            f"t_7 coverage = {np.mean(covers):.3f} | mean 2^e = {np.mean(2.0**np.array(exps)):.2f}x"
        )


def audit_half_split_byplace(trials: int = 40000):
    print("\n=== 3. HALF-SPLIT BYPLACE CORRELATION & COVERAGE COLLAPSE vs IND_BYPLACE ===")
    rng = np.random.default_rng(7)
    # Shadow-edge Bernoulli cell: p_hit = 0.08, usual = 16 samples/batch, first = 2 (1/8)
    p_hit = 0.08
    usual = 16
    n0 = 2
    target_se = 0.04
    for mode in ("half_split_BYPLACE", "independent_IND_BYPLACE"):
        # 8 batches split into A (0..3) and B (4..7)
        if mode == "half_split_BYPLACE":
            x0 = rng.binomial(n0, p_hit, size=(trials, 8)) / n0
            va = x0[:, :4].var(axis=1, ddof=1)
            vb = x0[:, 4:].var(axis=1, ddof=1)
            # Half B decides n_A; half A decides n_B (power-of-two in [n0, usual])
            def choose_n(v):
                need = v * n0 / (8.0 * 0.15 * target_se ** 2)
                n = np.full(trials, n0, dtype=int)
                for mult in (2, 4, 8):
                    n = np.where((n < usual) & (n < need), n * 2, n)
                return np.minimum(n, usual)
            na = choose_n(vb)
            nb = choose_n(va)
            rem_a = na - n0
            rem_b = nb - n0
            add_a = np.where(rem_a[:, None] > 0, rng.binomial(np.maximum(rem_a[:, None], 0), p_hit, size=(trials, 4)), 0)
            add_b = np.where(rem_b[:, None] > 0, rng.binomial(np.maximum(rem_b[:, None], 0), p_hit, size=(trials, 4)), 0)
            fa = (x0[:, :4] * n0 + add_a) / na[:, None]
            fb = (x0[:, 4:] * n0 + add_b) / nb[:, None]
            full = np.concatenate([fa, fb], axis=1)
        else:
            # Independent 8-batch pilot (n0 per batch, disjoint RNG!) chooses ONE common n for all 8 batches
            xp = rng.binomial(n0, p_hit, size=(trials, 8)) / n0
            vp = xp.var(axis=1, ddof=1)
            need = vp * n0 / (8.0 * 0.15 * target_se ** 2)
            n = np.full(trials, n0, dtype=int)
            for _ in range(3):
                n = np.where((n < usual) & (n < need), n * 2, n)
            n = np.minimum(n, usual)
            full = rng.binomial(n[:, None], p_hit, size=(trials, 8)) / n[:, None]
        mean_a = full[:, :4].mean(axis=1)
        mean_b = full[:, 4:].mean(axis=1)
        corr = float(np.corrcoef(mean_a, mean_b)[0, 1])
        est = full.mean(axis=1)
        se = np.sqrt(full.var(axis=1, ddof=1) / 8.0)
        true_sd = est.std(ddof=1)
        rms_se = math.sqrt(float((se ** 2).mean()))
        cov = float((np.abs(est - p_hit) <= 2.364624 * se).mean())
        print(
            f"  {mode:24s}: corr(A,B) = {corr:+.4f} | RMS(SE)/TrueSD = {rms_se/true_sd:.3f} | "
            f"t_7 coverage = {100*cov:5.1f}% | bias = {100*(est.mean()-p_hit)/p_hit:+.2f}%"
        )


if __name__ == "__main__":
    audit_chi2_false_pass()
    audit_prefix_bias()
    audit_half_split_byplace()
