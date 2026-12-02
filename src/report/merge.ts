import type { ConformanceCheck, ConformanceSession } from "@/report/types";

import { countResults, resolveSessionStatus } from "@/report/verdict";

type CheckResult = ConformanceCheck["result"];
type FlowType = NonNullable<ConformanceSession["flowType"]>;

/**
 * Checks that only one flow runs; the run of the other flow leaves them
 * NOT_CONFIGURED. Same Device Flow: tests that need the redirect_uri, which
 * the Relying Party returns only in that flow (happy.presentation.spec.ts,
 * redirect-uri.presentation.spec.ts requireSameDeviceFlow). RPR-84 needs
 * both flows: RPR-84a is the Same Device leg, RPR-84b the Cross Device leg.
 */
export const singleFlowChecks: Record<FlowType, ReadonlySet<string>> = {
  "cross-device": new Set(["RPR-84b"]),
  "same-device": new Set([
    "RPR-01",
    "RPR-19",
    "RPR-28",
    "RPR-29",
    "RPR-30",
    "RPR-31",
    "RPR-32",
    "RPR-33",
    "RPR-34",
    "RPR-42",
    "RPR-43",
    "RPR-44",
    "RPR-45",
    "RPR-56",
    "RPR-57",
    "RPR-58",
    "RPR-59",
    "RPR-69",
    "RPR-70",
    "RPR-71",
    "RPR-72",
    "RPR-83",
    "RPR-84a",
    "RPR-112",
  ]),
};

// For a check both flows run, the combined result is the worst of the two:
// a failure in either flow fails it, and a check left out by either flow
// keeps the combined run from being complete.
const resultOrder: CheckResult[] = [
  "FAIL",
  "ERROR",
  "NOT_REACHED",
  "NOT_CONFIGURED",
  "PASS",
  "NOT_APPLICABLE",
];

export class ReportMergeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportMergeError";
  }
}

/**
 * Combines a Same Device Flow run and a Cross Device Flow run of the same
 * Relying Party into one presentation session, judged on the combined
 * checks: a check one flow only runs is taken from the run of that flow
 * (a FAIL or ERROR of the other run is kept too), any other check takes the
 * worst result of the two runs. Neither run has to be complete on its own.
 *
 * @throws ReportMergeError when the two runs cannot be combined
 */
export function mergePresentationSessions(
  first: ConformanceSession,
  second: ConformanceSession,
): ConformanceSession {
  const legs = assertMergeable(first, second);
  const byFlow = new Map<FlowType, ConformanceSession>(legs);

  const ids = [
    ...new Set([...first.checks, ...second.checks].map((c) => c.requirementId)),
  ];
  const checks = ids.flatMap((id) => {
    const flow = (Object.keys(singleFlowChecks) as FlowType[]).find((f) =>
      singleFlowChecks[f].has(id),
    );
    const candidates = [...first.checks, ...second.checks].filter(
      (c) =>
        c.requirementId === id &&
        (!flow ||
          byFlow.get(flow)?.checks.includes(c) ||
          c.result === "FAIL" ||
          c.result === "ERROR"),
    );
    const worst = [...candidates].sort(
      (a, b) => resultOrder.indexOf(a.result) - resultOrder.indexOf(b.result),
    )[0];
    return worst ? [worst] : [];
  });

  const selection = legs
    .filter(([, session]) => session.selection !== undefined)
    .map(([flow, session]) => `${flow}: ${session.selection}`)
    .join("; ");
  const counts = countResults(checks.map((c) => c.result));
  const [earlier] = [first, second].sort((a, b) =>
    a.startedAt.localeCompare(b.startedAt),
  );

  return {
    ...(earlier ?? first),
    checks,
    closedAt: undefined,
    flowType: undefined,
    id: `${first.id}+${second.id}`,
    mergedFrom: legs.map(([flow, session]) => `${session.id} (${flow})`),
    selection: selection || undefined,
    status: resolveSessionStatus(counts, selection !== "", first.walletVersion),
  };
}

function assertMergeable(
  first: ConformanceSession,
  second: ConformanceSession,
): [FlowType, ConformanceSession][] {
  for (const session of [first, second]) {
    if (session.phase !== "presentation") {
      throw new ReportMergeError(
        `Run ${session.id} is an ${session.phase} run: only presentation runs of the two flows can be combined.`,
      );
    }
    if (session.status === "OPEN") {
      throw new ReportMergeError(
        `Run ${session.id} did not finish: it cannot be combined.`,
      );
    }
    if (
      !session.flowType ||
      !session.target ||
      !session.walletVersion ||
      !session.toolVersion ||
      session.trustAnchorVerify === undefined
    ) {
      throw new ReportMergeError(
        `Run ${session.id} did not record its flow type, Relying Party, wallet version, tool version or trust_anchor.verify (run made with an older version of the tool?): it cannot be combined.`,
      );
    }
  }
  if (first.trustAnchorVerify !== second.trustAnchorVerify) {
    throw new ReportMergeError(
      `The runs used different trust_anchor.verify settings (${String(first.trustAnchorVerify)} and ${String(second.trustAnchorVerify)}): they cannot be combined.`,
    );
  }
  // "-": the run could not read the Relying Party's name.
  const names = [first.entityName, second.entityName].filter((n) => n !== "-");
  if (
    first.organizationName !== second.organizationName ||
    new Set(names).size > 1
  ) {
    throw new ReportMergeError(
      `The runs name different organizations or solutions (${first.organizationName ?? "-"} / ${first.entityName} and ${second.organizationName ?? "-"} / ${second.entityName}): they cannot be combined.`,
    );
  }
  if (first.walletVersion !== second.walletVersion) {
    throw new ReportMergeError(
      `The runs tested different IT-Wallet versions (${first.walletVersion} and ${second.walletVersion}): they cannot be combined.`,
    );
  }
  if (first.toolVersion !== second.toolVersion) {
    throw new ReportMergeError(
      `The runs were made with different versions of the tool (${first.toolVersion} and ${second.toolVersion}): they cannot be combined.`,
    );
  }
  if (first.flowType === second.flowType) {
    throw new ReportMergeError(
      `Both runs tested the ${first.flowType} flow: combine one same-device run with one cross-device run.`,
    );
  }
  if (first.target !== second.target) {
    throw new ReportMergeError(
      `The runs tested different Relying Parties (${first.target} and ${second.target}): they cannot be combined.`,
    );
  }
  const sameDevice = first.flowType === "same-device" ? first : second;
  const crossDevice = sameDevice === first ? second : first;
  return [
    ["same-device", sameDevice],
    ["cross-device", crossDevice],
  ];
}
