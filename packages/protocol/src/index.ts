export type {
  JsonRpcId,
  JsonRpcRequest,
  JsonRpcNotification,
  JsonRpcSuccess,
  JsonRpcFailure,
  JsonRpcErrorObject,
  JsonRpcMessage,
} from './jsonrpc'
export { isSuccess, isFailure, isRequest, isNotification } from './jsonrpc'

export { encodeMessage, MessageDecoder } from './framing'
export { RpcClient, RpcError, errorKindOf } from './client'
export type { Transport } from './client'

export { PROTOCOL_VERSION, SidecarMethod, SidecarNotification } from './sidecar-contract'
export type {
  BackendCapabilities,
  BackendInfo,
  CaptureMotion,
  CiclopCalibrateParams,
  CiclopCalibration,
  CiclopCalibrationReport,
  CiclopPattern,
  CiclopScanOptions,
  DepthModel,
  DepthPreviewFrame,
  DepthPreviewNote,
  DepthSensorInfo,
  DepthSensorMeta,
  DepthSensorSource,
  DepthSensorsResult,
  DepthStageParams,
  DepthStageResult,
  DepthStreamParams,
  HealthResult,
  Intrinsics,
  ReconstructParams,
  ReconstructQuality,
  ReconstructResult,
  ScanWarning,
  ReconstructDevice,
  ReconstructOutput,
  PrepareMediaParams,
  PrepareMediaResult,
  LiveReconstructParams,
  JobParams,
  CancelParams,
  ErrorKind,
  SidecarErrorData,
  MeshUpdateNote,
  ProgressNote,
  LogNote,
} from './sidecar-contract'
