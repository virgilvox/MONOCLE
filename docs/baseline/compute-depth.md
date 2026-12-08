# Depth model timing

Measured on Darwin 12.7.4 arm64, onnxruntime 1.19.2.

| model          | provider         | Core ML nodes | first load (s) | median (ms) | p90 (ms) | vs CPU | corr   | worst diff |
| -------------- | ---------------- | ------------- | -------------- | ----------- | -------- | ------ | ------ | ---------- |
| da2-small      | cpu              | n/a           | 0.1            | 901         | 928      | 1.0x   | n/a    | n/a        |
| da2-small      | coreml           | 534/662       | 4.2            | 1343        | 1354     | 0.7x   | 1.0000 | 0.35%      |
| da2-small      | coreml-mlprogram | 526/662       | 2.2            | 2641        | 2684     | 0.3x   | 1.0000 | 0.00%      |
| da2-small      | coreml-gpu       | 534/662       | 4.3            | 1354        | 1423     | 0.7x   | 1.0000 | 0.35%      |
| da2-small-fp16 | cpu              | n/a           | 0.1            | 1035        | 1060     | 1.0x   | n/a    | n/a        |
| da2-small-fp16 | coreml           | 0/722         | 0.1            | 1045        | 1053     | 1.0x   | 1.0000 | 0.00%      |
| da2-small-fp16 | coreml-mlprogram | 0/722         | 0.2            | 1069        | 1188     | 1.0x   | 1.0000 | 0.10%      |
| da2-small-fp16 | coreml-gpu       | 0/722         | 0.1            | 1047        | 1057     | 1.0x   | 1.0000 | 0.00%      |

Models:

- da2-small: onnx-community/depth-anything-v2-small/onnx/model.onnx, Apache-2.0
- da2-small-fp16: onnx-community/depth-anything-v2-small/onnx/model_fp16.onnx, Apache-2.0
- birefnet-lite: onnx-community/BiRefNet_lite-ONNX/onnx/model.onnx, MIT
- isnet: onnx-community/ISNet-ONNX/onnx/model.onnx, upstream Apache-2.0; this conversion's card says AGPL-3.0
