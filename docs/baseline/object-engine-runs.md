# Reconstruction baseline

Generated 2026-12-08 on Darwin arm64, fixture generator v2. Regenerate with `python -m monocle_eval baseline` from `sidecar/`.

## By capture mode

Mean F tracked counts a failed run as 0.

| mode | engine | depth | runs | meshes | frames placed | mean F tracked |
|---|---|---|---|---|---|---|
| orbit | object | da2 | 4 | 4 | 100% | 0.36 |
| orbit | object | gt | 4 | 4 | 100% | 0.95 |
| orbit | walk | da2 | 4 | 4 | 100% | 0.26 |
| orbit | walk | gt | 4 | 4 | 100% | 0.31 |
| turntable | object | da2 | 4 | 4 | 100% | 0.47 |
| turntable | object | gt | 4 | 4 | 100% | 0.87 |
| turntable | object-bg | da2 | 4 | 4 | 100% | 0.44 |
| turntable | object-bg | gt | 4 | 4 | 100% | 0.83 |
| turntable | walk | da2 | 4 | 0 | 0% | 0.00 |
| turntable | walk | gt | 4 | 0 | 0% | 0.00 |
| turntable+board | object | da2 | 4 | 4 | 100% | 0.25 |
| turntable+board | object | gt | 4 | 4 | 100% | 0.95 |
| turntable+board | object-bg | da2 | 4 | 4 | 99% | 0.15 |
| turntable+board | object-bg | gt | 4 | 4 | 100% | 0.52 |
| turntable+board | walk | da2 | 4 | 4 | 99% | 0.03 |
| turntable+board | walk | gt | 4 | 4 | 99% | 0.06 |
| turntable+mask | object | da2 | 4 | 4 | 100% | 0.04 |
| turntable+mask | object | gt | 4 | 4 | 100% | 0.81 |
| turntable+mask | object-bg | da2 | 4 | 4 | 100% | 0.03 |
| turntable+mask | object-bg | gt | 4 | 4 | 100% | 0.81 |
| turntable+mask | walk | da2 | 4 | 4 | 58% | 0.13 |
| turntable+mask | walk | gt | 4 | 4 | 58% | 0.08 |

## Every run

