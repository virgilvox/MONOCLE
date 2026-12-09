# Reconstruction baseline

Generated 2026-12-08 on Darwin arm64, fixture generator v2. Regenerate with `python -m monocle_eval baseline` from `sidecar/`.

## By capture mode

Mean F tracked counts a failed run as 0.

| mode            | engine    | depth | runs | meshes | frames placed | mean F tracked |
| --------------- | --------- | ----- | ---- | ------ | ------------- | -------------- |
| orbit           | object    | da2   | 4    | 4      | 100%          | 0.38           |
| orbit           | object    | gt    | 4    | 4      | 100%          | 0.97           |
| orbit           | walk      | da2   | 4    | 4      | 100%          | 0.54           |
| orbit           | walk      | gt    | 4    | 4      | 100%          | 0.61           |
| turntable       | object    | da2   | 4    | 4      | 100%          | 0.55           |
| turntable       | object    | gt    | 4    | 4      | 100%          | 0.83           |
| turntable       | object-bg | da2   | 4    | 4      | 100%          | 0.50           |
| turntable       | object-bg | gt    | 4    | 4      | 100%          | 0.83           |
| turntable       | walk      | da2   | 4    | 0      | 0%            | 0.00           |
| turntable       | walk      | gt    | 4    | 0      | 0%            | 0.00           |
| turntable+board | object    | da2   | 4    | 4      | 100%          | 0.47           |
| turntable+board | object    | gt    | 4    | 4      | 100%          | 0.91           |
| turntable+board | object-bg | da2   | 4    | 4      | 100%          | 0.44           |
| turntable+board | object-bg | gt    | 4    | 4      | 100%          | 0.99           |
| turntable+board | walk      | da2   | 4    | 4      | 99%           | 0.04           |
| turntable+board | walk      | gt    | 4    | 4      | 99%           | 0.09           |
| turntable+mask  | object    | da2   | 4    | 4      | 100%          | 0.09           |
| turntable+mask  | object    | gt    | 4    | 4      | 100%          | 0.84           |
| turntable+mask  | object-bg | da2   | 4    | 4      | 100%          | 0.16           |
| turntable+mask  | object-bg | gt    | 4    | 4      | 100%          | 0.92           |
| turntable+mask  | walk      | da2   | 4    | 4      | 58%           | 0.14           |
| turntable+mask  | walk      | gt    | 4    | 4      | 58%           | 0.14           |

## Every run

