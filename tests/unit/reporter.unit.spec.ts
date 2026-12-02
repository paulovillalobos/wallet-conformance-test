import type { DatabaseSync } from "node:sqlite";

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  notApplicable,
  notApplicableUnlessObserved,
  notConfigured,
  skipWhen,
} from "@/report/check-notes";
import { ConformanceReporter } from "@/report/reporter";
import {
  addSessionObservation,
  getLatestOpenSessionId,
  getLatestSessionId,
  getSession,
  updateSessionOfferedConfigurations,
} from "@/report/session-store";

const state = vi.hoisted(() => ({
  credentialOffer: undefined as string | undefined,
  db: undefined as DatabaseSync | undefined,
  entityName: "",
  stepsMapping: {} as Record<string, string>,
  trustAnchorVerify: false,
  walletVersion: "V1_4",
}));

vi.mock("@/report/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/report/db")>();
  return {
    ...original,
    openDb: () => {
      state.db = original.openDb(":memory:");
      // keep the in-memory database readable after the reporter closes it
      state.db.close = () => undefined;
      return state.db;
    },
  };
});

vi.mock("@/logic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/logic")>()),
  loadConfigWithHierarchy: () => ({
    issuance: {
      credential_offer: state.credentialOffer,
      credential_types: ["dc_sd_jwt_mDL"],
    },
    logging: {},
    presentation: { flow_type: "same-device" },
    report: { entity_name: state.entityName },
    steps_mapping: { mapping: state.stepsMapping },
    trust_anchor: { verify: state.trustAnchorVerify },
    wallet: { wallet_version: state.walletVersion },
  }),
}));

interface FakeCase {
  meta?: object;
  name: string;
  options?: { mode?: string };
  result: {
    errors?: { message: string; name?: string }[];
    note?: string;
    state: string;
  };
  suiteError?: string | { message: string; name: string };
  suiteMeta?: object;
}

interface FakeVitest {
  allModules?: string[];
  testNamePattern?: RegExp;
}

async function run(
  cases: FakeCase[],
  { allModules, testNamePattern }: FakeVitest = {},
  runModules?: string[],
) {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  const reporter = new ConformanceReporter("issuance");
  reporter.onInit({
    config: { testNamePattern },
    globTestSpecifications: async () =>
      (allModules ?? []).map((moduleId) => ({ moduleId })),
  } as never);
  await reporter.onTestRunStart(
    (runModules ?? allModules ?? []).map((moduleId) => ({
      moduleId,
    })) as never,
  );
  for (const c of cases) reporter.onTestCaseResult(testCase(c));
  reporter.onTestRunEnd();
  const db = state.db as DatabaseSync;
  const id = getLatestSessionId(db) as string;
  return getSession(db, id);
}

function testCase({
  meta,
  name,
  options,
  result,
  suiteError,
  suiteMeta,
}: FakeCase) {
  const module = {
    errors: () => [],
    moduleId: "/x/suite.issuance.spec.ts",
    type: "module",
  };
  const suite = {
    errors: () =>
      suiteError === undefined
        ? []
        : [
            typeof suiteError === "string"
              ? { message: suiteError, name: "Error" }
              : suiteError,
          ],
    meta: () => suiteMeta ?? {},
    name: "[Suite] checks",
    parent: module,
    type: "suite",
  };
  return {
    meta: () => meta ?? {},
    name,
    options: { mode: "run", ...options },
    parent: suite,
    result: () => result,
  } as never;
}