| fixture | engine | depth | placed | rot err (deg) | ATE (mm) | F tracked | F shape | chamfer (mm) | off-object | parts | time (s) | result |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| orbit-box | walk | gt | 36/36 | 0.73 | 10.4 | 0.15 | 0.61 | 7.2 | 98% | 18 | 10 | ok |
| orbit-box | walk | da2 | 36/36 | 0.73 | 12.3 | 0.20 | 0.54 | 7.2 | 98% | 14 | 9 | ok |
| orbit-box | object | gt | 36/36 | 0.05 | 0.5 | 0.99 | 1.00 | 0.9 | 0% | 4 | 7 | ok |
| orbit-box | object | da2 | 36/36 | 0.17 | 10.5 | 0.39 | 0.50 | 7.2 | 0% | 3 | 6 | ok |
| turntable-box | walk | gt | 0/36 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 1 | fail |
| turntable-box | walk | da2 | 0/36 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 1 | fail |
| turntable-box | object | gt | 36/36 | 0.39 | 5.4 | 0.99 | 1.00 | 2.2 | 0% | 5 | 3 | ok |
| turntable-box | object | da2 | 36/36 | 0.52 | 13.0 | 0.63 | 1.00 | 4.3 | 2% | 2 | 3 | ok |
| turntable-box | object-bg | gt | 36/36 | 0.42 | 5.7 | 1.00 | 1.00 | 1.8 | 1% | 4 | 4 | ok |
| turntable-box | object-bg | da2 | 36/36 | 0.49 | 13.6 | 0.40 | 0.99 | 6.1 | 8% | 6 | 4 | ok |
| turntable-masked-box | walk | gt | 35/36 | 3.64 | 73.0 | 0.17 | 0.31 | 14.1 | 98% | 7 | 8 | ok |
| turntable-masked-box | walk | da2 | 35/36 | 3.64 | 72.9 | 0.20 | 0.52 | 14.1 | 90% | 4 | 2 | ok |
| turntable-masked-box | object | gt | 36/36 | 0.36 | 4.2 | 0.99 | 1.00 | 1.9 | 0% | 7 | 3 | ok |
| turntable-masked-box | object | da2 | 36/36 | 3.12 | 133.0 | 0.00 | 0.26 | 37.2 | 92% | 3 | 3 | ok |
| turntable-masked-box | object-bg | gt | 36/36 | 0.35 | 4.1 | 0.99 | 1.00 | 2.3 | 0% | 1 | 4 | ok |
| turntable-masked-box | object-bg | da2 | 36/36 | 3.24 | 132.6 | 0.00 | 0.24 | 38.0 | 93% | 3 | 4 | ok |
| turntable-charuco-box | walk | gt | 36/36 | 2.63 | 46.8 | 0.00 | n/a | 50.8 | 100% | 680 | 25 | ok |
| turntable-charuco-box | walk | da2 | 36/36 | 2.63 | 47.6 | 0.01 | n/a | 43.6 | 100% | 301 | 20 | ok |
| turntable-charuco-box | object | gt | 36/36 | 0.42 | 4.8 | 0.99 | 0.99 | 2.0 | 0% | 6 | 3 | ok |
| turntable-charuco-box | object | da2 | 36/36 | 0.62 | 23.0 | 0.17 | 0.97 | 7.9 | 5% | 3 | 3 | ok |
| turntable-charuco-box | object-bg | gt | 36/36 | 0.12 | 2.8 | 1.00 | 1.00 | 1.3 | 56% | 4 | 8 | ok |
| turntable-charuco-box | object-bg | da2 | 35/36 | 0.57 | 173.6 | 0.17 | 0.38 | 22.5 | 77% | 8 | 9 | ok |
| orbit-mug | walk | gt | 36/36 | 0.81 | 13.6 | 0.37 | 0.54 | 8.1 | 99% | 26 | 11 | ok |
| orbit-mug | walk | da2 | 36/36 | 0.81 | 16.2 | 0.18 | 0.37 | 10.3 | 99% | 25 | 14 | ok |
| orbit-mug | object | gt | 36/36 | 0.07 | 4.3 | 0.97 | 0.97 | 1.5 | 0% | 2 | 8 | ok |
| orbit-mug | object | da2 | 36/36 | 0.06 | 2.5 | 0.08 | 0.44 | 10.4 | 0% | 3 | 7 | ok |
| turntable-mug | walk | gt | 0/36 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 1 | fail |
| turntable-mug | walk | da2 | 0/36 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 1 | fail |
| turntable-mug | object | gt | 36/36 | 0.62 | 10.9 | 0.58 | 0.97 | 4.4 | 0% | 3 | 3 | ok |
| turntable-mug | object | da2 | 36/36 | 1.07 | 35.5 | 0.30 | 0.87 | 11.0 | 11% | 1 | 2 | ok |
| turntable-mug | object-bg | gt | 36/36 | 0.81 | 14.1 | 0.38 | 0.97 | 5.7 | 0% | 2 | 4 | ok |
| turntable-mug | object-bg | da2 | 36/36 | 1.07 | 47.6 | 0.25 | 0.83 | 13.5 | 23% | 2 | 4 | ok |
| turntable-masked-mug | walk | gt | 4/36 | 9.48 | 43.0 | 0.00 | n/a | n/a | 100% | 8 | 5 | ok |
| turntable-masked-mug | walk | da2 | 4/36 | 9.48 | 42.6 | 0.00 | n/a | n/a | 100% | 2 | 1 | ok |
| turntable-masked-mug | object | gt | 36/36 | 0.64 | 10.6 | 0.33 | 0.96 | 6.6 | 0% | 1 | 2 | ok |
| turntable-masked-mug | object | da2 | 36/36 | 2.99 | 124.1 | 0.00 | 0.12 | 37.4 | 92% | 1 | 2 | ok |
| turntable-masked-mug | object-bg | gt | 36/36 | 0.62 | 12.8 | 0.36 | 0.96 | 6.2 | 0% | 1 | 4 | ok |
| turntable-masked-mug | object-bg | da2 | 36/36 | 3.39 | 126.5 | 0.00 | 0.00 | 45.1 | 97% | 1 | 3 | ok |
| turntable-charuco-mug | walk | gt | 35/36 | 3.05 | 132.7 | 0.00 | n/a | n/a | 100% | 3 | 12 | ok |
| turntable-charuco-mug | walk | da2 | 35/36 | 3.05 | 130.2 | 0.00 | n/a | n/a | 100% | 22 | 18 | ok |
| turntable-charuco-mug | object | gt | 36/36 | 0.77 | 13.4 | 0.89 | 0.96 | 3.5 | 0% | 3 | 3 | ok |
| turntable-charuco-mug | object | da2 | 36/36 | 1.19 | 49.9 | 0.16 | 0.81 | 15.0 | 30% | 4 | 2 | ok |
| turntable-charuco-mug | object-bg | gt | 36/36 | 0.18 | 328.7 | 0.00 | n/a | n/a | 100% | 7 | 9 | ok |
| turntable-charuco-mug | object-bg | da2 | 36/36 | 0.39 | 276.4 | 0.00 | 0.11 | 58.7 | 98% | 8 | 9 | ok |
| orbit-blob | walk | gt | 36/36 | 1.27 | 16.7 | 0.29 | 0.74 | 6.2 | 98% | 24 | 8 | ok |
| orbit-blob | walk | da2 | 36/36 | 1.27 | 16.4 | 0.23 | 0.48 | 7.0 | 99% | 14 | 10 | ok |
| orbit-blob | object | gt | 36/36 | 0.07 | 3.1 | 0.94 | 0.94 | 2.2 | 0% | 1 | 7 | ok |
| orbit-blob | object | da2 | 36/36 | 0.32 | 21.0 | 0.24 | 0.40 | 14.4 | 17% | 1 | 6 | ok |
| turntable-blob | walk | gt | 0/36 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 1 | fail |
| turntable-blob | walk | da2 | 0/36 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 1 | fail |
| turntable-blob | object | gt | 36/36 | 0.58 | 6.5 | 0.93 | 0.94 | 2.4 | 0% | 2 | 3 | ok |
| turntable-blob | object | da2 | 36/36 | 1.05 | 26.1 | 0.28 | 0.60 | 9.5 | 7% | 2 | 3 | ok |
| turntable-blob | object-bg | gt | 36/36 | 0.67 | 8.7 | 0.95 | 0.96 | 2.5 | 0% | 4 | 4 | ok |
| turntable-blob | object-bg | da2 | 36/36 | 1.01 | 23.3 | 0.46 | 0.47 | 8.3 | 7% | 2 | 4 | ok |
| turntable-masked-blob | walk | gt | 9/36 | 8.24 | 62.3 | 0.00 | n/a | 46.5 | 100% | 20 | 8 | ok |
| turntable-masked-blob | walk | da2 | 9/36 | 8.24 | 60.8 | 0.00 | 0.13 | 55.2 | 99% | 2 | 2 | ok |
| turntable-masked-blob | object | gt | 36/36 | 0.66 | 7.3 | 0.93 | 0.94 | 2.6 | 0% | 1 | 3 | ok |
| turntable-masked-blob | object | da2 | 36/36 | 1.72 | 72.7 | 0.15 | 0.18 | 23.4 | 55% | 3 | 2 | ok |
| turntable-masked-blob | object-bg | gt | 36/36 | 0.60 | 8.9 | 0.88 | 0.94 | 3.1 | 0% | 2 | 4 | ok |
| turntable-masked-blob | object-bg | da2 | 36/36 | 2.53 | 98.1 | 0.11 | 0.17 | 33.7 | 68% | 2 | 4 | ok |
| turntable-charuco-blob | walk | gt | 36/36 | 2.15 | 74.8 | 0.04 | n/a | 26.1 | 100% | 871 | 21 | ok |
| turntable-charuco-blob | walk | da2 | 36/36 | 2.15 | 73.7 | 0.02 | n/a | 25.0 | 100% | 183 | 22 | ok |
| turntable-charuco-blob | object | gt | 36/36 | 0.81 | 11.1 | 0.92 | 0.94 | 2.8 | 0% | 2 | 3 | ok |
| turntable-charuco-blob | object | da2 | 36/36 | 0.97 | 30.6 | 0.28 | 0.52 | 9.2 | 5% | 3 | 3 | ok |
| turntable-charuco-blob | object-bg | gt | 36/36 | 0.13 | 186.2 | 0.07 | 0.16 | 30.0 | 75% | 9 | 9 | ok |
| turntable-charuco-blob | object-bg | da2 | 36/36 | 0.52 | 190.1 | 0.14 | 0.22 | 27.0 | 72% | 7 | 9 | ok |
| orbit-book | walk | gt | 36/36 | 0.87 | 21.6 | 0.43 | 0.50 | 4.8 | 99% | 97 | 12 | ok |
| orbit-book | walk | da2 | 36/36 | 0.87 | 22.2 | 0.43 | 0.43 | 4.6 | 99% | 73 | 15 | ok |
| orbit-book | object | gt | 36/36 | 0.15 | 10.7 | 0.88 | 0.99 | 3.5 | 0% | 3 | 8 | ok |
| orbit-book | object | da2 | 36/36 | 0.06 | 1.9 | 0.74 | 0.85 | 3.7 | 0% | 2 | 7 | ok |
| turntable-book | walk | gt | 0/36 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 1 | fail |
| turntable-book | walk | da2 | 0/36 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 1 | fail |
| turntable-book | object | gt | 36/36 | 0.30 | 4.4 | 0.99 | 1.00 | 1.7 | 0% | 2 | 3 | ok |
| turntable-book | object | da2 | 36/36 | 0.41 | 17.3 | 0.69 | 0.95 | 4.5 | 4% | 3 | 3 | ok |
| turntable-book | object-bg | gt | 36/36 | 0.32 | 5.4 | 1.00 | 1.00 | 1.7 | 1% | 3 | 5 | ok |
| turntable-book | object-bg | da2 | 36/36 | 0.44 | 19.4 | 0.65 | 0.94 | 4.4 | 15% | 1 | 5 | ok |
| turntable-masked-book | walk | gt | 36/36 | 4.13 | 59.8 | 0.14 | 0.29 | 9.4 | 99% | 61 | 16 | ok |
| turntable-masked-book | walk | da2 | 36/36 | 4.13 | 59.4 | 0.32 | 0.45 | 8.8 | 96% | 4 | 3 | ok |
| turntable-masked-book | object | gt | 36/36 | 0.36 | 8.2 | 0.99 | 0.99 | 1.3 | 0% | 5 | 3 | ok |
| turntable-masked-book | object | da2 | 36/36 | 4.40 | 149.5 | 0.00 | n/a | n/a | 100% | 3 | 3 | ok |
| turntable-masked-book | object-bg | gt | 36/36 | 0.30 | 8.1 | 1.00 | 1.00 | 1.5 | 0% | 3 | 4 | ok |
| turntable-masked-book | object-bg | da2 | 36/36 | 4.37 | 147.8 | 0.00 | n/a | n/a | 100% | 5 | 5 | ok |
| turntable-charuco-book | walk | gt | 36/36 | 1.92 | 34.4 | 0.21 | 0.52 | 12.2 | 94% | 5 | 11 | ok |
| turntable-charuco-book | walk | da2 | 36/36 | 1.92 | 39.3 | 0.07 | 0.51 | 14.2 | 98% | 8 | 14 | ok |
| turntable-charuco-book | object | gt | 36/36 | 0.39 | 5.3 | 0.99 | 1.00 | 1.2 | 0% | 4 | 4 | ok |
| turntable-charuco-book | object | da2 | 36/36 | 0.58 | 33.3 | 0.39 | 0.78 | 7.9 | 19% | 4 | 4 | ok |
| turntable-charuco-book | object-bg | gt | 36/36 | 0.16 | 2.4 | 1.00 | 1.00 | 1.4 | 64% | 8 | 8 | ok |
| turntable-charuco-book | object-bg | da2 | 36/36 | 0.29 | 17.7 | 0.28 | 0.65 | 9.0 | 79% | 4 | 8 | ok |

