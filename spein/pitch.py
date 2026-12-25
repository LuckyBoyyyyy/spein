"""Pitch tracking for the tone drawings: autocorrelation per 10 ms, plus a smoothest-path search."""
import numpy as np

SR, HOP, WIN = 16000, 160, 800
LOW, HIGH = 75, 550  # Hz: covers adult and child voices


def track(audio: np.ndarray) -> np.ndarray:
    """-> Hz every 10 ms, NaN where there is no voiced sound"""
    x = np.pad(audio.astype(np.float64), (WIN // 2, WIN))
    n = max(1, len(audio) // HOP)
    frames = np.stack([x[i * HOP:i * HOP + WIN] for i in range(n)])
    frames = (frames - frames.mean(1, keepdims=True)) * np.hanning(WIN)
    spec = np.fft.rfft(frames, 2 * WIN)
    ac = np.fft.irfft(np.abs(spec) ** 2)[:, :WIN]
    win = np.fft.irfft(np.abs(np.fft.rfft(np.hanning(WIN), 2 * WIN)) ** 2)[:WIN]
    ac = ac / (ac[:, :1] + 1e-9) / (win / win[0] + 1e-3)
    lags = np.arange(SR // HIGH, SR // LOW)
    strength = ac[:, lags] - 0.012 * np.log2(lags / lags[0])  # slight preference for the higher octave
    loud = np.sqrt((frames ** 2).mean(1))
    voiced = (strength.max(1) > 0.45) & (loud > 0.06 * np.percentile(loud, 95))
    logs = np.log2(lags)
    jump = 1.5 * np.abs(logs[:, None] - logs[None])
    best, back = strength[0], np.zeros((n, len(lags)), dtype=int)
    for t in range(1, n):
        opts = best[None] - jump * (1.0 if voiced[t] and voiced[t - 1] else 0.15)
        back[t] = opts.argmax(1)
        best = opts.max(1) + strength[t] * voiced[t]
    k, path = int(best.argmax()), np.zeros(n, dtype=int)
    for t in range(n - 1, -1, -1):
        path[t] = k
        k = back[t][k]
    hz = SR / lags[path].astype(float)
    hz[~voiced] = np.nan
    return hz


def semitones(hz: np.ndarray) -> np.ndarray:
    """Relative to the speaker's own middle pitch, so a child and an adult can share one scale."""
    if np.isnan(hz).all():
        return hz
    return 12 * np.log2(hz / np.nanmedian(hz))


def tidy(curve: np.ndarray) -> np.ndarray:
    """Drop stray octave jumps inside one syllable. Only affects the drawing, never the score."""
    out = curve.copy()
    if np.isfinite(out).sum() >= 3:
        out[np.abs(out - np.nanmedian(out)) > 6] = np.nan
    return out


def speaking_range(semis: np.ndarray) -> list:
    """The low and high ends of this speaker's voice in this recording, used as the drawing's scale."""
    v = semis[np.isfinite(semis)]
    if len(v) < 5:
        return [-4.0, 4.0]
    lo, hi = np.percentile(v, [5, 95])
    mid, half = (lo + hi) / 2, max((hi - lo) / 2, 2.5)
    return [round(float(mid - half), 1), round(float(mid + half), 1)]
