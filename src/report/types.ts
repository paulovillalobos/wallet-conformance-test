export interface ConformanceCheck {
  description: string;
  errorMessage?: string;
  phase: Phase;
  requirementId: string;
  // See src/report/verdict.ts.
  result:
    | "ERROR"
    | "FAIL"
    | "NOT_APPLICABLE"
    | "NOT_CONFIGURED"
    | "NOT_REACHED"
    | "PASS";
  timestamp: string;
}

export interface ConformanceSession {
  checks: ConformanceCheck[];
  closedAt?: string;
  credentialConfigurationIds?: string[];
  // Operator settings the report states, e.g. issuance.credential_offer.
  declarations?: string[];
  entityName: string;
  flowType?: "cross-device" | "same-device";
  id: string;
  // A combined report: the runs it was made from (merge.ts).
  mergedFrom?: string[];
  // Issuance: the configurations the Issuer metadata offers.
  offeredConfigurationIds?: string[];
  // report.entity_name ("Ente" in the report).
  organizationName?: string;
  phase: Phase;
  // Why the run is partial (a test selection or an override).
  selection?: string;
  startedAt: string;
  status: "FAILED" | "INCOMPLETE" | "OPEN" | "PASSED";
  // Presentation: the Relying Party client_id.
  target?: string;
  toolVersion?: string;
  // trust_anchor.verify of the run.
  trustAnchorVerify?: boolean;
  walletVersion?: string;
}

export type Phase = "issuance" | "presentation";

export interface VitestAssertionResult {
  ancestorTitles: string[];
  duration: number;
  failureMessages: string[];
  fullName: string;
  location: {
    column: number;
    line: number;
  };
  meta: {
    requirementId: string;
  };
  status: "failed" | "passed" | "pending" | "todo";
  title: string;
}

export interface VitestJsonReport {
  numFailedTests: number;
  numFailedTestSuites: number;
  numPassedTests: number;
  numPassedTestSuites: number;
  numPendingTests: number;
  numPendingTestSuites: number;
  numTodoTests: number;
  numTotalTests: number;
  numTotalTestSuites: number;
  startTime: number;
  status: "FAILED" | "INCOMPLETE" | "OPEN" | "PASSED";
  success: boolean;
  testResults: VitestTestSuite[];
}

export interface VitestTestSuite {
  assertionResults: VitestAssertionResult[];
  endTime: number;
  message: string;
  name: string;
  startTime: number;
  status: string;
}
