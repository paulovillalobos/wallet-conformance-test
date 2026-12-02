import { createHash } from "node:crypto";

import { notApplicable } from "@/report/check-notes";

// IT-Wallet 1.4.7 credential-issuer-metadata.rst, format: "The Digital
// Credential MUST support the value string "dc+sd-jwt" in case of SD-JWT VC
// ... and "mso_mdoc" in case of mdoc". IT-Wallet 1.0 used "vc+sd-jwt".
export const mdocFormats = ["mso_mdoc"];

export type DataModelApplicability =
  | { applies: false; failure: string }
  | { applies: false; skipNote: string }
  | { applies: true };

/** The Type Metadata endpoint's answer for one issued credential. */
export interface TypeMetadataAnswer {
  /** The response body, as received. */
  body: Uint8Array;
  /** The payload of the SD-JWT VC. */
  payload: Record<string, unknown>;
  status: number;
  vct: string;
}

/**
 * What is wrong with the `format` a credential configuration declares in
 * the issuer metadata, or undefined when it is one IT-Wallet allows. CI_008
 * fails on it; the data-model suites then cannot choose their checks.
 *
 * @param options.configurationId - The credential configuration under test
 * @param options.format - Its `format` in credential_configurations_supported
 * @param options.walletVersion - The configured wallet_version
 */
export function credentialFormatProblem(options: {
  configurationId: string;
  format: unknown;
  walletVersion: string;
}): string | undefined {
  const { configurationId, format, walletVersion } = options;
  if (format === undefined) {
    return `The issuer metadata declares no format for credential configuration ${configurationId}: format is REQUIRED in credential_configurations_supported (OpenID4VCI 1.0 §12.2.4)`;
  }
  const allowed = [...sdJwtFormatsFor(walletVersion), ...mdocFormats];
  if (typeof format !== "string" || !allowed.includes(format)) {
    return `Credential configuration ${configurationId} declares format ${JSON.stringify(format)}; IT-Wallet ${walletVersion} allows ${allowed.join(", ")} (credential-issuer-metadata.rst, format)`;
  }
  return undefined;
}

/**
 * Fetches the Type Metadata Document of `vct` from the Credential Issuer's
 * .well-known/type-metadata endpoint (typeMetadataUrl). The same Issuer has
 * just answered the Credential Request, so a connection error here is its
 * endpoint's, and the check fails.
 */
