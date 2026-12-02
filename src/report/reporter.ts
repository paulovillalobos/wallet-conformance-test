import type { DatabaseSync } from "node:sqlite";
import type { TestSpecification, Vitest } from "vitest/node";
import type { Reporter } from "vitest/reporters";

import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { basename, resolve } from "node:path";

import type { ConformanceCheck, ConformanceSession } from "@/report/types";
import type { Logger } from "@/types";

import {
  createLogger,
  loadConfigWithHierarchy,
  readPackageVersion,
} from "@/logic";
import {
  getSkipWhenNote,
  isNotApplicableNote,
  isNotConfiguredNote,
  noteReason,
  observedFeatureNote,
  readObservationCondition,
  type RunObservation,
} from "@/report/check-notes";
import { openDb, resolveDbPath } from "@/report/db";
import {
  appendCheck,
  closeSession,
  createSession,
  getSession,
  getSessionObservations,
  updateCheckResult,
} from "@/report/session-store";
import {
  countResults,
  failedCount,
  resolveSessionStatus,
} from "@/report/verdict";

/**
 * Set by vitest.common.js: the packaged suite directory and, when
 * tests_dir or CONFIG_*_TESTS_DIR overrides it, the configured one.
 */
export interface ReporterSuiteSource {
  configuredTestsDir?: string;
  defaultTestsDir?: string;
}

type CheckResult = ConformanceCheck["result"];

type ReporterTestCase = Parameters<
  NonNullable<Reporter["onTestCaseResult"]>
>[0];

type ReporterTestEntity = ReporterTestCase["parent"];

type ReporterTestError = NonNullable<
  ReturnType<ReporterTestEntity["errors"]>[number]
>;

type ReporterTestModule = Parameters<
  NonNullable<Reporter["onTestModuleEnd"]>
>[0];

type ReporterTestRunEnd = Parameters<NonNullable<Reporter["onTestRunEnd"]>>;

interface SkipVerdict {
  reason: string;
  result: Exclude<CheckResult, "FAIL" | "PASS">;
  // NOT_APPLICABLE only if the run did not see the target use the feature
  unlessObserved?: RunObservation;
}

type TestType = "issuance" | "presentation";

// Example IT Wallet Test Matrix IDs -> CI_002 or RPR-001
const REQUIREMENT_ID_PATTERN = /^([A-Z]+[-_]\d+\w*)\s*:/;
const DEFAULT_ENTITY_NAME = "-";
const SPEC_FILE_EXTENSION = /\.(?:ts|js)$/;
const ERROR_REASON_PREFIX = "preparazione della suite non riuscita";
const RUN_PROBLEM_ID = "ESECUZIONE";
// Suite titles are declared as `[<suite name>] <human readable description>`
const SUITE_TAG_PATTERN = /^\[([^\]]+)\]/;
// Errors a suite setup throws because of this tool or of the run's
// configuration, not because of the target's answer (src/orchestrator/errors.ts,
// src/logic/credential-response-backup.ts): a missing or unreadable backup
// file, a missing configuration value, a credential type the configuration
// asks for and the target does not publish, a ToolError. A test that fails
// with one of them is NOT_REACHED too.
const TOOL_SETUP_ERROR_NAMES = new Set([
  "CredentialConfigurationError",
  "CredentialResponseBackupError",
  "CredentialResponseBackupPersistenceError",
  "DeferredIssuancePreconditionError",
  "ReissuanceCredentialConfigurationError",
  "ReissuancePreconditionError",
  "ToolError",
]);
const TOOL_LIMITATION_REASON =
  "limite dello strumento o della configurazione dell'esecuzione, non un errore della soluzione sotto verifica";

export class ConformanceReporter implements Reporter {
  private checkResults: CheckResult[] = [];
  private conditionalChecks: {
    id: string;
    index: number;
    observation: RunObservation;
  }[] = [];
  private db: DatabaseSync | undefined;
  private deselectedCount = 0;
  private log: Logger | undefined;
  private modulesNotRun: string[] = [];
  // Results wait here until their module ends: Vitest reports the first
  // test of a suite whose beforeAll failed before it attaches the error to
  // the suite, so classifying it at once would miss the setup failure.
  private pendingCases: { testCase: ReporterTestCase; timestamp: string }[] =
    [];
  private sessionId: string | undefined;
  private readonly suiteSource: ReporterSuiteSource;
  private readonly testType: TestType;
  private vitest: undefined | Vitest;

