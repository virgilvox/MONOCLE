# Mask model timing

Measured on Darwin 12.7.4 arm64, onnxruntime 1.19.2.

| model         | provider         | Core ML nodes                                                                                                                                                           | first load (s) | median (ms) | p90 (ms) | vs CPU | corr   | worst diff |
| ------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----------- | -------- | ------ | ------ | ---------- |
| birefnet-lite | cpu              | n/a                                                                                                                                                                     | 1.4            | 12397       | 12660    | 1.0x   | n/a    | n/a        |
| birefnet-lite | coreml           | 1057/4115                                                                                                                                                               | 10.2           | 78742       | 82731    | 0.2x   | 0.2770 | 281.12%    |
| birefnet-lite | coreml-mlprogram | failed: [ONNXRuntimeError] : 1 : FAIL : Error compiling model: compiler error: Encountered an error while compiling a neural network model: in operation /squeeze_modul |                |             |          |        |        |            |
| birefnet-lite | coreml-gpu       | 1057/4115                                                                                                                                                               | 9.7            | 83746       | 88134    | 0.1x   | 0.2770 | 281.12%    |
| isnet         | cpu              | n/a                                                                                                                                                                     | 0.1            | 1811        | 1849     | 1.0x   | n/a    | n/a        |
| isnet         | coreml           | 321/355                                                                                                                                                                 | 35.2           | 300         | 335      | 6.0x   | 1.0000 | 0.52%      |
| isnet         | coreml-mlprogram | failed: [ONNXRuntimeError] : 1 : FAIL : Failed to create MLModel, error: Error in building plan.                                                                        |                |             |          |        |        |            |
| isnet         | coreml-gpu       | 321/355                                                                                                                                                                 | 32.0           | 318         | 372      | 5.7x   | 1.0000 | 0.52%      |

Models:

- da2-small: onnx-community/depth-anything-v2-small/onnx/model.onnx, Apache-2.0
- da2-small-fp16: onnx-community/depth-anything-v2-small/onnx/model_fp16.onnx, Apache-2.0
- birefnet-lite: onnx-community/BiRefNet_lite-ONNX/onnx/model.onnx, MIT
- isnet: onnx-community/ISNet-ONNX/onnx/model.onnx, upstream Apache-2.0; this conversion's card says AGPL-3.0