export async function fetchTypeMetadata(
  fetcher: (url: string) => Promise<Response>,
  credentialIssuer: string,
  vct: string,
): Promise<Response> {
  const url = typeMetadataUrl(credentialIssuer, vct);
  try {
    return await fetcher(url);
  } catch (error) {
    throw new Error(
      `The Credential Issuer's Type Metadata endpoint ${url} did not answer: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// Statuses by which the Type Metadata endpoint refuses to serve a document.
// credential-data-model.rst: SD-JWT VC Digital Credentials "MAY be provided
// along with a Type Metadata Document", which "MAY be retrieved through a
// well-known endpoint"; 1.4.7 sets no status for an Issuer that provides
// none, so any of these means not provided, not only 404.
export const TYPE_METADATA_NOT_PROVIDED_STATUSES = [401, 403, 404, 405, 410];

/**
 * Fetches the Type Metadata Document of every issued SD-JWT VC, not only
 * the first. A refusal (TYPE_METADATA_NOT_PROVIDED_STATUSES) means the
 * Issuer does not provide that document (MAY) and leaves the credential
 * out, unless it carries vct#integrity (typeMetadataNotFoundProblem), which
 * fails. An empty result means no credential has a document.
 *
 * @param payloads - The payloads of the issued SD-JWT VCs
 */
export async function fetchTypeMetadataOfEach(
  fetcher: (url: string) => Promise<Response>,
  credentialIssuer: string,
  payloads: readonly Record<string, unknown>[],
): Promise<TypeMetadataAnswer[]> {
  const answers: TypeMetadataAnswer[] = [];
  for (const payload of payloads) {
    const vct = payload["vct"];
    if (typeof vct !== "string") {
      throw new Error("The SD-JWT VC payload has no vct string");
    }
    const response = await fetchTypeMetadata(fetcher, credentialIssuer, vct);
    if (TYPE_METADATA_NOT_PROVIDED_STATUSES.includes(response.status)) {
      const problem = typeMetadataNotFoundProblem(payload, response.status);
      if (problem) throw new Error(problem);
      continue;
    }
    answers.push({
      body: new Uint8Array(await response.arrayBuffer()),
      payload,
      status: response.status,
      vct,
    });
  }
  return answers;
}

/**
 * What is wrong with the notification_endpoint of the issuer metadata, or
 * undefined. IT-Wallet 1.4.7 credential-issuer-metadata.rst:
 * "notification_endpoint REQUIRED. It MUST be an HTTPs URL indicating the
 * notification endpoint". 1.3 and 1.0 list it without REQUIRED (OpenID4VCI
 * makes it OPTIONAL), so only an endpoint that is there is checked.
 *
 * @param notificationEndpoint - openid_credential_issuer.notification_endpoint
 * @param walletVersion - The configured wallet_version
 */
export function notificationEndpointProblem(
  notificationEndpoint: unknown,
  walletVersion: string,
): string | undefined {
  if (notificationEndpoint === undefined) {
    return walletVersion === "V1_4"
      ? "The issuer metadata has no notification_endpoint: it is REQUIRED in IT-Wallet 1.4.7 (credential-issuer-metadata.rst)"
      : undefined;
  }
  return typeof notificationEndpoint === "string" &&
    notificationEndpoint.startsWith("https://")
    ? undefined
    : `The issuer metadata notification_endpoint ${JSON.stringify(notificationEndpoint)} is not an HTTPS URL (credential-issuer-metadata.rst)`;
}

/**
 * Parses every credential issued for a configuration whose format the
 * data-model suite covers. The issuer declared that format, so a credential
 * that does not parse, or no credential at all, is a failure of the check,
 * not a reason to skip it.
 *
 * @param credentials - The credentials of the Credential Response
 * @param parse - The suite's parser; it throws for a credential of another format
 * @param format - The declared format, for the error message
 * @returns The parsed credentials, one per issued credential
 */
export async function parseIssuedCredentials<T>(
  credentials: string[],
  parse: (credential: string) => Promise<T> | T,
  format: string,
): Promise<T[]> {
  if (credentials.length === 0) {
    throw new Error(
      `The credential configuration declares format ${format}, but the Credential Response carries no credential`,
    );
  }
  const parsed: T[] = [];
  const problems: string[] = [];
  for (const [index, credential] of credentials.entries()) {
    try {
      parsed.push(await parse(credential));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      problems.push(`credential ${index}: ${reason}`);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `The credential configuration declares format ${format}, but not every issued credential parses as ${format}: ${problems.join("; ")}`,
    );
  }
  return parsed;
}

/**
 * Applies a data-model suite's decision inside one of its tests: it skips
 * the test unless the suite applies to the configuration under test, and
 * fails it when the declared format changed during the run.
 *
 * @param applicability - The suite's decision (resolveDataModelApplicability)
 * @param skip - The test context's skip
 */
export function requireDataModelApplicability(
  applicability: DataModelApplicability,
  skip: (note?: string) => never,
): void {
  if (applicability.applies) return;
  if ("failure" in applicability) throw new Error(applicability.failure);
  skip(applicability.skipNote);
}

/**
 * Decides whether a data-model suite applies to the credential configuration
 * under test from its `format` in the issuer metadata, not from what the
 * issuer happened to return:
 * - a format the suite checks: it applies;
 * - another allowed format: its checks are NOT_APPLICABLE;
 * - no format, or one IT-Wallet does not allow: CI_008 fails on it once, and
 *   the suite's checks are NOT_REACHED (their precondition, a valid format,
 *   does not hold) instead of failing one by one;
 * - a format other than the one the configuration declared earlier in the
 *   same run (recordedFormat): the suite's checks fail, so that an Issuer
 *   whose metadata alternates between formats cannot make both data-model
 *   suites not applicable.
 *
 * @param options.configurationId - The credential configuration under test
 * @param options.format - Its `format` in credential_configurations_supported
 * @param options.recordedFormat - The format the run recorded for it first
 *   (recordSessionDeclaredFormat), if any
 * @param options.suite - Suite name for the reason ("mdoc", "SD-JWT VC")
 * @param options.suiteFormats - The formats the suite checks
 * @param options.walletVersion - The configured wallet_version
 */
export function resolveDataModelApplicability(options: {
  configurationId: string;
  format: string | undefined;
  recordedFormat?: string;
  suite: string;
  suiteFormats: string[];
  walletVersion: string;
}): DataModelApplicability {
  const { configurationId, format, recordedFormat, suite, suiteFormats } =
    options;
  if (
    recordedFormat !== undefined &&
    format !== undefined &&
    format !== recordedFormat
  ) {
    return {
      applies: false,
      failure: `The issuer metadata declared format ${recordedFormat} for credential configuration ${configurationId} earlier in this run and ${format} now: format is one JSON string per credential configuration (OpenID4VCI 1.0 §12.2.4) and cannot change within a run`,
    };
  }
  const problem = credentialFormatProblem(options);
  if (problem !== undefined || format === undefined) {
    return {
      applies: false,
      skipNote: `non raggiunto: senza un formato valido i controlli del modello dati ${suite} non possono essere scelti (CI_008 fallisce per questo): ${problem ?? "nessun formato"}`,
    };
  }
  if (suiteFormats.includes(format)) {
    return { applies: true };
  }
  return {
    applies: false,
    skipNote: notApplicable(
      `la configurazione di credenziale ${configurationId} ha formato ${format}: i controlli del modello dati ${suite} si applicano solo a ${suiteFormats.join(", ")}`,
    ),
  };
}

/**
 * The SD-JWT VC formats a wallet version allows: "dc+sd-jwt", and
 * "vc+sd-jwt" in IT-Wallet 1.0 only.
 *
 * @param walletVersion - The configured wallet_version
 */
export function sdJwtFormatsFor(walletVersion: string): string[] {
  return walletVersion === "V1_0" ? ["dc+sd-jwt", "vc+sd-jwt"] : ["dc+sd-jwt"];
}

/**
 * Why a refusal of the Type Metadata endpoint (404, or another status of
 * TYPE_METADATA_NOT_PROVIDED_STATUSES) fails the check, or undefined when
 * it only means the document is not provided (MAY). A credential with
 * vct#integrity binds a Type Metadata Document, and the claim "MUST be
 * verified" (credential-data-model.rst), which a Wallet cannot do when the
 * Issuer does not serve the document.
 *
 * @param payload - The SD-JWT VC payload
 * @param status - The endpoint's HTTP status
 */
export function typeMetadataNotFoundProblem(
  payload: Record<string, unknown>,
  status = 404,
): string | undefined {
  return payload["vct#integrity"] === undefined
    ? undefined
    : `The Type Metadata endpoint answered ${status} for vct ${String(payload["vct"])}, but the credential carries vct#integrity, which binds a Type Metadata Document the Wallet MUST verify (credential-data-model.rst)`;
}

/**
 * The Type Metadata endpoint of `vct`. credential-data-model.rst: it "MUST
 * have the following format:
 * https://{Credential Issuer Domain}/.well-known/type-metadata", so it sits
 * at the origin of the Credential Issuer Identifier, whatever its path.
 *
 * @param credentialIssuer - The Credential Issuer Identifier
 * @param vct - The vct of the credential
 */
export function typeMetadataUrl(credentialIssuer: string, vct: string): string {
  const url = new URL("/.well-known/type-metadata", credentialIssuer);
  url.search = `?vct=${encodeURIComponent(vct)}`;
  return url.href;
}

/**
 * What CI_134a finds wrong with the Type Metadata endpoint's answers for a
 * vct and for the same vct uppercased, or undefined. Refusing the
 * uppercased vct shows case-sensitive matching only when the endpoint
 * serves the document of the original vct (200): an endpoint that answers
 * 500 to both shows nothing. 1.4.7 test plan, CI_134a: "URN string
 * literal matching is performed in a case-sensitive manner".
 *
 * @param options.original - The answer for the vct of the credential
 * @param options.uppercased - The answer for the uppercased vct
 * @param options.vct - The vct of the credential
 */
export function vctCaseMatchingProblem(options: {
  original: { status: number };
  uppercased: { body?: unknown; status: number };
  vct: string;
}): string | undefined {
  const { original, uppercased, vct } = options;
  if (original.status !== 200) {
    return `The Type Metadata endpoint answered ${original.status} for vct ${vct}: without the document of the original vct, its answer for the uppercased vct says nothing about case-sensitive matching`;
  }
  const returnedVct = (uppercased.body as undefined | { vct?: unknown })?.vct;
  return uppercased.status === 200 && returnedVct === vct
    ? `The Type Metadata endpoint returned the document of ${vct} for the uppercased vct ${vct.toUpperCase()}: vct values MUST be matched case-sensitively`
    : undefined;
}

const SRI_STRENGTH = ["sha256", "sha384", "sha512"];

/**
 * What is wrong with a Type Metadata Document against the vct#integrity of
 * its credential, or undefined. credential-data-model.rst: "an "integrity
 * metadata" string as defined in Section 3 of [W3C-SRI]. SHA-256, SHA-384
 * and SHA-512 MUST be supported ... MD5 and SHA-1 MUST NOT be used. This
 * claim MUST be verified according to Section 3.3.5 of [W3C-SRI]": the
 * strongest algorithm listed decides, and one of its values must match the
 * digest of the document as received.
 *
 * @param integrity - The vct#integrity claim, if any
 * @param body - The Type Metadata Document as received
 */
export function vctIntegrityProblem(
  integrity: unknown,
  body: Uint8Array,
): string | undefined {
  if (integrity === undefined) return undefined;
  if (typeof integrity !== "string") {
    return `vct#integrity ${JSON.stringify(integrity)} is not an integrity metadata string (W3C SRI §3)`;
  }
  const hashes = integrity
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      const [algorithm = "", value = ""] =
        token.split("?")[0]?.split(/-(.*)/s) ?? [];
      return { algorithm: algorithm.toLowerCase(), value };
    });
  const weak = hashes.filter(({ algorithm }) =>
    ["md5", "sha1"].includes(algorithm),
  );
  if (weak.length > 0) {
    return `vct#integrity uses ${weak.map((h) => h.algorithm).join(", ")}: MD5 and SHA-1 MUST NOT be used (credential-data-model.rst)`;
  }
  const strongest = SRI_STRENGTH.filter((algorithm) =>
    hashes.some((h) => h.algorithm === algorithm),
  ).at(-1);
  if (!strongest) {
    return `vct#integrity ${JSON.stringify(integrity)} lists no sha256, sha384 or sha512 value (credential-data-model.rst, W3C SRI §3)`;
  }
  const actual = createHash(strongest).update(body).digest("base64");
  return hashes.some(
    ({ algorithm, value }) => algorithm === strongest && value === actual,
  )
    ? undefined
    : `The Type Metadata Document does not match vct#integrity: its ${strongest} is ${actual} (W3C SRI §3.3.5)`;
}