describe("ConformanceReporter: verdict of each check", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("stores a check skipped with a notApplicable() note as NOT_APPLICABLE", async () => {
    const session = await run([
      {
        name: "CI_137: mdoc check",
        result: {
          note: notApplicable("credential format is dc+sd-jwt"),
          state: "skipped",
        },
      },
      { name: "CI_001: ok", result: { state: "passed" } },
    ]);

    expect(session?.checks.map((c) => c.result)).toEqual([
      "NOT_APPLICABLE",
      "PASS",
    ]);
    expect(session?.checks[0]?.errorMessage).toContain(
      "credential format is dc+sd-jwt",
    );
    expect(session?.status).toBe("PASSED");
  });

  it("stores a check whose suite setup failed as ERROR and fails the session", async () => {
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
      {
        name: "CI_120: never ran",
        result: { state: "skipped" },
        suiteError: "beforeAll: issuance failed",
      },
    ]);

    expect(session?.checks[1]?.result).toBe("ERROR");
    expect(session?.checks[1]?.errorMessage).toContain(
      "preparazione della suite non riuscita: beforeAll: issuance failed",
    );
    expect(session?.status).toBe("FAILED");
  });

  it("stores the first test of a failed suite as ERROR, though Vitest attached the setup error after reporting it", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const reporter = new ConformanceReporter("issuance");
    await reporter.onTestRunStart();
    let errors: { message: string; name: string }[] = [];
    const module = {
      errors: () => [],
      moduleId: "/x/a.spec.ts",
      type: "module",
    };
    const suite = {
      errors: () => errors,
      meta: () => ({}),
      name: "[Suite] checks",
      parent: module,
      type: "suite",
    };
    reporter.onTestCaseResult({
      meta: () => ({}),
      name: "CI_088: first test",
      options: { mode: "run" },
      parent: suite,
      result: () => ({ state: "skipped" }),
    } as never);
    errors = [{ message: "Re-issuance flow failed", name: "Error" }];
    reporter.onTestModuleEnd();
    reporter.onTestRunEnd();
    const db = state.db as DatabaseSync;
    const session = getSession(db, getLatestSessionId(db) as string);

    expect(session?.checks[0]?.result).toBe("ERROR");
    expect(session?.status).toBe("FAILED");
  });

  it("keeps an explicit skip as NOT_REACHED with its reason", async () => {
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
      {
        name: "CI_114: needs a second type",
        result: { note: "no alternate credential type", state: "skipped" },
      },
    ]);

    expect(session?.checks[1]?.result).toBe("NOT_REACHED");
    expect(session?.checks[1]?.errorMessage).toBe(
      "no alternate credential type",
    );
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("stores a check skipped with a notConfigured() note as NOT_CONFIGURED and keeps the session from passing", async () => {
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
      {
        name: "CI_088: refresh token",
        result: {
          note: notConfigured("notification_id_reissuance is not set"),
          state: "skipped",
        },
      },
    ]);

    expect(session?.checks[1]?.result).toBe("NOT_CONFIGURED");
    expect(session?.checks[1]?.errorMessage).toContain(
      "notification_id_reissuance is not set",
    );
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("takes the state and reason of a test its options skipped from skipWhen(), on the test or on its suite", async () => {
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
      {
        meta: skipWhen(true, notConfigured("set trust_anchor.verify = true"))
          .meta,
        name: "CI_003: needs trust_anchor.verify",
        options: { mode: "skip" },
        result: { state: "skipped" },
      },
      {
        name: "CI_088: V1_0 gate",
        options: { mode: "skip" },
        result: { state: "skipped" },
        suiteError: "beforeAll: issuance failed",
        suiteMeta: skipWhen(true, notApplicable("not in IT-Wallet 1.0")).meta,
      },
    ]);

    expect(session?.checks.map((c) => c.result)).toEqual([
      "PASS",
      "NOT_CONFIGURED",
      "NOT_APPLICABLE",
    ]);
    expect(session?.checks[1]?.errorMessage).toBe(
      "set trust_anchor.verify = true",
    );
    expect(session?.selection).toBeUndefined();
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("stores a check whose suite setup failed for a tool or configuration reason as NOT_REACHED, not ERROR", async () => {
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
      {
        name: "CI_088: refresh token",
        result: { state: "skipped" },
        suiteError: {
          message: "Credential Response backup failed during read_file",
          name: "CredentialResponseBackupError",
        },
      },
    ]);

    expect(session?.checks[1]?.result).toBe("NOT_REACHED");
    expect(session?.checks[1]?.errorMessage).toMatch(
      /^limite dello strumento o della configurazione.*: Credential Response backup failed/,
    );
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("keeps a skip without a note and a todo as NOT_REACHED", async () => {
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
      { name: "RPR-03: nothing compared", result: { state: "skipped" } },
      {
        name: "CI_999: planned",
        options: { mode: "todo" },
        result: { state: "skipped" },
        suiteError: "beforeAll: issuance failed",
      },
    ]);

    expect(session?.checks.map((c) => c.result)).toEqual([
      "PASS",
      "NOT_REACHED",
      "NOT_REACHED",
    ]);
    expect(session?.checks[1]?.errorMessage).toMatch(/^non raggiunto/);
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("does not call a session with only not applicable checks passed", async () => {
    const session = await run([
      {
        name: "CI_137: mdoc check",
        result: { note: notApplicable("SD-JWT only"), state: "skipped" },
      },
    ]);

    expect(session?.status).toBe("INCOMPLETE");
  });
});