  constructor(testType: TestType, suiteSource: ReporterSuiteSource = {}) {
    this.testType = testType;
    this.suiteSource = suiteSource;
  }

  onInit(vitest: Vitest): void {
    this.vitest = vitest;
  }

  onTestCaseResult(testCase: ReporterTestCase): void {
    this.pendingCases.push({ testCase, timestamp: new Date().toISOString() });
  }

  onTestModuleEnd(): void {
    this.recordPendingCases();
  }

  onTestRunEnd(
    testModules: ReporterTestRunEnd[0] = [],
    unhandledErrors: ReporterTestRunEnd[1] = [],
    reason?: ReporterTestRunEnd[2],
  ): void {
    this.recordPendingCases();
    for (const testModule of testModules) {
      this.recordModuleErrors(testModule);
    }
    this.recordRunProblems(unhandledErrors, reason);
    if (!this.db || !this.sessionId) {
      return;
    }

    this.applyObservations(this.db, this.sessionId);
    const selection = this.describeSelection(reason);
    const status = resolveSessionStatus(
      countResults(this.checkResults),
      selection !== undefined,
      this.readWalletVersion(),
    );
    closeSession(
      this.db,
      this.sessionId,
      status,
      new Date().toISOString(),
      selection,
    );
    this.db.close();

    console.log(`Conformance session ID: ${this.sessionId}`);
  }

  async onTestRunStart(
    specifications: readonly TestSpecification[] = [],
  ): Promise<void> {
    this.log = this.createFileLogger();
    this.db = openDb(resolveDbPath());
    this.sessionId = randomUUID();
    this.checkResults = [];
    this.conditionalChecks = [];
    this.deselectedCount = 0;
    this.pendingCases = [];
    this.modulesNotRun = [];

    createSession(this.db, {
      credentialConfigurationIds: this.readCredentialConfigurationIds(),
      declarations: this.readDeclarations(),
      entityName: DEFAULT_ENTITY_NAME,
      flowType: this.readFlowType(),
      id: this.sessionId,
      organizationName: this.readOrganizationName(),
      phase: this.testType,
      startedAt: new Date().toISOString(),
      status: "OPEN",
      toolVersion: readPackageVersion(),
      trustAnchorVerify: this.readTrustAnchorVerify(),
      walletVersion: this.readWalletVersion(),
    });

    this.modulesNotRun = await this.findModulesNotRun(specifications);
  }

  /**
   * A suite that found an OPTIONAL feature unused (e.g. no refresh token in
   * its own issuance) is NOT_CONFIGURED after all when another suite of the
   * run saw the target use it.
   */
  private applyObservations(db: DatabaseSync, sessionId: string): void {
    if (this.conditionalChecks.length === 0) return;
    const observed = new Set(getSessionObservations(db, sessionId));
    for (const { id, index, observation } of this.conditionalChecks) {
      if (!observed.has(observation)) continue;
      updateCheckResult(
        db,
        id,
        "NOT_CONFIGURED",
        noteReason(observedFeatureNote(observation)),
      );
      this.checkResults[index] = "NOT_CONFIGURED";
    }
  }