| fixture                | engine    | depth | placed | rot err (deg) | ATE (mm) | F tracked | F shape | chamfer (mm) | off-object | parts | time (s) | result |
| ---------------------- | --------- | ----- | ------ | ------------- | -------- | --------- | ------- | ------------ | ---------- | ----- | -------- | ------ |
| orbit-box              | walk      | gt    | 36/36  | 0.73          | 10.4     | 0.24      | 0.99    | 5.8          | 0%         | 2     | 6        | ok     |
| orbit-box              | walk      | da2   | 36/36  | 0.73          | 12.3     | 0.36      | 0.95    | 5.6          | 0%         | 1     | 6        | ok     |
| orbit-box              | object    | gt    | 36/36  | 0.03          | 0.9      | 1.00      | 1.00    | 0.8          | 0%         | 3     | 9        | ok     |
| orbit-box              | object    | da2   | 36/36  | 0.17          | 6.9      | 0.44      | 0.66    | 5.3          | 0%         | 2     | 7        | ok     |
| turntable-box          | walk      | gt    | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-box          | walk      | da2   | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-box          | object    | gt    | 36/36  | 0.32          | 3.8      | 0.99      | 1.00    | 1.4          | 0%         | 1     | 4        | ok     |
| turntable-box          | object    | da2   | 36/36  | 0.49          | 14.9     | 0.52      | 1.00    | 5.3          | 1%         | 5     | 3        | ok     |
| turntable-box          | object-bg | gt    | 36/36  | 0.32          | 3.2      | 1.00      | 1.00    | 1.3          | 1%         | 3     | 5        | ok     |
| turntable-box          | object-bg | da2   | 36/36  | 0.43          | 13.6     | 0.57      | 1.00    | 4.4          | 5%         | 1     | 5        | ok     |
| turntable-masked-box   | walk      | gt    | 35/36  | 3.64          | 73.0     | 0.22      | 0.55    | 14.3         | 27%        | 1     | 4        | ok     |
| turntable-masked-box   | walk      | da2   | 35/36  | 3.64          | 72.9     | 0.21      | 0.54    | 14.2         | 73%        | 2     | 2        | ok     |
| turntable-masked-box   | object    | gt    | 36/36  | 0.29          | 7.2      | 0.88      | 1.00    | 2.9          | 0%         | 3     | 4        | ok     |
| turntable-masked-box   | object    | da2   | 36/36  | 1.41          | 80.7     | 0.13      | 0.19    | 21.0         | 62%        | 6     | 3        | ok     |
| turntable-masked-box   | object-bg | gt    | 36/36  | 0.24          | 3.6      | 0.99      | 1.00    | 2.1          | 0%         | 2     | 5        | ok     |
| turntable-masked-box   | object-bg | da2   | 36/36  | 1.89          | 97.0     | 0.17      | 0.20    | 23.8         | 77%        | 2     | 4        | ok     |
| turntable-charuco-box  | walk      | gt    | 36/36  | 2.63          | 46.8     | 0.01      | 0.09    | 45.7         | 96%        | 1     | 14       | ok     |
| turntable-charuco-box  | walk      | da2   | 36/36  | 2.63          | 47.6     | 0.02      | 0.07    | 41.5         | 91%        | 2     | 11       | ok     |
| turntable-charuco-box  | object    | gt    | 36/36  | 0.31          | 4.5      | 0.99      | 1.00    | 1.8          | 0%         | 4     | 4        | ok     |
| turntable-charuco-box  | object    | da2   | 36/36  | 0.51          | 12.1     | 0.54      | 1.00    | 4.6          | 2%         | 1     | 3        | ok     |
| turntable-charuco-box  | object-bg | gt    | 36/36  | 0.08          | 1.2      | 1.00      | 1.00    | 0.8          | 0%         | 4     | 12       | ok     |
| turntable-charuco-box  | object-bg | da2   | 36/36  | 0.44          | 16.1     | 0.55      | 0.58    | 6.4          | 3%         | 4     | 11       | ok     |
| orbit-mug              | walk      | gt    | 36/36  | 0.81          | 13.6     | 0.86      | 0.97    | 3.5          | 0%         | 1     | 6        | ok     |
| orbit-mug              | walk      | da2   | 36/36  | 0.81          | 16.2     | 0.47      | 0.87    | 5.6          | 0%         | 1     | 8        | ok     |
| orbit-mug              | object    | gt    | 36/36  | 0.08          | 3.3      | 0.97      | 0.97    | 1.3          | 0%         | 1     | 9        | ok     |
| orbit-mug              | object    | da2   | 36/36  | 0.05          | 1.4      | 0.11      | 0.40    | 10.5         | 0%         | 2     | 8        | ok     |
| turntable-mug          | walk      | gt    | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-mug          | walk      | da2   | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-mug          | object    | gt    | 36/36  | 0.55          | 8.1      | 0.39      | 0.96    | 5.9          | 0%         | 1     | 3        | ok     |
| turntable-mug          | object    | da2   | 36/36  | 0.61          | 14.1     | 0.71      | 0.85    | 4.8          | 0%         | 1     | 3        | ok     |
| turntable-mug          | object-bg | gt    | 36/36  | 0.51          | 9.1      | 0.40      | 0.97    | 6.0          | 0%         | 2     | 4        | ok     |
| turntable-mug          | object-bg | da2   | 36/36  | 0.69          | 22.3     | 0.41      | 0.89    | 7.5          | 2%         | 4     | 4        | ok     |
| turntable-masked-mug   | walk      | gt    | 4/36   | 9.48          | 43.0     | 0.00      | n/a     | n/a          | 100%       | 8     | 5        | ok     |
| turntable-masked-mug   | walk      | da2   | 4/36   | 9.48          | 42.6     | 0.00      | n/a     | n/a          | 100%       | 2     | 1        | ok     |
| turntable-masked-mug   | object    | gt    | 36/36  | 0.64          | 8.3      | 0.57      | 0.96    | 5.0          | 0%         | 4     | 3        | ok     |
| turntable-masked-mug   | object    | da2   | 36/36  | 1.51          | 67.8     | 0.11      | 0.18    | 20.6         | 49%        | 2     | 2        | ok     |
| turntable-masked-mug   | object-bg | gt    | 36/36  | 0.51          | 7.1      | 0.76      | 0.96    | 3.7          | 0%         | 2     | 4        | ok     |
| turntable-masked-mug   | object-bg | da2   | 36/36  | 1.81          | 73.0     | 0.09      | 0.33    | 21.0         | 47%        | 1     | 4        | ok     |
| turntable-charuco-mug  | walk      | gt    | 35/36  | 3.05          | 132.7    | 0.00      | n/a     | n/a          | 100%       | 3     | 11       | ok     |
| turntable-charuco-mug  | walk      | da2   | 35/36  | 3.05          | 130.2    | 0.00      | n/a     | n/a          | 100%       | 22    | 17       | ok     |
| turntable-charuco-mug  | object    | gt    | 36/36  | 0.62          | 8.7      | 0.73      | 0.96    | 4.5          | 0%         | 3     | 4        | ok     |
| turntable-charuco-mug  | object    | da2   | 36/36  | 0.79          | 26.8     | 0.29      | 0.91    | 10.0         | 3%         | 2     | 3        | ok     |
| turntable-charuco-mug  | object-bg | gt    | 36/36  | 0.07          | 1.7      | 0.98      | 0.97    | 1.1          | 0%         | 3     | 12       | ok     |
| turntable-charuco-mug  | object-bg | da2   | 36/36  | 0.44          | 23.2     | 0.38      | 0.63    | 9.4          | 6%         | 2     | 11       | ok     |
| orbit-blob             | walk      | gt    | 36/36  | 1.27          | 16.7     | 0.48      | 0.97    | 5.0          | 0%         | 1     | 4        | ok     |
| orbit-blob             | walk      | da2   | 36/36  | 1.27          | 16.4     | 0.43      | 0.86    | 5.7          | 0%         | 3     | 6        | ok     |
| orbit-blob             | object    | gt    | 36/36  | 0.06          | 2.0      | 0.94      | 0.94    | 1.6          | 0%         | 4     | 9        | ok     |
| orbit-blob             | object    | da2   | 36/36  | 0.31          | 17.5     | 0.27      | 0.38    | 14.3         | 14%        | 2     | 7        | ok     |
| turntable-blob         | walk      | gt    | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-blob         | walk      | da2   | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-blob         | object    | gt    | 36/36  | 0.48          | 5.6      | 0.93      | 0.94    | 2.6          | 0%         | 3     | 3        | ok     |
| turntable-blob         | object    | da2   | 36/36  | 0.69          | 20.6     | 0.27      | 0.62    | 9.9          | 6%         | 1     | 3        | ok     |
| turntable-blob         | object-bg | gt    | 36/36  | 0.47          | 6.2      | 0.94      | 0.96    | 2.6          | 0%         | 2     | 4        | ok     |
| turntable-blob         | object-bg | da2   | 36/36  | 0.61          | 22.2     | 0.25      | 0.65    | 10.3         | 7%         | 2     | 4        | ok     |
| turntable-masked-blob  | walk      | gt    | 9/36   | 8.24          | 62.3     | 0.00      | n/a     | 46.5         | 100%       | 20    | 8        | ok     |
| turntable-masked-blob  | walk      | da2   | 9/36   | 8.24          | 60.8     | 0.00      | 0.13    | 55.2         | 99%        | 2     | 2        | ok     |
| turntable-masked-blob  | object    | gt    | 36/36  | 0.54          | 7.8      | 0.90      | 0.94    | 3.5          | 0%         | 3     | 3        | ok     |
| turntable-masked-blob  | object    | da2   | 36/36  | 1.19          | 67.8     | 0.11      | 0.15    | 23.1         | 51%        | 6     | 3        | ok     |
| turntable-masked-blob  | object-bg | gt    | 36/36  | 0.52          | 5.8      | 0.93      | 0.95    | 2.9          | 0%         | 1     | 4        | ok     |
| turntable-masked-blob  | object-bg | da2   | 36/36  | 1.08          | 24.4     | 0.40      | 0.52    | 7.7          | 4%         | 3     | 4        | ok     |
| turntable-charuco-blob | walk      | gt    | 36/36  | 2.15          | 74.8     | 0.14      | 0.22    | 24.5         | 64%        | 1     | 12       | ok     |
| turntable-charuco-blob | walk      | da2   | 36/36  | 2.15          | 73.7     | 0.14      | 0.23    | 23.0         | 61%        | 1     | 12       | ok     |
| turntable-charuco-blob | object    | gt    | 36/36  | 0.44          | 5.4      | 0.92      | 0.94    | 3.0          | 0%         | 1     | 3        | ok     |
| turntable-charuco-blob | object    | da2   | 36/36  | 0.77          | 19.6     | 0.42      | 0.47    | 7.7          | 4%         | 1     | 3        | ok     |
| turntable-charuco-blob | object-bg | gt    | 36/36  | 0.08          | 1.8      | 0.99      | 0.99    | 0.9          | 0%         | 1     | 14       | ok     |
| turntable-charuco-blob | object-bg | da2   | 36/36  | 0.46          | 24.2     | 0.26      | 0.74    | 9.1          | 1%         | 3     | 13       | ok     |
| orbit-book             | walk      | gt    | 36/36  | 0.87          | 21.6     | 0.87      | 0.93    | 2.8          | 3%         | 2     | 8        | ok     |
| orbit-book             | walk      | da2   | 36/36  | 0.87          | 22.2     | 0.91      | 0.92    | 2.3          | 13%        | 2     | 9        | ok     |
| orbit-book             | object    | gt    | 36/36  | 0.13          | 7.5      | 0.98      | 0.99    | 2.4          | 0%         | 1     | 14       | ok     |
| orbit-book             | object    | da2   | 36/36  | 0.05          | 1.2      | 0.71      | 0.81    | 4.1          | 0%         | 1     | 10       | ok     |
| turntable-book         | walk      | gt    | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-book         | walk      | da2   | 0/36   | n/a           | n/a      | n/a       | n/a     | n/a          | n/a        | n/a   | 1        | fail   |
| turntable-book         | object    | gt    | 36/36  | 0.25          | 4.6      | 0.98      | 1.00    | 1.7          | 0%         | 4     | 5        | ok     |
| turntable-book         | object    | da2   | 36/36  | 0.31          | 15.0     | 0.71      | 0.96    | 4.4          | 3%         | 3     | 6        | ok     |
| turntable-book         | object-bg | gt    | 36/36  | 0.22          | 3.8      | 1.00      | 1.00    | 1.6          | 1%         | 4     | 7        | ok     |
| turntable-book         | object-bg | da2   | 36/36  | 0.28          | 13.7     | 0.76      | 0.95    | 3.7          | 12%        | 5     | 7        | ok     |
| turntable-masked-book  | walk      | gt    | 36/36  | 4.13          | 59.8     | 0.34      | 0.74    | 7.5          | 2%         | 2     | 11       | ok     |
| turntable-masked-book  | walk      | da2   | 36/36  | 4.13          | 59.4     | 0.35      | 0.55    | 8.3          | 81%        | 4     | 3        | ok     |
| turntable-masked-book  | object    | gt    | 36/36  | 0.25          | 4.6      | 0.99      | 0.99    | 1.6          | 0%         | 1     | 5        | ok     |
| turntable-masked-book  | object    | da2   | 36/36  | 3.80          | 146.8    | 0.00      | n/a     | n/a          | 100%       | 3     | 5        | ok     |
| turntable-masked-book  | object-bg | gt    | 36/36  | 0.22          | 3.6      | 0.99      | 1.00    | 1.9          | 0%         | 3     | 6        | ok     |
| turntable-masked-book  | object-bg | da2   | 36/36  | 4.03          | 146.5    | 0.00      | n/a     | n/a          | 100%       | 2     | 7        | ok     |
| turntable-charuco-book | walk      | gt    | 36/36  | 1.92          | 34.4     | 0.23      | 0.32    | 18.3         | 0%         | 1     | 12       | ok     |
| turntable-charuco-book | walk      | da2   | 36/36  | 1.92          | 39.3     | 0.00      | 0.29    | 16.5         | 0%         | 2     | 15       | ok     |
| turntable-charuco-book | object    | gt    | 36/36  | 0.24          | 3.9      | 0.99      | 0.99    | 1.4          | 0%         | 3     | 5        | ok     |
| turntable-charuco-book | object    | da2   | 36/36  | 0.41          | 27.0     | 0.61      | 0.79    | 6.2          | 11%        | 2     | 5        | ok     |
| turntable-charuco-book | object-bg | gt    | 36/36  | 0.11          | 2.0      | 1.00      | 1.00    | 1.1          | 0%         | 2     | 15       | ok     |
| turntable-charuco-book | object-bg | da2   | 36/36  | 0.33          | 14.9     | 0.57      | 0.99    | 5.0          | 4%         | 2     | 14       | ok     |

