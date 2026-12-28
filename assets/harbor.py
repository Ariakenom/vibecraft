"""Synthesise the harbor effects (net, deck, waterHit, sink).

Usage: python3 harbor.py SOURCE_DIR OUT_DIR [name ...]
Needs numpy and scipy. Writes numbered mono 16-bit takes at 22,050 Hz. Each
take has a fixed seed, so a run always gives the same files.

Water is a crowd of air bubbles, each a decaying sine whose pitch follows from
its radius (Minnaert), over noise shaped in time and frequency. The gun and
the sinking hull are built on the single takes in SOURCE_DIR.
"""
import sys
from pathlib import Path
import numpy as np
import scipy.io.wavfile as wavfile
import scipy.signal as sig

SR = 44100
OUT = 22050


def recorded(name, rate=1.0):
    """A source clip at SR, played faster or slower like a tape."""
    x = sig.resample_poly(wavfile.read(SOURCE / f"{name}.wav")[1] / 32768, SR // OUT, 1)
    return unit(np.interp(np.arange(0, len(x) - 1, rate), np.arange(len(x)), x))


def seconds(n):
    return np.arange(int(n * SR)) / SR


def curve(points, x):
    """Straight lines through (x, y) points."""
    return np.interp(x, *zip(*points))


def shaped(rng, dur, level):
    """Noise with level(t, f) as its amplitude over time and frequency."""
    n = int(dur * SR)
    f, t, z = sig.stft(rng.standard_normal(n + 2048), SR, nperseg=512, noverlap=384)
    z *= level(t[None, :], np.maximum(f, 20)[:, None])
    return sig.istft(z, SR, nperseg=512, noverlap=384)[1][:n]


def band(f, lo, hi, slope=2):
    """A smooth band-pass weight."""
    return 1 / np.sqrt((1 + (lo / f) ** (2 * slope)) * (1 + (f / hi) ** (2 * slope)))


def add(x, at, y, gain=1.0):
    i = int(at * SR)
    m = min(len(y), len(x) - i)
    if m > 0:
        x[i:i + m] += gain * y[:m]


def bubbles(rng, dur, times, r_lo, r_hi, power=1.5, rise=.06, ring=1.0):
    """Bubbles at the given times, radii in mm; small ones are more common."""
    x = np.zeros(int(dur * SR))
    u = rng.random(len(times))
    a, b = r_lo ** (1 - power), r_hi ** (1 - power)
    radii = (a + u * (b - a)) ** (1 / (1 - power))
    for at, r in zip(times, radii):
        hz = 3260 / r
        damp = (130 / r + .0072 * (r / 1000) ** -1.5) / ring
        t = seconds(min(.35, 6 / damp))
        phase = 2 * np.pi * hz * (t + rise * damp * t * t / 2)
        level = (r / r_hi) ** .8 * rng.uniform(.3, 1)
        add(x, at, np.sin(phase) * np.exp(-damp * t) * np.minimum(1, t * hz * 1.5), level)
    return x


def modes(rng, partials, dur, spread=.03):
    """Struck resonances: (frequency, level, decay seconds)."""
    t = seconds(dur)
    x = np.zeros(len(t))
    for hz, level, decay in partials:
        hz *= 1 + rng.uniform(-spread, spread)
        x += level * np.exp(-t / decay) * np.sin(2 * np.pi * hz * t + rng.uniform(0, .4))
    return x * np.minimum(1, t / .0008)


def unit(x):
    return x / (np.abs(x).max() + 1e-12)


def net(rng):
    """Weights around the rim hit the water, the mesh follows, drops run off."""
    dur = 1.15
    x = np.zeros(int(dur * SR))
    rim = np.sort(rng.beta(1.3, 2.4, 34) * .24)
    for at in rim:
        r = rng.uniform(.4, 1)
        plop = shaped(rng, .09, lambda t, f: np.exp(-t / .014) * band(f, 500 / r, 5200))
        add(x, at, plop, r)
    x = unit(x)
    mesh = shaped(rng, dur, lambda t, f: curve([(0, .1), (.07, 1), (.2, .55), (.5, .12), (dur, 0)], t)
                  * band(f, 380, curve([(0, 5200), (.5, 2400), (dur, 1500)], t), 1.5))
    x += .75 * unit(mesh)
    plunge = .02 + rng.gamma(1.8, .08, 420)
    x += .7 * unit(bubbles(rng, dur, plunge[plunge < .4], 1.6, 6, 1.6))
    late = .25 + rng.gamma(2, .14, 90)
    x += .16 * unit(bubbles(rng, dur, late[late < dur - .1], .9, 3, 1.4))
    return x


def creak(rng, dur, at, length, rate, partials):
    """Stick and slip: a train of small jolts ringing the timber."""
    x = np.zeros(int(dur * SR))
    t = at
    while t < at + length:
        k = (t - at) / length
        add(x, t, modes(rng, [(hz, 1 / (1 + i), .012) for i, hz in enumerate(partials)], .08, .015),
            np.sin(np.pi * min(1, k + .05)) * rng.uniform(.5, 1))
        t += 1 / (rate[0] + (rate[1] - rate[0]) * k) * rng.uniform(.8, 1.25)
    return x


def deck(rng):
    """The gun's report with a cannon under it, then echoes off the water."""
    dur = 2.0
    x = np.zeros(int(dur * SR))
    add(x, 0, recorded("deck", rng.uniform(.93, 1.07)))
    add(x, 0, recorded("cannon", rng.uniform(.88, 1.08)), rng.uniform(.2, .42))
    dry = x.copy()
    for at, gain, dark in ((rng.uniform(.22, .3), .16, 1200), (rng.uniform(.5, .68), .1, 750)):
        echo = sig.sosfilt(sig.butter(2, dark, fs=SR, output="sos"), dry)
        # An echo from a broken surface arrives smeared.
        smear = rng.standard_normal(int(.09 * SR)) * np.hanning(int(.09 * SR))
        add(x, at, unit(sig.fftconvolve(echo, smear)[:len(x)]), gain)
    return x


def waterHit(rng):
    """A shell strikes: a thud under water, a column going up, water raining down."""
    dur = 1.55
    t = seconds(dur)
    hz = rng.uniform(62, 78)
    thud = np.sin(2 * np.pi * (hz * t + 2.2 * (1 - np.exp(-t / .04)))) * np.exp(-t / .1) * np.minimum(1, t / .003)
    slap = shaped(rng, dur, lambda t, f: np.exp(-t / .028) * band(f, 180, 4200, 1.3))
    top = rng.uniform(.15, .2)
    column = shaped(rng, dur, lambda t, f: curve([(0, .15), (top, 1), (top + .2, .55), (.75, .2), (1.2, .06), (dur, 0)], t)
                    * band(f, 260, curve([(0, 1100), (top, 4400), (.8, 2600), (dur, 1700)], t), 1.3))
    x = .8 * thud + .8 * unit(slap) + .82 * unit(column)
    boil = .05 + rng.gamma(2, .1, 500)
    x += .55 * unit(bubbles(rng, dur, boil[boil < .5], 3, 15, 1.5))
    # Falling water lands in clots, each with its own splash.
    for at in rng.uniform(.42, 1.05, 16):
        r = rng.uniform(.3, 1) * (1.25 - at)
        clot = shaped(rng, .14, lambda t, f: np.exp(-t / .026) * band(f, 420, 4600))
        add(x, at, unit(clot), .33 * r)
    rain = .4 + rng.gamma(2.2, .15, 1400)
    x += .22 * unit(bubbles(rng, dur, rain[rain < dur - .1], .8, 3, 1.6))
    return np.tanh(1.15 * x)


def sink(rng):
    """The hull breaks and groans, water pours in, and the last air boils up."""
    dur = 3.4
    x = np.zeros(int(dur * SR))
    add(x, 0, recorded("sink", rng.uniform(.95, 1.06)))
    x += .13 * unit(creak(rng, dur, .3, 1.0, (34, 62), (240, 415, 700, 1130)))
    x += .1 * unit(creak(rng, dur, 1.5, .8, (52, 27), (190, 330, 575, 900)))
    gulps = 1.1 + rng.gamma(2.4, .3, 260)
    x += .42 * unit(bubbles(rng, dur, gulps[gulps < dur - .3], 5, 30, 1.4, .1, 1.2))
    foam = shaped(rng, dur, lambda t, f: curve([(0, 0), (.8, .3), (1.5, 1), (2.3, .5), (dur, 0)], t)
                  * band(f, 350, curve([(0, 2500), (1.5, 2500), (dur, 700)], t), 1.3))
    return x + .2 * unit(foam)


# Per effect: takes, length in seconds, the loudest 100 ms (K-weighted RMS) and
# the seed. The page embeds every take uncompressed, so keep them few and short.
# The level suits the gains in web/audio.js.
TAKES = {"net": (2, .85, .168, 1000), "deck": (2, 1.45, .208, 3000),
         "waterHit": (2, 1.25, .182, 4000), "sink": (1, 3.0, .224, 5000)}


def loudest(x, rate):
    k = sig.sosfilt(sig.butter(2, 60, "high", fs=rate, output="sos"), x)
    k = k + .58 * sig.sosfilt(sig.butter(1, 1700, "high", fs=rate, output="sos"), k)
    n = int(.1 * rate)
    return np.sqrt(np.convolve(k * k, np.ones(n) / n, "same").max())


def finish(x, length, level):
    x = x[:int(length * SR)]
    x = sig.sosfiltfilt(sig.butter(2, 35, "high", fs=SR, output="sos"), x)
    x = sig.resample_poly(x, OUT, SR)
    n = int(.12 * OUT)
    x[-n:] *= np.cos(np.linspace(0, np.pi / 2, n)) ** 2
    x[:22] *= np.linspace(0, 1, 22)
    x *= level / loudest(x, OUT)
    peak = np.abs(x).max()
    if peak > .95:  # round off the few highest peaks
        x = .95 * np.tanh(x / .95 * 1.1) / np.tanh(1.1 * peak / .95)
        x *= min(1, level / loudest(x, OUT))
    return np.round(x * 32767).astype(np.int16)


if __name__ == "__main__":
    SOURCE, out = Path(sys.argv[1]), Path(sys.argv[2])
    for name, (takes, length, level, seed) in TAKES.items():
        if sys.argv[3:] and name not in sys.argv[3:]:
            continue
        for take in range(1, takes + 1):
            rng = np.random.default_rng(seed + take)
            wavfile.write(out / f"{name}-{take}.wav", OUT, finish(globals()[name](rng), length, level))
