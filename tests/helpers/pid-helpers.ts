import { decodeJwt } from "jose";
import { expect } from "vitest";

import { parseMdoc } from "@/logic/mdoc";

export const assertPidJwtPayloadClaims = (
  payload: Record<string, unknown>,
  isV1_0: boolean,
): void => {
  expect(
    typeof payload["sub"] === "string" && (payload["sub"] as string).length > 0,
    "sub must be a non-empty string in the JWT payload",
  ).toBe(true);

  expect(
    typeof payload["cnf"] === "object" && payload["cnf"] !== null,
    "cnf must be a non-null object in the JWT payload",
  ).toBe(true);

  expect(
    typeof payload["status"] === "object" && payload["status"] !== null,
    "status must be a non-null object in the JWT payload",
  ).toBe(true);

  expect(
    typeof payload["issuing_authority"] === "string" &&
      (payload["issuing_authority"] as string).length > 0,
    "issuing_authority must be a non-empty string in the JWT payload",
  ).toBe(true);

  expect(
    typeof payload["issuing_country"] === "string" &&
      (payload["issuing_country"] as string).length === 2,
    "issuing_country must be a 2-character ISO 3166-1 Alpha-2 code in the JWT payload",
  ).toBe(true);

  const expiryKey = isV1_0 ? "expiry_date" : "date_of_expiry";
  expect(
    payload[expiryKey],
    `${expiryKey} must be present as a disclosure`,
  ).toBeDefined();
};

export const assertPidSdDisclosures = (
  disclosureMap: Map<string, unknown>,
  isV1_0: boolean,
): void => {
  expect(
    typeof disclosureMap.get("given_name"),
    "given_name must be a selectively disclosable string",
  ).toBe("string");

  expect(
    typeof disclosureMap.get("family_name"),
    "family_name must be a selectively disclosable string",
  ).toBe("string");

  const birthdateKey = isV1_0 ? "birth_date" : "birthdate";
  const birthdateValue = disclosureMap.get(birthdateKey);
  expect(
    birthdateValue,
    `${birthdateKey} must be present as a disclosure`,
  ).toBeDefined();
  expect(
    typeof birthdateValue === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(birthdateValue),
    `${birthdateKey} must be a string in YYYY-MM-DD format`,
  ).toBe(true);

  if (isV1_0) {
    expect(
      typeof disclosureMap.get("birth_place"),
      "birth_place (V1.0) must be a selectively disclosable string",
    ).toBe("string");
  } else {
    const pob = disclosureMap.get("place_of_birth");
    expect(pob, "place_of_birth must be present as a disclosure").toBeDefined();
    expect(
      typeof pob === "object" && pob !== null && !Array.isArray(pob),
      "place_of_birth must be a JSON object",
    ).toBe(true);
    const pobObj = pob as Record<string, unknown>;
    expect(
      pobObj["country"] !== undefined ||
        pobObj["region"] !== undefined ||
        pobObj["locality"] !== undefined,
      "place_of_birth must contain at least one of: country, region, locality",
    ).toBe(true);
  }

  if (!isV1_0) {
    const verification = disclosureMap.get("verification");

    expect(
      typeof verification === "object" &&
        verification !== null &&
        !Array.isArray(verification),
      "verification must be a non-null object in the SD-JWT disclosures (V1.3 domestic extension)",
    ).toBe(true);

    const verificationObject = verification as Record<string, unknown>;
    expect(
      typeof verificationObject["trust_framework"] === "string" &&
        verificationObject["trust_framework"].length > 0,
      "verification.trust_framework must be a non-empty string",
    ).toBe(true);
    expect(
      typeof verificationObject["assurance_level"] === "string" &&
        verificationObject["assurance_level"].length > 0,
      "verification.assurance_level must be a non-empty string",
    ).toBe(true);
  }

  const nats = disclosureMap.get("nationalities");
  expect(nats, "nationalities must be present as a disclosure").toBeDefined();
  expect(Array.isArray(nats), "nationalities must be an array").toBe(true);
  for (const code of nats as unknown[]) {
    expect(
      typeof code === "string" && /^[A-Z]{2}$/.test(code),
      `nationalities entry "${String(code)}" must be an ISO 3166-1 alpha-2 code`,
    ).toBe(true);
  }

  const pan = disclosureMap.get("personal_administrative_number");
  const tic = disclosureMap.get("tax_id_code");
  expect(
    pan !== undefined || tic !== undefined,
    "At least one of personal_administrative_number or tax_id_code must be disclosed",
  ).toBe(true);

  const iat = disclosureMap.get("iat");
  expect(iat, "iat must be present as a disclosure").toBeDefined();
  expect(typeof iat, "iat must be a number in the SD-JWT disclosures").toBe(
    "number",
  );
};