## Depth Anything V2 scale drift

Median relative depth error on object pixels. Frozen: one inverse-depth affine fit on the first frame and reused, as the live engine does. Refit: a fresh affine every frame (the best a per-frame scale could do).

| fixture                | frozen median | frozen worst | refit median | refit worst |
| ---------------------- | ------------- | ------------ | ------------ | ----------- |
| orbit-box              | 5%            | 9%           | 3%           | 4%          |
| orbit-box              | 5%            | 9%           | 3%           | 4%          |
| turntable-box          | 8%            | 10%          | 4%           | 6%          |
| turntable-box          | 8%            | 10%          | 4%           | 6%          |
| turntable-box          | 8%            | 10%          | 4%           | 6%          |
| turntable-masked-box   | 24%           | 27%          | 34%          | 37%         |
| turntable-masked-box   | 24%           | 27%          | 34%          | 37%         |
| turntable-masked-box   | 24%           | 27%          | 34%          | 37%         |
| turntable-charuco-box  | 10%           | 13%          | 5%           | 6%          |
| turntable-charuco-box  | 10%           | 13%          | 5%           | 6%          |
| turntable-charuco-box  | 10%           | 13%          | 5%           | 6%          |
| orbit-mug              | 3%            | 6%           | 5%           | 8%          |
| orbit-mug              | 3%            | 6%           | 5%           | 8%          |
| turntable-mug          | 4%            | 6%           | 5%           | 8%          |
| turntable-mug          | 4%            | 6%           | 5%           | 8%          |
| turntable-mug          | 4%            | 6%           | 5%           | 8%          |
| turntable-masked-mug   | 32%           | 43%          | 33%          | 43%         |
| turntable-masked-mug   | 32%           | 43%          | 33%          | 43%         |
| turntable-masked-mug   | 32%           | 43%          | 33%          | 43%         |
| turntable-charuco-mug  | 6%            | 12%          | 7%           | 11%         |
| turntable-charuco-mug  | 6%            | 12%          | 7%           | 11%         |
| turntable-charuco-mug  | 6%            | 12%          | 7%           | 11%         |
| orbit-blob             | 2%            | 8%           | 5%           | 12%         |
| orbit-blob             | 2%            | 8%           | 5%           | 12%         |
| turntable-blob         | 2%            | 7%           | 5%           | 10%         |
| turntable-blob         | 2%            | 7%           | 5%           | 10%         |
| turntable-blob         | 2%            | 7%           | 5%           | 10%         |
| turntable-masked-blob  | 32%           | 35%          | 34%          | 40%         |
| turntable-masked-blob  | 32%           | 35%          | 34%          | 40%         |
| turntable-masked-blob  | 32%           | 35%          | 34%          | 40%         |
| turntable-charuco-blob | 5%            | 8%           | 5%           | 8%          |
| turntable-charuco-blob | 5%            | 8%           | 5%           | 8%          |
| turntable-charuco-blob | 5%            | 8%           | 5%           | 8%          |
| orbit-book             | 2%            | 8%           | 5%           | 8%          |
| orbit-book             | 2%            | 8%           | 5%           | 8%          |
| turntable-book         | 3%            | 6%           | 7%           | 10%         |
| turntable-book         | 3%            | 6%           | 7%           | 10%         |
| turntable-book         | 3%            | 6%           | 7%           | 10%         |
| turntable-masked-book  | 23%           | 27%          | 31%          | 33%         |
| turntable-masked-book  | 23%           | 27%          | 31%          | 33%         |
| turntable-masked-book  | 23%           | 27%          | 31%          | 33%         |
| turntable-charuco-book | 4%            | 7%           | 6%           | 8%          |
| turntable-charuco-book | 4%            | 7%           | 6%           | 8%          |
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