describe("ConformanceReporter: tool errors", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("stores a test that failed with a ToolError as NOT_REACHED, not FAIL", async () => {
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
      {
        name: "CI_015: PAR",
        result: {
          errors: [
            {
              message: "Chromium did not start for the headless authorization",
              name: "ToolError",
            },
          ],
          state: "failed",
        },
      },
    ]);

    expect(session?.checks[1]?.result).toBe("NOT_REACHED");
    expect(session?.checks[1]?.errorMessage).toMatch(
      /^limite dello strumento o della configurazione.*: Chromium did not start/,
    );
    expect(session?.status).toBe("INCOMPLETE");
  });
});

describe("ConformanceReporter: partial selection of tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("does not record a test a selection left out (-t, .only), but marks the session as a partial selection", async () => {
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
      {
        meta: skipWhen(false, notConfigured("unused")).meta,
        name: "CI_002: not selected",
        options: { mode: "skip" },
        result: { state: "skipped" },
      },
    ]);

    expect(session?.checks.map((c) => c.requirementId)).toEqual(["CI_001"]);
    expect(session?.selection).toContain("1 test escluso dalla selezione");
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("marks a run with a test name filter as a partial selection", async () => {
    const session = await run(
      [{ name: "CI_001: ok", result: { state: "passed" } }],
      { testNamePattern: /CI_001/ },
    );

    expect(session?.selection).toContain("-t /CI_001/");
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("marks a run that left spec files out (--tests) as a partial selection", async () => {
    const session = await run(
      [{ name: "CI_001: ok", result: { state: "passed" } }],
      { allModules: ["/t/happy.issuance.spec.ts", "/t/par.issuance.spec.ts"] },
      ["/t/happy.issuance.spec.ts"],
    );

    expect(session?.selection).toContain("par.issuance.spec.ts");
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("does not mark a run of every spec file with no filter as a partial selection", async () => {
    const session = await run(
      [{ name: "CI_001: ok", result: { state: "passed" } }],
      { allModules: ["/t/happy.issuance.spec.ts", "/t/par.issuance.spec.ts"] },
    );

    expect(session?.selection).toBeUndefined();
    expect(session?.status).toBe("PASSED");
  });

  it("marks an issuance run that left offered credential configurations out as partial", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const reporter = new ConformanceReporter("issuance");
    await reporter.onTestRunStart();
    const db = state.db as DatabaseSync;
    const sessionId = getLatestOpenSessionId(db, "issuance") as string;
    updateSessionOfferedConfigurations(db, sessionId, [
      "dc_sd_jwt_mDL",
      "mso_mdoc_mDL",
      "dc_sd_jwt_EuropeanDisabilityCard",
    ]);
    reporter.onTestCaseResult(
      testCase({ name: "CI_001: ok", result: { state: "passed" } }),
    );
    reporter.onTestRunEnd([], [], "passed");
    const session = getSession(db, sessionId);

    expect(session?.selection).toBe(
      "2 configurazioni non verificate (offerte dal Credential Issuer e assenti da issuance.credential_types): mso_mdoc_mDL, dc_sd_jwt_EuropeanDisabilityCard",
    );
    expect(session?.status).toBe("INCOMPLETE");
  });
});

describe("ConformanceReporter: organization under test", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    state.entityName = "";
  });

  it("records report.entity_name with the run when it starts", async () => {
    state.entityName = " Example Organization ";
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
    ]);

    expect(session?.organizationName).toBe("Example Organization");
  });

  it("records the credential configurations an issuance run tests", async () => {
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
    ]);

    expect(session?.credentialConfigurationIds).toEqual(["dc_sd_jwt_mDL"]);
  });

  it("records the operator's declarations, such as issuance.credential_offer", async () => {
    state.credentialOffer = "unsupported";
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
    ]);
    state.credentialOffer = undefined;

    expect(session?.declarations).toEqual([
      "issuance.credential_offer = unsupported (il Credential Issuer non emette Credential Offer)",
    ]);
  });

  it("records trust_anchor.verify, which a combined report compares", async () => {
    state.trustAnchorVerify = true;
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
    ]);
    state.trustAnchorVerify = false;

    expect(session?.trustAnchorVerify).toBe(true);
  });

  it("stores a run of another version than the 1.4.7 test plan as incomplete, not passed", async () => {
    const passed = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
    ]);
    state.walletVersion = "V1_3";
    const v13 = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
    ]);
    state.walletVersion = "V1_4";

    expect(passed?.status).toBe("PASSED");
    expect(v13?.status).toBe("INCOMPLETE");
  });

  it("records the flow of a presentation run, which a combined report needs", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const reporter = new ConformanceReporter("presentation");
    await reporter.onTestRunStart();
    reporter.onTestRunEnd([], [], "passed");
    const db = state.db as DatabaseSync;
    const session = getSession(db, getLatestSessionId(db) as string);

    expect(session?.flowType).toBe("same-device");
    expect(session?.credentialConfigurationIds).toBeUndefined();
  });

  it("records no organization when report.entity_name is empty", async () => {
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
    ]);

    expect(session?.organizationName).toBeUndefined();
  });

  it("records the wallet version and the tool version, which a combined report compares", async () => {
    const session = await run([
      { name: "CI_001: ok", result: { state: "passed" } },
    ]);

    expect(session?.walletVersion).toBe("V1_4");
    expect(session?.toolVersion).toMatch(/^\d+\.\d+\.\d+/);
  });
});

