# Walk recipe baseline, with full-resolution tracking

Generated 2026-12-07 on Darwin arm64, fixture generator v1. Regenerate with `python -m monocle_eval baseline` from `sidecar/`.

## By capture mode

Mean F tracked counts a failed run as 0.

| mode            | depth | runs | meshes | frames placed | mean F tracked |
| --------------- | ----- | ---- | ------ | ------------- | -------------- |
| orbit           | da2   | 4    | 4      | 100%          | 0.26           |
| orbit           | gt    | 4    | 4      | 100%          | 0.31           |
| turntable       | da2   | 4    | 0      | 0%            | 0.00           |
| turntable       | gt    | 4    | 0      | 0%            | 0.00           |
| turntable+board | da2   | 4    | 4      | 99%           | 0.03           |
| turntable+board | gt    | 4    | 4      | 99%           | 0.06           |
| turntable+mask  | da2   | 4    | 4      | 58%           | 0.13           |
| turntable+mask  | gt    | 4    | 4      | 58%           | 0.08           |

## Every run

| fixture                | depth | placed | rot err (deg) | ATE (mm) | F tracked | F shape | chamfer (mm) | off-object | parts | time (s) | result |
| ---------------------- | ----- | ------ | ------------- | -------- | --------- | ------- | ------------ | ---------- | ----- | -------- | ------ |
| orbit-box              | gt    | 36/36  | 0.73          | 10.4     | 0.15      | 0.61    | 7.2          | 98%        | 18    | 10       | ok     |
| orbit-box              | da2   | 36/36  | 0.73          | 12.3     | 0.20      | 0.54    | 7.2          | 98%        | 14    | 44       | ok     |
| turntable-box          | gt    | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-box          | da2   | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 35       | fail   |
| turntable-masked-box   | gt    | 35/36  | 3.64          | 73.0     | 0.17      | 0.31    | 14.1         | 98%        | 7     | 7        | ok     |
| turntable-masked-box   | da2   | 35/36  | 3.64          | 72.9     | 0.20      | 0.52    | 14.1         | 90%        | 4     | 37       | ok     |
| turntable-charuco-box  | gt    | 36/36  | 2.63          | 46.8     | 0.00      | n/a     | 50.8         | 100%       | 680   | 24       | ok     |
| turntable-charuco-box  | da2   | 36/36  | 2.63          | 47.6     | 0.01      | n/a     | 43.6         | 100%       | 301   | 53       | ok     |
| orbit-mug              | gt    | 36/36  | 0.81          | 13.6     | 0.37      | 0.54    | 8.1          | 99%        | 26    | 10       | ok     |
| orbit-mug              | da2   | 36/36  | 0.81          | 16.2     | 0.18      | 0.37    | 10.3         | 99%        | 25    | 47       | ok     |
| turntable-mug          | gt    | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-mug          | da2   | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 35       | fail   |
| turntable-masked-mug   | gt    | 4/36   | 9.48          | 43.0     | 0.00      | n/a     | n/a          | 100%       | 8     | 5        | ok     |
| turntable-masked-mug   | da2   | 4/36   | 9.48          | 42.6     | 0.00      | n/a     | n/a          | 100%       | 2     | 36       | ok     |
| turntable-charuco-mug  | gt    | 35/36  | 3.05          | 132.7    | 0.00      | n/a     | n/a          | 100%       | 3     | 11       | ok     |
| turntable-charuco-mug  | da2   | 35/36  | 3.05          | 130.2    | 0.00      | n/a     | n/a          | 100%       | 22    | 52       | ok     |
| orbit-blob             | gt    | 36/36  | 1.27          | 16.7     | 0.29      | 0.74    | 6.2          | 98%        | 24    | 7        | ok     |
| orbit-blob             | da2   | 36/36  | 1.27          | 16.4     | 0.23      | 0.48    | 7.0          | 99%        | 14    | 45       | ok     |
| turntable-blob         | gt    | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-blob         | da2   | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 35       | fail   |
| turntable-masked-blob  | gt    | 9/36   | 8.24          | 62.3     | 0.00      | n/a     | 46.5         | 100%       | 20    | 8        | ok     |
| turntable-masked-blob  | da2   | 9/36   | 8.24          | 60.8     | 0.00      | 0.13    | 55.2         | 99%        | 2     | 36       | ok     |
| turntable-charuco-blob | gt    | 36/36  | 2.15          | 74.8     | 0.04      | n/a     | 26.1         | 100%       | 871   | 20       | ok     |
| turntable-charuco-blob | da2   | 36/36  | 2.15          | 73.7     | 0.02      | n/a     | 25.0         | 100%       | 183   | 55       | ok     |
| orbit-book             | gt    | 36/36  | 0.87          | 21.6     | 0.43      | 0.50    | 4.8          | 99%        | 97    | 11       | ok     |
| orbit-book             | da2   | 36/36  | 0.87          | 22.2     | 0.43      | 0.43    | 4.6          | 99%        | 73    | 49       | ok     |
| turntable-book         | gt    | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-book         | da2   | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 35       | fail   |
| turntable-masked-book  | gt    | 36/36  | 4.13          | 59.8     | 0.14      | 0.29    | 9.4          | 99%        | 61    | 15       | ok     |
| turntable-masked-book  | da2   | 36/36  | 4.13          | 59.4     | 0.32      | 0.45    | 8.8          | 96%        | 4     | 38       | ok     |
| turntable-charuco-book | gt    | 36/36  | 1.92          | 34.4     | 0.21      | 0.52    | 12.2         | 94%        | 5     | 10       | ok     |
| turntable-charuco-book | da2   | 36/36  | 1.92          | 39.3     | 0.07      | 0.51    | 14.2         | 98%        | 8     | 48       | ok     |