export interface CredentialTypeResolution {
  kind: DeclaredCredentialKind;
  /** Why the type cannot be trusted; the tests that use the kind fail. */
  problems: string[];
  /** The declared type and the issued ones. */
  types: string[];
  /**
   * Why the tool cannot tell whether the PID checks apply (Italian); the
   * PID checks a non-PID configuration would skip are then not reached.
   */
  unresolved: string[];
}

export type DeclaredCredentialKind = "it-wallet-id" | "other" | "pid";

/**
 * PID or IT-Wallet ID by credential type, not by configuration id.
 * credential-data-model-pid.rst: the SD-JWT VC PID "MUST use the vct claim
 * value set with urn:eudi:pid:it:1" (transitional urn:it-wallet:pid:1), the
 * mdoc PID "MUST use the docType eu.europa.ec.eudi.pid.1";
 * credential-data-model-it-wallet-id.rst: IT-Wallet ID urn:it-wallet:eid:1.
 * IT-Wallet 1.0 names the PID type PersonIdentificationData. Any EUDI PID
 * vct (urn:eudi:pid:..., urn:eu.europa.ec.eudi:pid:...) counts as a PID, so
 * that a PID cannot leave the PID checks by using a vct other than the
 * Italian one; CI_117 then fails on it.
 *
 * @param type - The vct of the issued credential, else the vct or doctype
 *   the credential configuration declares
 */
export function credentialKindOf(
  type: string | undefined,
): DeclaredCredentialKind {
  if (!type) return "other";
  if (
    /^urn:(?:eudi|eu\.europa\.ec\.eudi):pid:/.test(type) ||
    /^urn:it-wallet:pid:/.test(type) ||
    /^eu\.europa\.ec\.eudi\.pid\.\d+$/.test(type) ||
    /(?:^|[/:])PersonIdentificationData$/.test(type)
  ) {
    return "pid";
  }
  if (/^urn:it-wallet:eid:/.test(type)) return "it-wallet-id";
  return "other";
}

/**
 * The vct (SD-JWT VC) or doctype (mdoc) a credential configuration declares.
 *
 * @param configuration - credential_configurations_supported[id]
 */
export function declaredCredentialType(
  configuration: unknown,
): string | undefined {
  if (typeof configuration !== "object" || configuration === null) {
    return undefined;
  }
  const { doctype, vct } = configuration as {
    doctype?: unknown;
    vct?: unknown;
  };
  if (typeof vct === "string") return vct;
  return typeof doctype === "string" ? doctype : undefined;
}

/**
 * The vct (SD-JWT VC) or docType (mdoc) of each issued credential.
 *
 * @param credentials - The credentials of the Credential Response
 */
export function issuedCredentialTypes(
  credentials: readonly string[],
): string[] {
  return credentials.flatMap((credential) => {
    try {
      const { vct } = decodeJwt(credential.split("~")[0] ?? "");
      return typeof vct === "string" ? [vct] : [];
    } catch {
      /* not an SD-JWT VC */
    }
    try {
      return [
        parseMdoc(Buffer.from(credential, "base64url")).issuerAuth
          .mobileSecurityObject.docType,
      ];
    } catch {
      return [];
    }
  });
}

/**
 * PID, IT-Wallet ID or other, from the declared type and the issued ones,
 * so that a PID configuration cannot leave the PID checks out by declaring
 * another type. The tests that use the kind fail when an issued type differs
 * from the declared one, or when a configuration has the PID scope but no
 * PID type (credential-data-model-pid.rst: the SD-JWT VC PID "MUST use the
 * vct claim value set with urn:eudi:pid:it:1", the mdoc PID "MUST use the
 * docType eu.europa.ec.eudi.pid.1"). A configuration with the PID's
 * claims but another type is not taken for a PID (an EAA may carry names
 * and a birth date), but the tool cannot tell either: the PID checks it
 * would skip are not reached (`unresolved`).
 *
 * @param configurationId - The credential configuration under test
 * @param configuration - credential_configurations_supported[id]
 * @param issuedTypes - See issuedCredentialTypes; empty before issuance
 */