interface FakeModule {
  errors?: { message: string; name: string }[];
  file: string;
  suiteErrors?: { message: string; name: string }[];
  tests?: FakeTest[];
}

interface FakeTest {
  name: string;
  state: "failed" | "passed" | "skipped";
}

// A Vitest TestModule with one suite: errors() on the module and on the
// suite, children.allTests() / allSuites() as the reporter walks them.
function fakeModule({
  errors = [],
  file,
  suiteErrors = [],
  tests = [],
}: FakeModule) {
  const module = {
    children: {} as object,
    errors: () => errors,
    moduleId: `/pkg/tests/conformance/issuance/${file}`,
    type: "module",
  };
  const suite = {
    children: {} as object,
    errors: () => suiteErrors,
    meta: () => ({}),
    name: "[Suite] checks",
    parent: module,
    type: "suite",
  };
  const cases = tests.map(({ name, state: testState }) => ({
    meta: () => ({}),
    name,
    options: { mode: "run" },
    parent: suite,
    result: () => ({ state: testState }),
  }));
  suite.children = { allTests: () => cases.values() };
  module.children = {
    allSuites: () => (tests.length > 0 ? [suite] : []).values(),
    allTests: () => cases.values(),
  };
  return { cases, module };
}

async function runModules(
  modules: FakeModule[],
  {
    reason = "passed",
    unhandledErrors = [],
  }: {
    reason?: "failed" | "interrupted" | "passed";
    unhandledErrors?: { message: string }[];
  } = {},
) {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  const reporter = new ConformanceReporter("issuance");
  await reporter.onTestRunStart();
  const built = modules.map(fakeModule);
  for (const { cases } of built) {
    for (const c of cases) reporter.onTestCaseResult(c as never);
    reporter.onTestModuleEnd();
  }
  reporter.onTestRunEnd(
    built.map(({ module }) => module) as never,
    unhandledErrors as never,
    reason,
  );
  const db = state.db as DatabaseSync;
  return getSession(db, getLatestSessionId(db) as string);
}

