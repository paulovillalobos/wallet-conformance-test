import {
  credentialFormatProblem,
  fetchTypeMetadata,
  fetchTypeMetadataOfEach,
  mdocFormats,
  notificationEndpointProblem,
  parseIssuedCredentials,
  requireDataModelApplicability,
  resolveDataModelApplicability,
  sdJwtFormatsFor,
  typeMetadataNotFoundProblem,
  typeMetadataUrl,
  vctCaseMatchingProblem,
  vctIntegrityProblem,
} from "#/helpers/data-model-helpers";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { isNotApplicableNote, isNotConfiguredNote } from "@/report/check-notes";

describe("credentialFormatProblem (CI_008)", () => {
  const problem = (format: unknown, walletVersion = "V1_4") =>
    credentialFormatProblem({ configurationId: "c", format, walletVersion });

  it.each(["dc+sd-jwt", "mso_mdoc"])("accepts %s on V1_4", (format) => {
    expect(problem(format)).toBeUndefined();
  });

  it("accepts vc+sd-jwt on V1_0 only", () => {
    expect(problem("vc+sd-jwt", "V1_0")).toBeUndefined();
    expect(problem("vc+sd-jwt")).toContain(
      "allows dc+sd-jwt, mso_mdoc (credential-issuer-metadata.rst, format)",
    );
  });

  it.each(["jwt_vc_json", 42])("rejects format %s on V1_4", (format) => {
    expect(problem(format)).toContain("IT-Wallet V1_4 allows");
  });

  it("rejects a configuration with no format", () => {
    expect(problem(undefined)).toContain(
      "format is REQUIRED in credential_configurations_supported",
    );
  });
});

describe("Type Metadata (CI_121, CI_134, CI_134a, CI_135)", () => {
  it("takes a 404 for not provided only when the credential has no vct#integrity", () => {
    expect(
      typeMetadataNotFoundProblem({ vct: "urn:example:course:1" }),
    ).toBeUndefined();
    expect(
      typeMetadataNotFoundProblem({
        vct: "urn:example:course:1",
        "vct#integrity": "sha256-abc",
      }),
    ).toContain("carries vct#integrity");
  });

  it("fails on a connection error of the Issuer's endpoint instead of skipping", async () => {
    await expect(
      fetchTypeMetadata(
        () => Promise.reject(new Error("socket hang up")),
        "https://issuer.example.org",
        "urn:example:course:1",
      ),
    ).rejects.toThrow(
      "Type Metadata endpoint https://issuer.example.org/.well-known/type-metadata?vct=urn%3Aexample%3Acourse%3A1 did not answer: socket hang up",
    );
  });
});

describe("fetchTypeMetadataOfEach (CI_121, CI_134, CI_134a, CI_135)", () => {
  const fetcher = (statuses: Record<string, number>) => (url: string) => {
    const vct = new URL(url).searchParams.get("vct") ?? "";
    return Promise.resolve(
      new Response(JSON.stringify({ vct }), { status: statuses[vct] ?? 500 }),
    );
  };
  const issuer = "https://issuer.example.org";

  it("checks every credential of a batch after a 404 for one of them", async () => {
    await expect(
      fetchTypeMetadataOfEach(fetcher({ a: 404, b: 404 }), issuer, [
        { vct: "a" },
        { vct: "b", "vct#integrity": "sha256-abc" },
      ]),
    ).rejects.toThrow("carries vct#integrity");

    const answers = await fetchTypeMetadataOfEach(
      fetcher({ a: 404, b: 200 }),
      issuer,
      [{ vct: "a" }, { vct: "b" }],
    );
    expect(answers.map(({ status, vct }) => ({ status, vct }))).toEqual([
      { status: 200, vct: "b" },
    ]);
    expect(new TextDecoder().decode(answers[0]?.body)).toBe('{"vct":"b"}');
  });

  it("returns nothing when no credential has a document", async () => {
    await expect(
      fetchTypeMetadataOfEach(fetcher({ a: 404 }), issuer, [
        { vct: "a" },
        { vct: "a" },
      ]),
    ).resolves.toEqual([]);
  });

  it.each([401, 403, 405, 410])(
    "takes a %i like a 404 for not provided, unless the credential has vct#integrity",
    async (status) => {
      await expect(
        fetchTypeMetadataOfEach(fetcher({ a: status }), issuer, [{ vct: "a" }]),
      ).resolves.toEqual([]);
      await expect(
        fetchTypeMetadataOfEach(fetcher({ a: status }), issuer, [
          { vct: "a", "vct#integrity": "sha256-abc" },
        ]),
      ).rejects.toThrow(`answered ${status} for vct a`);
    },
  );

  it("keeps any other status for the check to fail", async () => {
    const [answer] = await fetchTypeMetadataOfEach(fetcher({}), issuer, [
      { vct: "a" },
    ]);
    expect(answer?.status).toBe(500);
  });
});

