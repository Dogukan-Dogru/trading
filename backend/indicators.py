"""Indicator math used by the alert engine.

Formulas match frontend/indicators.js so alerts agree with what the chart shows.
"""

import pandas as pd


def sma(s: pd.Series, n: int) -> pd.Series:
    return s.rolling(n).mean()


def ema(s: pd.Series, n: int) -> pd.Series:
    # Seeded with the SMA of the first n values, like TradingView.
    out = pd.Series(index=s.index, dtype=float)
    if len(s) < n:
        return out
    k = 2 / (n + 1)
    prev = s.iloc[:n].mean()
    out.iloc[n - 1] = prev
    vals = s.to_numpy()
    res = out.to_numpy()
    for i in range(n, len(s)):
        prev = vals[i] * k + prev * (1 - k)
        res[i] = prev
    return pd.Series(res, index=s.index)


def rsi(s: pd.Series, n: int = 14) -> pd.Series:
    """Wilder's RSI."""
    d = s.diff()
    gain = d.clip(lower=0)
    loss = -d.clip(upper=0)
    out = pd.Series(index=s.index, dtype=float)
    if len(s) <= n:
        return out
    ag = gain.iloc[1:n + 1].mean()
    al = loss.iloc[1:n + 1].mean()
    g, l_, res = gain.to_numpy(), loss.to_numpy(), out.to_numpy()
    res[n] = 100 if al == 0 else 100 - 100 / (1 + ag / al)
    for i in range(n + 1, len(s)):
        ag = (ag * (n - 1) + g[i]) / n
        al = (al * (n - 1) + l_[i]) / n
        res[i] = 100 if al == 0 else 100 - 100 / (1 + ag / al)
    return pd.Series(res, index=s.index)
