"""Mesure l'écart visuel entre deux images, par exemple une capture WebGPU et un rendu Cycles.

    python tools/compare.py capture.png reference.png --out artifacts/visual-diff

Écrit `diff.png` (carte des écarts) et `report.json` (PSNR, SSIM, verdict). Mode d'emploi : tools/README.md.
"""

import argparse
import json
import math
import sys
from pathlib import Path

try:
    import numpy
    from PIL import Image
except ImportError as error:
    print(f"✗ Il manque {error.name}. Lance : python -m pip install -r tools/requirements.txt", file=sys.stderr)
    sys.exit(3)

EXIT_REFUSED = 2
LUMA = numpy.array([0.2126, 0.7152, 0.0722])
# Du plus faible écart au plus fort : noir, violet, orange, jaune pâle.
HEAT = numpy.array([[0, 0, 0], [80, 18, 123], [229, 92, 48], [252, 255, 164]], float)


class Refused(Exception):
    pass


def read_image(path):
    try:
        with Image.open(path) as image:
            return image.convert("RGB")
    except FileNotFoundError:
        raise Refused(f"Image introuvable : {path}") from None
    except OSError as error:
        raise Refused(f"Image illisible : {path} ({error})") from error


def psnr(first, second):
    """Rapport signal sur bruit en dB. Infini pour deux images identiques."""
    error = numpy.mean((first - second) ** 2)
    return math.inf if error == 0 else 10 * math.log10(255**2 / error)


def blur(image, kernel):
    """Flou séparable, limité à la zone où la fenêtre tient en entier."""
    rows = sum(weight * image[i : image.shape[0] - len(kernel) + 1 + i] for i, weight in enumerate(kernel))
    return sum(weight * rows[:, i : rows.shape[1] - len(kernel) + 1 + i] for i, weight in enumerate(kernel))


def ssim(first, second):
    """Similarité de structure (Wang et al., 2004) : fenêtre gaussienne de 11 pixels, σ = 1,5, sur la luminance."""
    size = 11
    if min(first.shape) < size:
        raise Refused(f"Images trop petites : {size} pixels de côté au moins.")
    kernel = numpy.exp(-((numpy.arange(size) - size // 2) ** 2) / (2 * 1.5**2))
    kernel /= kernel.sum()
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    mean_a, mean_b = blur(first, kernel), blur(second, kernel)
    var_a = blur(first * first, kernel) - mean_a**2
    var_b = blur(second * second, kernel) - mean_b**2
    shared = blur(first * second, kernel) - mean_a * mean_b
    score = ((2 * mean_a * mean_b + c1) * (2 * shared + c2)) / ((mean_a**2 + mean_b**2 + c1) * (var_a + var_b + c2))
    return float(score.mean())


def heat_map(delta, gain):
    level = numpy.clip(delta * gain / 255, 0, 1) * (len(HEAT) - 1)
    low = numpy.minimum(level.astype(int), len(HEAT) - 2)
    share = (level - low)[..., None]
    return Image.fromarray((HEAT[low] * (1 - share) + HEAT[low + 1] * share).round().astype(numpy.uint8))


def compare(capture_path, reference_path, folder, min_psnr=25.0, min_ssim=0.85, gain=4.0):
    capture, reference = read_image(capture_path), read_image(reference_path)
    notes = []
    if capture.size != reference.size:
        ratio = (capture.width / capture.height) / (reference.width / reference.height)
        if abs(ratio - 1) > 0.01:
            raise Refused(f"Cadrages différents : {capture.width} × {capture.height} et {reference.width} × {reference.height}.")
        notes.append(f"capture redimensionnée de {capture.width} × {capture.height} à {reference.width} × {reference.height}")
        capture = capture.resize(reference.size, Image.Resampling.LANCZOS)
    first, second = numpy.asarray(capture, float), numpy.asarray(reference, float)
    delta = numpy.abs(first - second).mean(axis=2)
    signal, structure = psnr(first, second), ssim(first @ LUMA, second @ LUMA)

    folder.mkdir(parents=True, exist_ok=True)
    diff = folder / "diff.png"
    heat_map(delta, gain).save(diff)
    report = {
        "status": "pass" if signal >= min_psnr and structure >= min_ssim else "warn",
        # JSON ne connaît pas l'infini : `null` signale deux images identiques.
        "psnr": None if math.isinf(signal) else round(signal, 2),
        "ssim": round(structure, 4),
        "identical": math.isinf(signal),
        "meanDifference": round(float(delta.mean()), 2),
        "brightness": round(float((first @ LUMA).mean() - (second @ LUMA).mean()), 2),
        "thresholds": {"psnr": min_psnr, "ssim": min_ssim},
        "size": list(reference.size),
        "capture": Path(capture_path).as_posix(),
        "reference": Path(reference_path).as_posix(),
        "diff": diff.as_posix(),
        "notes": notes,
    }
    (folder / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return report


def main():
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(prog="compare.py", description="Mesure l'écart visuel entre deux images.")
    parser.add_argument("capture", type=Path, help="image à juger, par exemple une capture WebGPU")
    parser.add_argument("reference", type=Path, help="image de référence, par exemple un rendu Cycles")
    parser.add_argument("--out", type=Path, default=Path("artifacts/visual-diff"), help="dossier de diff.png et report.json")
    parser.add_argument("--min-psnr", type=float, default=25.0, help="seuil en dB sous lequel le verdict est « warn » (25)")
    parser.add_argument("--min-ssim", type=float, default=0.85, help="seuil entre 0 et 1 (0.85)")
    parser.add_argument("--gain", type=float, default=4.0, help="amplification des écarts dans diff.png (4)")
    parser.add_argument("--strict", action="store_true", help="termine avec le code 1 sur « warn »")
    options = parser.parse_args()
    try:
        report = compare(options.capture, options.reference, options.out, options.min_psnr, options.min_ssim, options.gain)
    except Refused as error:
        print(f"✗ {error}", file=sys.stderr)
        sys.exit(EXIT_REFUSED)
    print(json.dumps(report, indent=2, ensure_ascii=False))
    if options.strict and report["status"] != "pass":
        sys.exit(1)


if __name__ == "__main__":
    main()