export function resolveCredentialType(
  configurationId: string,
  configuration: unknown,
  issuedTypes: readonly string[] = [],
): CredentialTypeResolution {
  const declared = declaredCredentialType(configuration);
  const types = [...new Set([...(declared ? [declared] : []), ...issuedTypes])];
  const kinds = types.map(credentialKindOf);
  const pidHint = pidConfigurationHint(configuration);
  const unresolved =
    pidHint === "claims" &&
    !kinds.includes("pid") &&
    !kinds.includes("it-wallet-id")
      ? [
          `non raggiunto: la configurazione ${configurationId} ha gli attributi principali del PID (nome, cognome, data e luogo di nascita, cittadinanze) ma il tipo ${types.join(", ") || "(nessun vct o doctype)"}, che non è quello del PID: lo strumento non può stabilire se il controllo si applica`,
        ]
      : [];
  const problems = issuedTypes
    .filter((type) => declared !== undefined && type !== declared)
    .map(
      (type) =>
        `credential configuration ${configurationId} declares ${declared} but the issued credential has ${type}`,
    );
  const pidScope = pidHint === "scope";
  if (pidScope && !kinds.includes("pid") && !kinds.includes("it-wallet-id")) {
    problems.push(
      `credential configuration ${configurationId} has the PID scope but the type ${types.join(", ") || "(none)"}: the SD-JWT VC PID MUST use the vct urn:eudi:pid:it:1 (transitional urn:it-wallet:pid:1), the mdoc PID the docType eu.europa.ec.eudi.pid.1 (IT-Wallet 1.4.7 credential-data-model-pid.rst)`,
    );
  }
  const kind: DeclaredCredentialKind =
    kinds.includes("pid") || (pidScope && !kinds.includes("it-wallet-id"))
      ? "pid"
      : kinds.includes("it-wallet-id")
        ? "it-wallet-id"
        : "other";
  return { kind, problems, types, unresolved };
}

// credential-data-model-pid.rst (1.3 and 1.4.7): the SD-JWT VC PID "MUST
// use the vct claim value set with urn:eudi:pid:it:1"; "During the
// transitional phase ... national implementations MAY use the vct value
// urn:it-wallet:pid:1".
export const PID_VCTS = ["urn:eudi:pid:it:1", "urn:it-wallet:pid:1"];

/**
 * What is wrong with the vct of an SD-JWT VC PID (CI_117), or undefined.
 * The PID kind is recognized by prefix; the vct itself must be exact.
 * IT-Wallet 1.0 names the PID differently and is not checked here.
 */
export function pidVctProblem(
  vct: unknown,
  walletVersion: string,
): string | undefined {
  if (walletVersion === "V1_0") return undefined;
  return typeof vct === "string" && PID_VCTS.includes(vct)
    ? undefined
    : `The SD-JWT VC PID vct is ${JSON.stringify(vct)}; it MUST be ${PID_VCTS.join(" or the transitional ")} (credential-data-model-pid.rst)`;
}

const PID_CLAIMS = [
  ["given_name"],
  ["family_name"],
  ["birthdate", "birth_date"],
  ["place_of_birth", "birth_place"],
  ["nationalities"],
];

/**
 * Whether one of the space-separated values of a scope names the PID: its
 * first or last word, in snake, kebab or camel case and in any case, is
 * "pid" or PersonIdentificationData (IT-Wallet 1.0): pid, PID_mdoc,
 * ItWalletPid, dc_sd_jwt_PersonIdentificationData.
 * credential-issuance-endpoint.rst, scope: "in the case of the PID, it may
 * be set to pid". "pid" inside a word (pidgeon_pass, student_PIDcard) or
 * between other words (eaa_pid_derived) does not name the PID; the vct or
 * doctype decides for those.
 */
function isPidScope(scope: string): boolean {
  return scope
    .split(/\s+/)
    .filter(Boolean)
    .some((value) => {
      const words = value
        .replace(/personidentificationdata/gi, "_pid_")
        .replace(/([a-z\d])([A-Z])/g, "$1_$2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
        .split(/[^a-z\d]+/i)
        .filter(Boolean)
        .map((word) => word.toLowerCase());
      return words[0] === "pid" || words.at(-1) === "pid";
    });
}

/**
 * "scope" or "claims" when a credential configuration looks like a PID
 * whatever type it declares: the scope names the PID (isPidScope), or its
 * claims include the PID's own mandatory attributes (place of birth and
 * nationalities besides the names and birth date).
 */
function pidConfigurationHint(
  configuration: unknown,
): "claims" | "scope" | undefined {
  if (typeof configuration !== "object" || configuration === null) {
    return undefined;
  }
  const { claims, credential_metadata, scope } = configuration as {
    claims?: unknown;
    credential_metadata?: { claims?: unknown };
    scope?: unknown;
  };
  if (typeof scope === "string" && isPidScope(scope)) {
    return "scope";
  }
  const names = new Set(
    [credential_metadata?.claims, claims]
      .filter(Array.isArray)
      .flat()
      .map((claim: unknown) => (claim as { path?: unknown })?.path)
      .filter(Array.isArray)
      .map((path) => String(path.at(-1))),
  );
  return PID_CLAIMS.every((alternatives) =>
    alternatives.some((name) => names.has(name)),
  )
    ? "claims"
    : undefined;
}
