# Orbit and ISNet runs

The runs behind findings 5 and 8 in [object-engine.md](object-engine.md). Orbits ran after the fusion margin and the silhouette check landed, with true masks (`object`) and ISNet masks (`object-isnet`). The ISNet turntable runs are from before the silhouette check, which does not apply to a turned object. Turntable+mask is left out: its blacked-out frames leave nothing for a model to segment. Regenerate from `sidecar/` with:

```
python -m monocle_eval baseline --only orbit --engine object,object-isnet --reuse-depth
python -m monocle_eval baseline --only turntable-box turntable-book turntable-mug turntable-blob turntable-charuco --engine object-isnet --reuse-depth
```

## Orbits

Mean F tracked counts a failed run as 0.

| mode  | engine       | depth | runs | meshes | frames placed | mean F tracked |
| ----- | ------------ | ----- | ---- | ------ | ------------- | -------------- |
| orbit | object       | da2   | 4    | 4      | 100%          | 0.64           |
| orbit | object       | gt    | 4    | 4      | 100%          | 0.99           |
| orbit | object-isnet | da2   | 4    | 4      | 100%          | 0.64           |
| orbit | object-isnet | gt    | 4    | 4      | 100%          | 0.99           |

| fixture    | engine       | depth | placed | rot err (deg) | ATE (mm) | F tracked | F shape | chamfer (mm) | off-object | parts | time (s) | result |
| ---------- | ------------ | ----- | ------ | ------------- | -------- | --------- | ------- | ------------ | ---------- | ----- | -------- | ------ |
| orbit-box  | object       | gt    | 36/36  | 0.03          | 0.9      | 1.00      | 1.00    | 0.8          | 2%         | 6     | 12       | ok     |
| orbit-box  | object       | da2   | 36/36  | 0.17          | 6.9      | 0.52      | 0.83    | 4.5          | 0%         | 1     | 11       | ok     |
| orbit-box  | object-isnet | gt    | 36/36  | 0.03          | 0.9      | 1.00      | 1.00    | 0.8          | 0%         | 6     | 122      | ok     |
| orbit-box  | object-isnet | da2   | 36/36  | 0.17          | 6.9      | 0.50      | 0.83    | 4.6          | 0%         | 1     | 22       | ok     |
| orbit-mug  | object       | gt    | 36/36  | 0.08          | 3.3      | 0.97      | 0.97    | 1.3          | 2%         | 2     | 10       | ok     |
| orbit-mug  | object       | da2   | 36/36  | 0.05          | 1.4      | 0.75      | 0.85    | 4.5          | 0%         | 3     | 9        | ok     |
| orbit-mug  | object-isnet | gt    | 36/36  | 0.08          | 3.3      | 0.97      | 0.97    | 1.3          | 0%         | 2     | 23       | ok     |
| orbit-mug  | object-isnet | da2   | 36/36  | 0.05          | 1.4      | 0.75      | 0.85    | 4.5          | 0%         | 3     | 22       | ok     |
| orbit-blob | object       | gt    | 36/36  | 0.06          | 2.0      | 1.00      | 0.99    | 1.0          | 2%         | 8     | 10       | ok     |
| orbit-blob | object       | da2   | 36/36  | 0.31          | 17.5     | 0.32      | 0.81    | 8.4          | 0%         | 3     | 8        | ok     |
| orbit-blob | object-isnet | gt    | 36/36  | 0.06          | 2.0      | 0.99      | 0.99    | 1.0          | 0%         | 8     | 27       | ok     |
| orbit-blob | object-isnet | da2   | 36/36  | 0.31          | 17.5     | 0.30      | 0.81    | 8.5          | 0%         | 3     | 21       | ok     |
| orbit-book | object       | gt    | 36/36  | 0.13          | 7.5      | 0.99      | 1.00    | 2.4          | 8%         | 2     | 10       | ok     |
| orbit-book | object       | da2   | 36/36  | 0.05          | 1.2      | 1.00      | 1.00    | 2.5          | 11%        | 1     | 9        | ok     |
| orbit-book | object-isnet | gt    | 36/36  | 0.13          | 7.5      | 0.99      | 1.00    | 2.4          | 0%         | 3     | 23       | ok     |
| orbit-book | object-isnet | da2   | 36/36  | 0.05          | 1.2      | 1.00      | 1.00    | 2.5          | 42%        | 1     | 22       | ok     |