describe("ConformanceReporter: errors outside a single test", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("does not pass a run where one file passed, one threw while loading and one threw in afterAll", async () => {
    const session = await runModules(
      [
        {
          file: "happy.issuance.spec.ts",
          tests: [{ name: "CI_001: ok", state: "passed" }],
        },
        {
          errors: [{ message: "boom at import", name: "TypeError" }],
          file: "pid.issuance.spec.ts",
        },
        {
          file: "par-validation.issuance.spec.ts",
          suiteErrors: [{ message: "cleanup failed", name: "Error" }],
          tests: [{ name: "CI_015: ok", state: "passed" }],
        },
      ],
      { reason: "failed" },
    );

    const byId = Object.fromEntries(
      session?.checks.map((c) => [c.requirementId, c]) ?? [],
    );
    expect(byId["CI_001"]?.result).toBe("PASS");
    expect(byId["CI_015"]?.result).toBe("PASS");
    expect(byId["pid.issuance.spec.ts"]?.result).toBe("ERROR");
    expect(byId["pid.issuance.spec.ts"]?.errorMessage).toContain(
      "boom at import",
    );
    expect(byId["Suite"]?.result).toBe("ERROR");
    expect(byId["Suite"]?.errorMessage).toContain("cleanup failed");
    expect(session?.checks).toHaveLength(4);
    expect(session?.status).toBe("FAILED");
  });

  it("does not store a setup error twice when its tests already carry it", async () => {
    const session = await runModules([
      {
        errors: [{ message: "top-level beforeAll failed", name: "Error" }],
        file: "happy.issuance.spec.ts",
        tests: [{ name: "CI_001: never ran", state: "skipped" }],
      },
    ]);

    expect(session?.checks.map((c) => [c.requirementId, c.result])).toEqual([
      ["CI_001", "ERROR"],
    ]);
  });

  it("stores a file that failed to load on an invalid configuration as NOT_REACHED", async () => {
    const session = await runModules([
      {
        file: "happy.issuance.spec.ts",
        tests: [{ name: "CI_001: ok", state: "passed" }],
      },
      {
        errors: [
          {
            message: "Configuration validation failed: issuance.url",
            name: "ToolError",
          },
        ],
        file: "pid.issuance.spec.ts",
      },
    ]);

    expect(session?.checks[1]?.result).toBe("NOT_REACHED");
    expect(session?.checks[1]?.errorMessage).toContain(
      "Configuration validation failed",
    );
  });

  it("stores a file that failed to load on a tool or configuration error as NOT_REACHED", async () => {
    const session = await runModules([
      {
        file: "happy.issuance.spec.ts",
        tests: [{ name: "CI_001: ok", state: "passed" }],
      },
      {
        errors: [
          {
            message: "credential type not published",
            name: "CredentialConfigurationError",
          },
        ],
        file: "pid.issuance.spec.ts",
      },
    ]);

    expect(session?.checks[1]?.result).toBe("NOT_REACHED");
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("does not pass a run with an unhandled error", async () => {
    const session = await runModules(
      [
        {
          file: "happy.issuance.spec.ts",
          tests: [{ name: "CI_001: ok", state: "passed" }],
        },
      ],
      { reason: "failed", unhandledErrors: [{ message: "socket hang up" }] },
    );

    expect(session?.checks[1]?.result).toBe("NOT_REACHED");
    expect(session?.checks[1]?.errorMessage).toContain("socket hang up");
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("does not pass a run Vitest ended as failed with no failed check", async () => {
    const session = await runModules(
      [
        {
          file: "happy.issuance.spec.ts",
          tests: [{ name: "CI_001: ok", state: "passed" }],
        },
      ],
      { reason: "failed" },
    );

    expect(session?.checks.map((c) => c.result)).toEqual([
      "PASS",
      "NOT_REACHED",
    ]);
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("marks an interrupted run as partial", async () => {
    const session = await runModules(
      [
        {
          file: "happy.issuance.spec.ts",
          tests: [{ name: "CI_001: ok", state: "passed" }],
        },
      ],
      { reason: "interrupted" },
    );

    expect(session?.selection).toContain("esecuzione interrotta");
    expect(session?.status).toBe("INCOMPLETE");
  });
});

describe("ConformanceReporter: suites changed by the configuration", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    state.stepsMapping = {};
  });

  function packagedSuites(files: string[]) {
    const dir = mkdtempSync(path.join(tmpdir(), "wct-suites-"));
    mkdirSync(dir, { recursive: true });
    for (const file of files) writeFileSync(path.join(dir, file), "");
    return dir;
  }

  async function runFrom(
    suiteSource: { configuredTestsDir?: string; defaultTestsDir?: string },
    runFiles: string[],
  ) {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const reporter = new ConformanceReporter("issuance", suiteSource);
    await reporter.onTestRunStart(
      runFiles.map((file) => ({ moduleId: file })) as never,
    );
    reporter.onTestCaseResult(
      testCase({ name: "CI_001: ok", result: { state: "passed" } }),
    );
    reporter.onTestRunEnd([], [], "passed");
    const db = state.db as DatabaseSync;
    return getSession(db, getLatestSessionId(db) as string);
  }

  it("marks a run whose tests_dir holds only some of the packaged suites as partial", async () => {
    const defaultTestsDir = packagedSuites([
      "happy.issuance.spec.ts",
      "par-validation.issuance.spec.ts",
    ]);
    const session = await runFrom(
      { configuredTestsDir: "/custom/suites", defaultTestsDir },
      ["/custom/suites/happy.issuance.spec.ts"],
    );

    expect(session?.selection).toContain("par-validation.issuance.spec.ts");
    expect(session?.selection).toContain(
      "directory dei test personalizzata (issuance.tests_dir o CONFIG_ISSUANCE_TESTS_DIR): /custom/suites",
    );
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("marks a run with a steps_mapping override as partial", async () => {
    state.stepsMapping = { HappyFlowIssuance: "/custom/steps" };
    const defaultTestsDir = packagedSuites(["happy.issuance.spec.ts"]);
    const session = await runFrom({ defaultTestsDir }, [
      path.join(defaultTestsDir, "happy.issuance.spec.ts"),
    ]);

    expect(session?.selection).toContain(
      "passi personalizzati (steps_mapping o CONFIG_STEPS_MAPPING): HappyFlowIssuance = /custom/steps",
    );
    expect(session?.status).toBe("INCOMPLETE");
  });

  it("does not mark a run of every packaged suite, built or not, as partial", async () => {
    const defaultTestsDir = packagedSuites([
      "happy.issuance.spec.ts",
      "par-validation.issuance.spec.ts",
    ]);
    const session = await runFrom({ defaultTestsDir }, [
      "/pkg/dist/tests/conformance/issuance/happy.issuance.spec.js",
      "/pkg/dist/tests/conformance/issuance/par-validation.issuance.spec.js",
    ]);

    expect(session?.selection).toBeUndefined();
    expect(session?.status).toBe("PASSED");
  });
});

describe("ConformanceReporter: optional features seen elsewhere in the run", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  async function runWithObservations(observations: string[]) {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const reporter = new ConformanceReporter("issuance");
    await reporter.onTestRunStart();
    const db = state.db as DatabaseSync;
    const sessionId = getLatestOpenSessionId(db, "issuance") as string;
    for (const name of observations) {
      addSessionObservation(db, sessionId, name);
    }
    reporter.onTestCaseResult(
      testCase({ name: "CI_001: ok", result: { state: "passed" } }),
    );
    reporter.onTestCaseResult(
      testCase({
        name: "CI_088: refresh token",
        result: {
          note: notApplicableUnlessObserved(
            "refresh_token",
            "no refresh token in the probe issuance",
          ),
          state: "skipped",
        },
      }),
    );
    reporter.onTestRunEnd([], [], "passed");
    return getSession(db, sessionId);
  }

  it("keeps a suite's not applicable checks when no suite saw the feature", async () => {
    const session = await runWithObservations([]);

    expect(session?.checks[1]?.result).toBe("NOT_APPLICABLE");
    expect(session?.checks[1]?.errorMessage).toBe(
      "no refresh token in the probe issuance",
    );
    expect(session?.status).toBe("PASSED");
  });

  it("makes them NOT_CONFIGURED when another suite saw the Issuer issue a refresh token", async () => {
    const session = await runWithObservations(["refresh_token"]);

    expect(session?.checks[1]?.result).toBe("NOT_CONFIGURED");
    expect(session?.checks[1]?.errorMessage).toContain(
      "issuance.notification_id_reissuance",
    );
    expect(session?.status).toBe("INCOMPLETE");
  });
});