## Depth Anything V2 scale drift

Median relative depth error on object pixels. Frozen: one inverse-depth affine fit on the first frame and reused, as the live engine does. Refit: a fresh affine every frame (the best a per-frame scale could do).

| fixture                | frozen median | frozen worst | refit median | refit worst |
| ---------------------- | ------------- | ------------ | ------------ | ----------- |
| orbit-box              | 5%            | 9%           | 3%           | 4%          |
| turntable-box          | 8%            | 10%          | 4%           | 6%          |
| turntable-masked-box   | 24%           | 27%          | 34%          | 37%         |
| turntable-charuco-box  | 10%           | 13%          | 5%           | 6%          |
| orbit-mug              | 3%            | 6%           | 5%           | 8%          |
| turntable-mug          | 4%            | 6%           | 5%           | 8%          |
| turntable-masked-mug   | 32%           | 43%          | 33%          | 43%         |
| turntable-charuco-mug  | 6%            | 12%          | 7%           | 11%         |
| orbit-blob             | 2%            | 8%           | 5%           | 12%         |
| turntable-blob         | 2%            | 7%           | 5%           | 10%         |
| turntable-masked-blob  | 32%           | 35%          | 34%          | 40%         |
| turntable-charuco-blob | 5%            | 8%           | 5%           | 8%          |
| orbit-book             | 2%            | 8%           | 5%           | 8%          |
| turntable-book         | 3%            | 6%           | 7%           | 10%         |
| turntable-masked-book  | 23%           | 27%          | 31%          | 33%         |
| turntable-charuco-book | 4%            | 7%           | 6%           | 8%          |

## Columns

- placed: frames the tracker located and fused, of all frames.
- rot err: median rotation error between consecutive placed frames.
- ATE: camera position error after similarity alignment to truth.
- F tracked: F-score at 5 mm on the object, aligned only by the estimated camera track. This is what a user gets.
- F shape: the same after a rigid ICP touch-up, so it scores shape alone.
- chamfer: symmetric mean surface distance, tracked alignment.
- off-object: share of the mesh outside the object (table, wall, smear).
- parts: connected components in the exported mesh.