describe("vctCaseMatchingProblem (CI_134a)", () => {
  const vct = "urn:eudi:pid:it:1";

  it("passes when the original vct is served and the uppercased one refused", () => {
    expect(
      vctCaseMatchingProblem({
        original: { status: 200 },
        uppercased: { status: 404 },
        vct,
      }),
    ).toBeUndefined();
  });

  it("fails when the original vct is not served, whatever the uppercased answer", () => {
    for (const status of [500, 401, 403]) {
      expect(
        vctCaseMatchingProblem({
          original: { status },
          uppercased: { status },
          vct,
        }),
      ).toContain(`answered ${status} for vct ${vct}`);
    }
  });

  it("fails when the uppercased vct returns the original document", () => {
    expect(
      vctCaseMatchingProblem({
        original: { status: 200 },
        uppercased: { body: { vct }, status: 200 },
        vct,
      }),
    ).toContain("case-sensitively");
    expect(
      vctCaseMatchingProblem({
        original: { status: 200 },
        uppercased: { body: { vct: vct.toUpperCase() }, status: 200 },
        vct,
      }),
    ).toBeUndefined();
  });
});

describe("vctIntegrityProblem (CI_121)", () => {
  const body = new TextEncoder().encode('{"vct":"urn:example:course:1"}');
  const sri = (algorithm: string, data: Uint8Array = body) =>
    `${algorithm}-${createHash(algorithm).update(data).digest("base64")}`;

  it("accepts a document whose digest matches, with any of the three algorithms", () => {
    for (const algorithm of ["sha256", "sha384", "sha512"]) {
      expect(vctIntegrityProblem(sri(algorithm), body)).toBeUndefined();
    }
    expect(vctIntegrityProblem(undefined, body)).toBeUndefined();
  });

  it("fails a document that does not match", () => {
    const other = new TextEncoder().encode("{}");
    expect(vctIntegrityProblem(sri("sha256", other), body)).toContain(
      "does not match vct#integrity",
    );
  });

  it("decides on the strongest algorithm listed (W3C SRI §3.3.5)", () => {
    const other = new TextEncoder().encode("{}");
    expect(
      vctIntegrityProblem(`${sri("sha256")} ${sri("sha512", other)}`, body),
    ).toContain("its sha512 is");
    expect(
      vctIntegrityProblem(`${sri("sha256", other)} ${sri("sha384")}`, body),
    ).toBeUndefined();
  });

  it("fails MD5 and SHA-1, and a value with no allowed algorithm", () => {
    expect(
      vctIntegrityProblem(`${sri("sha256")} ${sri("sha1")}`, body),
    ).toContain("MD5 and SHA-1 MUST NOT be used");
    expect(vctIntegrityProblem(sri("md5"), body)).toContain(
      "MD5 and SHA-1 MUST NOT be used",
    );
    expect(vctIntegrityProblem("sha3-abc", body)).toContain(
      "lists no sha256, sha384 or sha512 value",
    );
    expect(vctIntegrityProblem(42, body)).toContain(
      "is not an integrity metadata string",
    );
  });
});

describe("typeMetadataUrl", () => {
  it.each([
    "https://issuer.example.org",
    "https://issuer.example.org/",
    "https://issuer.example.org/tenant/a",
    "https://issuer.example.org/tenant/a/",
  ])("puts the endpoint at the origin of %s", (credentialIssuer) => {
    expect(typeMetadataUrl(credentialIssuer, "urn:eudi:pid:it:1")).toBe(
      "https://issuer.example.org/.well-known/type-metadata?vct=urn%3Aeudi%3Apid%3Ait%3A1",
    );
  });

  it("keeps a port and encodes an https vct", () => {
    expect(
      typeMetadataUrl(
        "https://issuer.example.org:8443/x",
        "https://issuer.example.org/vct/course?v=1",
      ),
    ).toBe(
      "https://issuer.example.org:8443/.well-known/type-metadata?vct=https%3A%2F%2Fissuer.example.org%2Fvct%2Fcourse%3Fv%3D1",
    );
  });
});

describe("notificationEndpointProblem (CI_008)", () => {
  it("requires notification_endpoint on V1_4 only", () => {
    expect(notificationEndpointProblem(undefined, "V1_4")).toContain(
      "REQUIRED in IT-Wallet 1.4.7",
    );
    expect(notificationEndpointProblem(undefined, "V1_3")).toBeUndefined();
    expect(notificationEndpointProblem(undefined, "V1_0")).toBeUndefined();
  });

  it("requires an HTTPS URL when it is there", () => {
    expect(
      notificationEndpointProblem("https://issuer.example.org/n", "V1_4"),
    ).toBeUndefined();
    for (const version of ["V1_0", "V1_3", "V1_4"]) {
      expect(
        notificationEndpointProblem("http://issuer.example.org/n", version),
      ).toContain("is not an HTTPS URL");
    }
  });
});