## Turntables, ISNet masks

| mode            | engine       | depth | runs | meshes | frames placed | mean F tracked |
| --------------- | ------------ | ----- | ---- | ------ | ------------- | -------------- |
| turntable       | object-isnet | da2   | 4    | 4      | 100%          | 0.59           |
| turntable       | object-isnet | gt    | 4    | 4      | 100%          | 0.99           |
| turntable+board | object-isnet | da2   | 4    | 4      | 100%          | 0.31           |
| turntable+board | object-isnet | gt    | 4    | 4      | 100%          | 0.99           |

| fixture                | engine       | depth | placed | rot err (deg) | ATE (mm) | F tracked | F shape | chamfer (mm) | off-object | parts | time (s) | result |
| ---------------------- | ------------ | ----- | ------ | ------------- | -------- | --------- | ------- | ------------ | ---------- | ----- | -------- | ------ |
| turntable-box          | object-isnet | gt    | 36/36  | 0.14          | 1.5      | 1.00      | 1.00    | 1.2          | 0%         | 4     | 30       | ok     |
| turntable-box          | object-isnet | da2   | 36/36  | 0.42          | 14.5     | 0.42      | 0.97    | 6.0          | 5%         | 1     | 30       | ok     |
| turntable-charuco-box  | object-isnet | gt    | 36/36  | 0.06          | 1.0      | 1.00      | 1.00    | 0.9          | 0%         | 2     | 43       | ok     |
| turntable-charuco-box  | object-isnet | da2   | 36/36  | 0.33          | 17.3     | 0.48      | 0.59    | 6.9          | 9%         | 8     | 152      | ok     |
| turntable-mug          | object-isnet | gt    | 36/36  | 0.20          | 2.1      | 0.97      | 0.97    | 1.3          | 0%         | 2     | 85       | ok     |
| turntable-mug          | object-isnet | da2   | 36/36  | 0.28          | 9.2      | 0.68      | 0.91    | 4.6          | 45%        | 2     | 46       | ok     |
| turntable-charuco-mug  | object-isnet | gt    | 36/36  | 0.08          | 1.6      | 0.97      | 0.97    | 1.1          | 0%         | 3     | 64       | ok     |
| turntable-charuco-mug  | object-isnet | da2   | 36/36  | 0.37          | 24.2     | 0.30      | 0.57    | 11.4         | 5%         | 3     | 55       | ok     |
| turntable-blob         | object-isnet | gt    | 36/36  | 0.14          | 1.5      | 0.99      | 0.99    | 1.0          | 0%         | 1     | 17       | ok     |
| turntable-blob         | object-isnet | da2   | 36/36  | 0.37          | 14.6     | 0.39      | 0.85    | 6.6          | 0%         | 2     | 17       | ok     |
| turntable-charuco-blob | object-isnet | gt    | 36/36  | 0.07          | 0.9      | 0.99      | 0.99    | 0.8          | 0%         | 1     | 54       | ok     |
| turntable-charuco-blob | object-isnet | da2   | 36/36  | 0.35          | 19.8     | 0.36      | 0.70    | 7.3          | 1%         | 2     | 46       | ok     |
| turntable-book         | object-isnet | gt    | 36/36  | 0.16          | 2.3      | 1.00      | 1.00    | 1.5          | 0%         | 4     | 28       | ok     |
| turntable-book         | object-isnet | da2   | 36/36  | 0.21          | 8.3      | 0.87      | 0.98    | 2.4          | 24%        | 3     | 17       | ok     |
| turntable-charuco-book | object-isnet | gt    | 36/36  | 0.09          | 1.2      | 1.00      | 1.00    | 1.1          | 0%         | 4     | 38       | ok     |
| turntable-charuco-book | object-isnet | da2   | 36/36  | 0.21          | 14.4     | 0.08      | 0.10    | 16.9         | 87%        | 12    | 41       | ok     |
