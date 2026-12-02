import type {
  DeferredIssuanceFlowResponse,
  IssuanceFlowResponse,
  ReissuanceFlowResponse,
} from "@/types";
import type { PresentationFlowResponse } from "@/types";

/**
 * Asserts that a deferred issuance flow completed successfully.
 * Narrows the type so all step responses are non-optional.
 */
export function assertDeferredIssuanceFlowSuccess(
  result: DeferredIssuanceFlowResponse,
): asserts result is Required<Omit<DeferredIssuanceFlowResponse, "error">> & {
  success: true;
} {
  if (!result.success) {
    throw flowFailure("Deferred issuance flow", result.error);
  }
}

/**
 * Asserts that an issuance flow completed successfully.
 * Narrows the type so all step responses are non-optional.
 */
export function assertIssuanceFlowSuccess(
  result: IssuanceFlowResponse,
): asserts result is Required<Omit<IssuanceFlowResponse, "error">> & {
  success: true;
} {
  if (!result.success) {
    throw flowFailure("Issuance flow", result.error);
  }
}

/**
 * Asserts that a presentation flow completed successfully.
 * Narrows the type so all step responses are non-optional.
 */
export function assertPresentationFlowSuccess(
  result: PresentationFlowResponse,
): asserts result is Required<Omit<PresentationFlowResponse, "error">> & {
  success: true;
} {
  if (!result.success) {
    throw flowFailure("Presentation flow", result.error);
  }
}

/**
 * Asserts that a re-issuance flow completed successfully.
 * Narrows the type so all step responses are non-optional.
 */
export function assertReissuanceFlowSuccess(
  result: ReissuanceFlowResponse,
): asserts result is Required<Omit<ReissuanceFlowResponse, "error">> & {
  success: true;
} {
  if (!result.success) {
    throw flowFailure("Re-issuance flow", result.error);
  }
}

/**
 * The error of a failed flow, with the original error's name and the
 * original as cause: the report tells a tool or configuration error
 * (ToolError, CredentialResponseBackupError, ...) from the target's by name.
 */
function flowFailure(flow: string, error: Error | undefined): Error {
  const failure = new Error(
    `${flow} failed: ${error?.message ?? "unknown error"}`,
    { cause: error },
  );
  if (error) failure.name = error.name;
  return failure;
}