describe("resolveDataModelApplicability", () => {
  const mdocSuite = {
    suite: "mdoc",
    suiteFormats: mdocFormats,
    walletVersion: "V1_4",
  };
  const sdJwtSuite = {
    suite: "SD-JWT VC",
    suiteFormats: sdJwtFormatsFor("V1_4"),
    walletVersion: "V1_4",
  };

  it("applies the mdoc suite to an mso_mdoc configuration", () => {
    expect(
      resolveDataModelApplicability({
        ...mdocSuite,
        configurationId: "mdl",
        format: "mso_mdoc",
      }),
    ).toEqual({ applies: true });
  });

  it("makes the mdoc suite not applicable to a dc+sd-jwt configuration", () => {
    const result = resolveDataModelApplicability({
      ...mdocSuite,
      configurationId: "pid_sd_jwt",
      format: "dc+sd-jwt",
    });

    expect(result.applies).toBe(false);
    if (result.applies || "failure" in result)
      throw new Error("expected a skip note");
    expect(isNotApplicableNote(result.skipNote)).toBe(true);
    expect(result.skipNote).toContain("ha formato dc+sd-jwt");
  });

  it("fails both suites when the declared format changes during the run", () => {
    const sdJwt = resolveDataModelApplicability({
      ...sdJwtSuite,
      configurationId: "mdl",
      format: "mso_mdoc",
      recordedFormat: "mso_mdoc",
    });
    const mdoc = resolveDataModelApplicability({
      ...mdocSuite,
      configurationId: "mdl",
      format: "dc+sd-jwt",
      recordedFormat: "mso_mdoc",
    });

    expect(sdJwt.applies).toBe(false);
    expect(mdoc).toEqual({
      applies: false,
      failure: expect.stringContaining(
        "declared format mso_mdoc for credential configuration mdl earlier in this run and dc+sd-jwt now",
      ),
    });
    const skip = vi.fn() as unknown as (note?: string) => never;
    expect(() => requireDataModelApplicability(mdoc, skip)).toThrow(
      "earlier in this run",
    );
    expect(skip).not.toHaveBeenCalled();
  });

  it.each([undefined, "vc+sd-jwt", "jwt_vc_json"])(
    "leaves both suites' checks not reached, not failed one by one, for format %s on V1_4 (CI_008 fails once)",
    (format) => {
      for (const suite of [mdocSuite, sdJwtSuite]) {
        const result = resolveDataModelApplicability({
          ...suite,
          configurationId: "c",
          format,
        });
        const skip = vi.fn<(note?: string) => never>();

        requireDataModelApplicability(result, skip);

        expect(skip).toHaveBeenCalledOnce();
        const note = skip.mock.calls[0]?.[0];
        expect(isNotApplicableNote(note)).toBe(false);
        expect(isNotConfiguredNote(note)).toBe(false);
        expect(note).toContain("CI_008");
      }
    },
  );

  it("applies the SD-JWT VC suite to vc+sd-jwt on V1_0", () => {
    expect(
      resolveDataModelApplicability({
        configurationId: "pid",
        format: "vc+sd-jwt",
        suite: "SD-JWT VC",
        suiteFormats: sdJwtFormatsFor("V1_0"),
        walletVersion: "V1_0",
      }),
    ).toEqual({ applies: true });
  });

  it("skips with the not applicable note for another format", () => {
    const result = resolveDataModelApplicability({
      ...mdocSuite,
      configurationId: "pid_sd_jwt",
      format: "dc+sd-jwt",
    });
    const skip = vi.fn<(note?: string) => never>();

    requireDataModelApplicability(result, skip);

    expect(skip).toHaveBeenCalledOnce();
    expect(isNotApplicableNote(skip.mock.calls[0]?.[0])).toBe(true);
  });
});

describe("parseIssuedCredentials", () => {
  const parseNumber = (credential: string) => {
    const value = Number(credential);
    if (Number.isNaN(value)) throw new Error("not a number");
    return value;
  };

  it("returns every credential when all parse", async () => {
    await expect(
      parseIssuedCredentials(["1", "2"], parseNumber, "mso_mdoc"),
    ).resolves.toEqual([1, 2]);
  });

  it("fails, instead of skipping, when a credential of the declared format does not parse", async () => {
    await expect(
      parseIssuedCredentials(["1", "x"], parseNumber, "mso_mdoc"),
    ).rejects.toThrow(
      "not every issued credential parses as mso_mdoc: credential 1: not a number",
    );
  });

  it("fails when the Credential Response carries no credential", async () => {
    await expect(
      parseIssuedCredentials([], parseNumber, "dc+sd-jwt"),
    ).rejects.toThrow("carries no credential");
  });
});