## Depth Anything V2 scale drift

Median relative depth error on object pixels. Frozen: one inverse-depth affine fit on the first frame and reused, as the live engine does. Refit: a fresh affine every frame (the best a per-frame scale could do).

| fixture | frozen median | frozen worst | refit median | refit worst |
|---|---|---|---|---|
| orbit-box | 5% | 9% | 3% | 4% |
| orbit-box | 5% | 9% | 3% | 4% |
| turntable-box | 8% | 10% | 4% | 6% |
| turntable-box | 8% | 10% | 4% | 6% |
| turntable-box | 8% | 10% | 4% | 6% |
| turntable-masked-box | 24% | 27% | 34% | 37% |
| turntable-masked-box | 24% | 27% | 34% | 37% |
| turntable-masked-box | 24% | 27% | 34% | 37% |
| turntable-charuco-box | 10% | 13% | 5% | 6% |
| turntable-charuco-box | 10% | 13% | 5% | 6% |
| turntable-charuco-box | 10% | 13% | 5% | 6% |
| orbit-mug | 3% | 6% | 5% | 8% |
| orbit-mug | 3% | 6% | 5% | 8% |
| turntable-mug | 4% | 6% | 5% | 8% |
| turntable-mug | 4% | 6% | 5% | 8% |
| turntable-mug | 4% | 6% | 5% | 8% |
| turntable-masked-mug | 32% | 43% | 33% | 43% |
| turntable-masked-mug | 32% | 43% | 33% | 43% |
| turntable-masked-mug | 32% | 43% | 33% | 43% |
| turntable-charuco-mug | 6% | 12% | 7% | 11% |
| turntable-charuco-mug | 6% | 12% | 7% | 11% |
| turntable-charuco-mug | 6% | 12% | 7% | 11% |
| orbit-blob | 2% | 8% | 5% | 12% |
| orbit-blob | 2% | 8% | 5% | 12% |
| turntable-blob | 2% | 7% | 5% | 10% |
| turntable-blob | 2% | 7% | 5% | 10% |
| turntable-blob | 2% | 7% | 5% | 10% |
| turntable-masked-blob | 32% | 35% | 34% | 40% |
| turntable-masked-blob | 32% | 35% | 34% | 40% |
| turntable-masked-blob | 32% | 35% | 34% | 40% |
| turntable-charuco-blob | 5% | 8% | 5% | 8% |
| turntable-charuco-blob | 5% | 8% | 5% | 8% |
| turntable-charuco-blob | 5% | 8% | 5% | 8% |
| orbit-book | 2% | 8% | 5% | 8% |
| orbit-book | 2% | 8% | 5% | 8% |
| turntable-book | 3% | 6% | 7% | 10% |
| turntable-book | 3% | 6% | 7% | 10% |
| turntable-book | 3% | 6% | 7% | 10% |
| turntable-masked-book | 23% | 27% | 31% | 33% |
| turntable-masked-book | 23% | 27% | 31% | 33% |
| turntable-masked-book | 23% | 27% | 31% | 33% |
| turntable-charuco-book | 4% | 7% | 6% | 8% |
| turntable-charuco-book | 4% | 7% | 6% | 8% |
| turntable-charuco-book | 4% | 7% | 6% | 8% |

## Columns

- placed: frames the tracker located and fused, of all frames.
- rot err: median rotation error between consecutive placed frames.
- ATE: camera position error after similarity alignment to truth.
- F tracked: F-score at 5 mm on the object, aligned only by the estimated camera track. This is what a user gets.
- F shape: the same after a rigid ICP touch-up, so it scores shape alone.
- chamfer: symmetric mean surface distance, tracked alignment.
- off-object: share of the mesh outside the object (table, wall, smear).
- parts: connected components in the exported mesh.