  /**
   * Builds a logger that writes to the configured log file only, so the
   * reporter can append result lines without duplicating console output.
   *
   * @returns A file-only `Logger`, or `undefined` when logging is unavailable.
   */
  private createFileLogger(): Logger | undefined {
    try {
      const { logging } = loadConfigWithHierarchy();

      if (!logging.log_file) {
        return undefined;
      }

      const log = createLogger();
      log.setLogOptions({
        fileFormat: logging.log_file_format,
        level: logging.log_level,
        path: logging.log_file,
      });

      return log;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`Conformance reporter: file logging disabled (${message})`);
      return undefined;
    }
  }

  private describeConfigurationOverrides(): string[] {
    const { configuredTestsDir, defaultTestsDir } = this.suiteSource;
    const testsDirOverride =
      configuredTestsDir &&
      (!defaultTestsDir ||
        resolve(configuredTestsDir) !== resolve(defaultTestsDir))
        ? `directory dei test personalizzata (${this.testType}.tests_dir o CONFIG_${this.testType.toUpperCase()}_TESTS_DIR): ${configuredTestsDir}`
        : undefined;
    const steps = Object.entries(this.readStepsMapping()).map(
      ([flow, dir]) => `${flow} = ${dir}`,
    );
    const stepsOverride =
      steps.length > 0
        ? `passi personalizzati (steps_mapping o CONFIG_STEPS_MAPPING): ${steps.join(", ")}`
        : undefined;

    return [testsDirOverride, stepsOverride].filter(
      (part): part is string => part !== undefined,
    );
  }

  /**
   * Why the run is partial (shown in the report), or undefined when it ran
   * the packaged suites in full: `-t`, `.only` or a line filter, packaged
   * spec files left out, a tests_dir or steps_mapping override, or an
   * interrupted run.
   */
  private describeSelection(
    reason?: ReporterTestRunEnd[2],
  ): string | undefined {
    const namePattern = this.vitest?.config.testNamePattern;
    const parts = [
      namePattern ? `filtro sui nomi dei test (-t ${namePattern})` : undefined,
      this.deselectedCount > 0
        ? `${this.deselectedCount === 1 ? "1 test escluso" : `${this.deselectedCount} test esclusi`} dalla selezione (-t, .only o un filtro di riga)`
        : undefined,
      this.modulesNotRun.length > 0
        ? `file di test predefiniti non eseguiti (--tests, un filtro sui file o tests_dir): ${this.modulesNotRun.join(", ")}`
        : undefined,
      ...this.describeConfigurationOverrides(),
      this.describeUnverifiedConfigurations(),
      reason === "interrupted"
        ? "esecuzione interrotta prima della fine"
        : undefined,
    ].filter((part): part is string => part !== undefined);

    return parts.length > 0 ? parts.join("; ") : undefined;
  }

  /** Credential configurations the Issuer offers and the run did not test. */
  private describeUnverifiedConfigurations(): string | undefined {
    if (!this.db || !this.sessionId) return undefined;
    const session = getSession(this.db, this.sessionId);
    const tested = new Set(session?.credentialConfigurationIds ?? []);
    const unverified = (session?.offeredConfigurationIds ?? []).filter(
      (id) => !tested.has(id),
    );
    if (unverified.length === 0) return undefined;
    return unverified.length === 1
      ? `1 configurazione non verificata (offerta dal Credential Issuer e assente da issuance.credential_types): ${unverified.join(", ")}`
      : `${unverified.length} configurazioni non verificate (offerte dal Credential Issuer e assenti da issuance.credential_types): ${unverified.join(", ")}`;
  }

  private extractFailureMessage(testCase: ReporterTestCase): string {
    const firstError = testCase.result().errors?.[0];

    if (!firstError) {
      return "test fallito senza dettagli sull'errore";
    }

    if (typeof firstError === "string") {
      return firstError;
    }

    if (typeof firstError === "object" && "message" in firstError) {
      const message = (firstError as { message?: unknown }).message;
      if (typeof message === "string" && message.length > 0) {
        return message;
      }
    }

    return String(firstError);
  }

  /**
   * Packaged spec files the run did not include. Compared with the packaged
   * suite directory rather than the include pattern, so that a tests_dir
   * holding a subset of the suites counts as partial too.
   */
  private async findModulesNotRun(
    specifications: readonly TestSpecification[],
  ): Promise<string[]> {
    const { defaultTestsDir } = this.suiteSource;
    if (defaultTestsDir) {
      const run = new Set(
        specifications.map((spec) =>
          basename(spec.moduleId).replace(SPEC_FILE_EXTENSION, ""),
        ),
      );
      return this.listPackagedSpecFiles(defaultTestsDir)
        .filter((file) => !run.has(file.replace(SPEC_FILE_EXTENSION, "")))
        .sort();
    }

    if (!this.vitest || specifications.length === 0) {
      return [];
    }

    try {
      const run = new Set(specifications.map((spec) => spec.moduleId));
      const all = await this.vitest.globTestSpecifications();
      return [
        ...new Set(
          all
            .map((spec) => spec.moduleId)
            .filter((moduleId) => !run.has(moduleId))
            .map((moduleId) => basename(moduleId)),
        ),
      ].sort();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        `Conformance reporter: could not list the spec files (${message})`,
      );
      return [];
    }
  }

  /**
   * The note a `skipWhen` option gave the test or one of its suites, if it
   * skipped them.
   */
  private findSkipWhenNote(testCase: ReporterTestCase): string | undefined {
    const own = getSkipWhenNote(testCase.meta());
    if (own) return own;

    let entity: ReporterTestEntity = testCase.parent;
    while (entity.type === "suite") {
      const note = getSkipWhenNote(entity.meta());
      if (note) return note;
      entity = entity.parent;
    }

    return undefined;
  }

  /**
   * Walks the suite chain looking for the error that prevented the test from
   * running (typically a `beforeAll` failure).
   *
   * @param testCase The skipped test case reported by Vitest.
   * @returns The first suite error found, if any.
   */
  private findSuiteError(
    testCase: ReporterTestCase,
  ): ReporterTestError | undefined {
    let entity: ReporterTestEntity = testCase.parent;

    for (;;) {
      const error = entity.errors()[0];

      if (error?.message) {
        return error;
      }

      if (entity.type === "module") {
        return undefined;
      }

      entity = entity.parent;
    }
  }

  private listPackagedSpecFiles(dir: string): string[] {
    const pattern = new RegExp(`\\.${this.testType}\\.spec\\.(?:ts|js)$`);
    try {
      return readdirSync(dir, { recursive: true })
        .map(String)
        .filter((file) => pattern.test(file))
        .map((file) => basename(file));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        `Conformance reporter: could not list the packaged spec files (${message})`,
      );
      return [];
    }
  }

  /**
   * Appends a result line for a test that never executed, tagged exactly like
   * the line the test itself would have written (e.g. `[Suite - profile|CI_010]`).
   *
   * @param testCase The skipped test case reported by Vitest.
   * @param reason Why it did not run.
   */
  private logNotExecuted(testCase: ReporterTestCase, reason: string): void {
    if (!this.log) {
      return;
    }

    const title = testCase.name;
    const requirementId = REQUIREMENT_ID_PATTERN.exec(title)?.[1];
    const suiteTag = this.resolveSuiteTag(testCase);
    const tag = requirementId ? `${suiteTag}|${requirementId}` : suiteTag;

    this.log.withTag(tag).testSkipped(this.parseTestCaseName(title), reason);
  }

  private mapExecutedResult(
    testCase: ReporterTestCase,
  ): "FAIL" | "NOT_REACHED" | "PASS" {
    if (testCase.result().state === "passed") return "PASS";
    const name = testCase.result().errors?.[0]?.name;
    return name && TOOL_SETUP_ERROR_NAMES.has(name) ? "NOT_REACHED" : "FAIL";
  }

  private parseRequirementId(title: string): string {
    const requirement = REQUIREMENT_ID_PATTERN.exec(title)?.[1];
    return requirement ?? title;
  }

  private parseTestCaseName(name: string): string {
    return name.replace(REQUIREMENT_ID_PATTERN, "").trim();
  }

  private readCredentialConfigurationIds(): string[] | undefined {
    if (this.testType !== "issuance") return undefined;
    try {
      const ids = loadConfigWithHierarchy().issuance.credential_types;
      return ids.length > 0 ? ids : undefined;
    } catch {
      return undefined;
    }
  }

  /** Operator settings that change how the report judges the run. */
  private readDeclarations(): string[] | undefined {
    if (this.testType !== "issuance") return undefined;
    try {
      const offer = loadConfigWithHierarchy().issuance.credential_offer;
      return offer
        ? [
            `issuance.credential_offer = ${offer} (il Credential Issuer non emette Credential Offer)`,
          ]
        : undefined;
    } catch {
      return undefined;
    }
  }

  private readFlowType(): ConformanceSession["flowType"] {
    if (this.testType !== "presentation") return undefined;
    try {
      return loadConfigWithHierarchy().presentation.flow_type;
    } catch {
      return undefined;
    }
  }

  /**
   * The organization behind the solution under test, from report.entity_name,
   * recorded with the run so that its report shows the value the run used.
   */
  private readOrganizationName(): string | undefined {
    try {
      const name = loadConfigWithHierarchy().report?.entity_name.trim();
      return name ? name : undefined;
    } catch {
      return undefined;
    }
  }

  private readStepsMapping(): Record<string, string> {
    try {
      return loadConfigWithHierarchy().steps_mapping?.mapping ?? {};
    } catch {
      return {};
    }
  }

  private readTrustAnchorVerify(): boolean | undefined {
    try {
      return loadConfigWithHierarchy().trust_anchor.verify;
    } catch {
      return undefined;
    }
  }

  private readWalletVersion(): string | undefined {
    try {
      return loadConfigWithHierarchy().wallet.wallet_version;
    } catch {
      return undefined;
    }
  }

  private recordCase(testCase: ReporterTestCase, timestamp: string): void {
    const skipVerdict =
      testCase.result().state === "skipped"
        ? this.resolveSkipVerdict(testCase)
        : undefined;

    // Tests that never ran cannot log their own outcome, so the reporter
    // writes their result line to the log file on their behalf.
    if (testCase.result().state === "skipped") {
      this.logNotExecuted(
        testCase,
        skipVerdict?.reason ?? "escluso dalla selezione dei test",
      );
    }

    // A test left out by a test selection (-t, .only) is not a check of this
    // run: the session records the selection instead.
    if (testCase.result().state === "skipped" && !skipVerdict) {
      this.deselectedCount += 1;
      return;
    }

    if (!this.db || !this.sessionId) {
      return;
    }

    const title = testCase.name;
    const result = skipVerdict?.result ?? this.mapExecutedResult(testCase);
    const check: ConformanceCheck = {
      description: this.parseTestCaseName(title),
      phase: this.testType,
      requirementId: this.parseRequirementId(title),
      result,
      timestamp,
    };

    if (result === "FAIL") {
      check.errorMessage = this.extractFailureMessage(testCase);
    } else if (result === "NOT_REACHED" && !skipVerdict) {
      check.errorMessage = `${TOOL_LIMITATION_REASON}: ${this.extractFailureMessage(testCase)}`;
    } else if (skipVerdict) {
      check.errorMessage = skipVerdict.reason;
    }

    const id = appendCheck(this.db, this.sessionId, check);
    this.checkResults.push(result);
    if (skipVerdict?.unlessObserved) {
      this.conditionalChecks.push({
        id,
        index: this.checkResults.length - 1,
        observation: skipVerdict.unlessObserved,
      });
    }
  }

  private recordCheck(
    check: Omit<ConformanceCheck, "phase" | "timestamp">,
  ): void {
    if (!this.db || !this.sessionId) {
      return;
    }
    appendCheck(this.db, this.sessionId, {
      ...check,
      phase: this.testType,
      timestamp: new Date().toISOString(),
    });
    this.checkResults.push(check.result);
  }

  /**
   * Stores errors no test case carries: a spec file that threw while
   * loading, or a hook that threw after its tests ran. A setup error that
   * skipped the tests is already on each of them.
   */
  private recordModuleErrors(testModule: ReporterTestModule): void {
    const file = basename(testModule.moduleId);
    const tests = [...testModule.children.allTests()];
    if (tests.length === 0 || tests.some(hasRun)) {
      for (const error of testModule.errors()) {
        this.recordSyntheticCheck(
          file,
          `errore nel file di test ${file} fuori da un singolo test (caricamento del file o hook di primo livello)`,
          error,
        );
      }
    }

    for (const suite of testModule.children.allSuites()) {
      const error = suite.errors()[0];
      if (!error || ![...suite.children.allTests()].some(hasRun)) continue;
      this.recordSyntheticCheck(
        SUITE_TAG_PATTERN.exec(suite.name)?.[1] ?? file,
        `errore nella suite "${suite.name}" dopo l'esecuzione dei suoi test (hook afterAll o afterEach)`,
        error,
      );
    }
  }

  private recordPendingCases(): void {
    const cases = this.pendingCases;
    this.pendingCases = [];
    for (const { testCase, timestamp } of cases) {
      this.recordCase(testCase, timestamp);
    }
  }

  /**
   * Unhandled errors, and a run Vitest ended as failed with no failed
   * check, cannot be put on the target but keep the run from being
   * complete.
   */
  private recordRunProblems(
    unhandledErrors: ReporterTestRunEnd[1],
    reason?: ReporterTestRunEnd[2],
  ): void {
    for (const error of unhandledErrors) {
      this.recordCheck({
        description:
          "errore non gestito durante l'esecuzione, non attribuibile a un controllo",
        errorMessage: `errore non gestito: ${error.message}`,
        requirementId: RUN_PROBLEM_ID,
        result: "NOT_REACHED",
      });
    }

    if (
      reason === "failed" &&
      unhandledErrors.length === 0 &&
      failedCount(countResults(this.checkResults)) === 0
    ) {
      this.recordCheck({
        description: "esecuzione conclusa da Vitest come fallita",
        errorMessage:
          "Vitest ha concluso l'esecuzione come fallita senza un controllo fallito: verificare l'output della console",
        requirementId: RUN_PROBLEM_ID,
        result: "NOT_REACHED",
      });
    }
  }

  /** ERROR, or NOT_REACHED for a tool or configuration error. */
  private recordSyntheticCheck(
    requirementId: string,
    description: string,
    error: ReporterTestError,
  ): void {
    const toolError = Boolean(
      error.name && TOOL_SETUP_ERROR_NAMES.has(error.name),
    );
    this.recordCheck({
      description,
      errorMessage: toolError
        ? `${TOOL_LIMITATION_REASON}: ${error.message}`
        : `${description}: ${error.message}`,
      requirementId,
      result: toolError ? "NOT_REACHED" : "ERROR",
    });
  }

  /**
   * Maps a skipped test to the verdict model of src/report/verdict.ts, with
   * the reason the report shows:
   * - a notApplicable() / notConfigured() note, given by `skip(note)` or by
   *   a `skipWhen` option: NOT_APPLICABLE / NOT_CONFIGURED;
   * - any other note: NOT_REACHED;
   * - a `todo`: NOT_REACHED;
   * - its suite setup (beforeAll) failed: NOT_REACHED when the error is one
   *   this tool or the run's configuration causes (TOOL_SETUP_ERROR_NAMES),
   *   ERROR otherwise, since the target's answer broke the setup;
   * - skipped by its options with no note: undefined, a test a selection
   *   (`-t`, `.only`) left out;
   * - otherwise NOT_REACHED.
   */
  private resolveSkipVerdict(
    testCase: ReporterTestCase,
  ): SkipVerdict | undefined {
    const result = testCase.result();
    const { mode } = testCase.options;
    const note =
      (result.state === "skipped" ? result.note : undefined) ||
      (mode === "skip" ? this.findSkipWhenNote(testCase) : undefined);

    if (note) {
      const condition = readObservationCondition(note);
      if (condition) {
        return {
          reason: noteReason(condition.note),
          result: "NOT_APPLICABLE",
          unlessObserved: condition.observation,
        };
      }
      if (isNotApplicableNote(note)) {
        return { reason: noteReason(note), result: "NOT_APPLICABLE" };
      }
      if (isNotConfiguredNote(note)) {
        return { reason: noteReason(note), result: "NOT_CONFIGURED" };
      }
      return { reason: note, result: "NOT_REACHED" };
    }

    if (mode === "todo") {
      return { reason: "non implementato (todo)", result: "NOT_REACHED" };
    }

    if (mode === "skip") {
      return undefined;
    }

    const suiteError = this.findSuiteError(testCase);
    if (suiteError) {
      return suiteError.name && TOOL_SETUP_ERROR_NAMES.has(suiteError.name)
        ? {
            reason: `${TOOL_LIMITATION_REASON}: ${suiteError.message}`,
            result: "NOT_REACHED",
          }
        : {
            reason: `${ERROR_REASON_PREFIX}: ${suiteError.message}`,
            result: "ERROR",
          };
    }

    return {
      reason: "non raggiunto: una precondizione del test non è soddisfatta",
      result: "NOT_REACHED",
    };
  }

  /**
   * Resolves the log tag of the suite owning the test, so that reporter lines
   * are tagged like the ones written by the orchestrator logger.
   *
   * @param testCase The test case reported by Vitest.
   * @returns The suite tag, falling back to the spec file name.
   */
  private resolveSuiteTag(testCase: ReporterTestCase): string {
    let entity: ReporterTestEntity = testCase.parent;

    while (entity.type === "suite") {
      const suiteTag = SUITE_TAG_PATTERN.exec(entity.name)?.[1];

      if (suiteTag) {
        return suiteTag;
      }

      entity = entity.parent;
    }

    return basename(entity.moduleId);
  }
}

function hasRun(test: { result(): { state: string } }): boolean {
  const { state } = test.result();
  return state === "passed" || state === "failed";
}
