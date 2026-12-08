# Walk recipe baseline, before full-resolution tracking

Generated 2026-12-07 on Darwin arm64, fixture generator v1. Regenerate with `python -m monocle_eval baseline` from `sidecar/`.

## By capture mode

Mean F tracked counts a failed run as 0.

| mode            | depth | runs | meshes | frames placed | mean F tracked |
| --------------- | ----- | ---- | ------ | ------------- | -------------- |
| orbit           | da2   | 4    | 4      | 50%           | 0.07           |
| orbit           | gt    | 4    | 4      | 50%           | 0.07           |
| turntable       | da2   | 4    | 1      | 1%            | 0.00           |
| turntable       | gt    | 4    | 1      | 1%            | 0.00           |
| turntable+board | da2   | 4    | 4      | 24%           | 0.04           |
| turntable+board | gt    | 4    | 4      | 24%           | 0.04           |
| turntable+mask  | da2   | 4    | 3      | 28%           | 0.00           |
| turntable+mask  | gt    | 4    | 3      | 28%           | 0.00           |

## Every run

| fixture                | depth | placed | rot err (deg) | ATE (mm) | F tracked | F shape | chamfer (mm) | off-object | parts | time (s) | result |
| ---------------------- | ----- | ------ | ------------- | -------- | --------- | ------- | ------------ | ---------- | ----- | -------- | ------ |
| orbit-box              | gt    | 21/36  | 6.30          | 43.3     | 0.18      | 0.25    | 14.3         | 95%        | 3     | 4        | ok     |
| orbit-box              | da2   | 21/36  | 6.30          | 43.3     | 0.16      | 0.26    | 14.7         | 95%        | 4     | 39       | ok     |
| turntable-box          | gt    | 2/36   | 10.00         | 57.4     | 0.00      | n/a     | n/a          | 100%       | 4     | 1        | ok     |
| turntable-box          | da2   | 2/36   | 10.00         | 57.4     | 0.00      | n/a     | n/a          | 100%       | 3     | 37       | ok     |
| turntable-masked-box   | gt    | 3/36   | 14.90         | 11.4     | 0.00      | n/a     | n/a          | 100%       | 1     | 3        | ok     |
| turntable-masked-box   | da2   | 3/36   | 14.90         | 11.2     | 0.00      | 0.00    | 51.8         | 100%       | 4     | 36       | ok     |
| turntable-charuco-box  | gt    | 3/36   | 12.12         | 34.7     | 0.00      | n/a     | n/a          | 100%       | 4     | 1        | ok     |
| turntable-charuco-box  | da2   | 3/36   | 12.12         | 34.4     | 0.00      | n/a     | n/a          | 100%       | 2     | 35       | ok     |
| orbit-mug              | gt    | 3/36   | 17.20         | 6.8      | 0.00      | n/a     | n/a          | 100%       | 33    | 2        | ok     |
| orbit-mug              | da2   | 3/36   | 17.20         | 6.7      | 0.00      | n/a     | n/a          | 100%       | 2     | 39       | ok     |
| turntable-mug          | gt    | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-mug          | da2   | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 38       | fail   |
| turntable-masked-mug   | gt    | 2/36   | 18.11         | 89.4     | 0.00      | n/a     | n/a          | 100%       | 12    | 1        | ok     |
| turntable-masked-mug   | da2   | 2/36   | 18.11         | 89.4     | 0.00      | n/a     | n/a          | 100%       | 5     | 36       | ok     |
| turntable-charuco-mug  | gt    | 3/36   | 56.42         | 205.2    | 0.00      | n/a     | n/a          | 100%       | 2     | 1        | ok     |
| turntable-charuco-mug  | da2   | 3/36   | 56.42         | 205.3    | 0.00      | n/a     | n/a          | 100%       | 9     | 37       | ok     |
| orbit-blob             | gt    | 36/36  | 5.45          | 62.0     | 0.11      | 0.14    | 12.8         | 99%        | 382   | 25       | ok     |
| orbit-blob             | da2   | 36/36  | 5.45          | 62.7     | 0.09      | 0.12    | 13.8         | 99%        | 287   | 78       | ok     |
| turntable-blob         | gt    | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-blob         | da2   | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 35       | fail   |
| turntable-masked-blob  | gt    | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 0        | fail   |
| turntable-masked-blob  | da2   | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 40       | fail   |
| turntable-charuco-blob | gt    | 19/36  | 7.58          | 114.9    | 0.17      | 0.18    | 18.6         | 90%        | 2     | 3        | ok     |
| turntable-charuco-blob | da2   | 19/36  | 7.58          | 114.9    | 0.16      | 0.19    | 18.1         | 90%        | 4     | 39       | ok     |
| orbit-book             | gt    | 12/36  | 4.99          | 42.8     | 0.00      | n/a     | 71.8         | 100%       | 7     | 8        | ok     |
| orbit-book             | da2   | 12/36  | 4.99          | 43.4     | 0.02      | 0.22    | 40.9         | 97%        | 3     | 37       | ok     |
| turntable-book         | gt    | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-book         | da2   | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 36       | fail   |
| turntable-masked-book  | gt    | 36/36  | 10.97         | 194.1    | 0.00      | n/a     | 72.3         | 100%       | 17    | 7        | ok     |
| turntable-masked-book  | da2   | 36/36  | 10.97         | 193.3    | 0.00      | n/a     | n/a          | 100%       | 23    | 70       | ok     |
| turntable-charuco-book | gt    | 10/36  | 9.59          | 35.1     | 0.00      | n/a     | n/a          | 100%       | 7     | 3        | ok     |
| turntable-charuco-book | da2   | 10/36  | 9.59          | 35.1     | 0.00      | n/a     | n/a          | 100%       | 5     | 38       | ok     |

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
