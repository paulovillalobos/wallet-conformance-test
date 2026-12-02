import {
  credentialKindOf,
  declaredCredentialType,
  issuedCredentialTypes,
  resolveCredentialType,
} from "#/helpers/pid-helpers";
import { describe, expect, it } from "vitest";

describe("credentialKindOf", () => {
  it("recognizes the PID by its vct or mdoc docType", () => {
    expect(credentialKindOf("urn:eudi:pid:it:1")).toBe("pid");
    expect(credentialKindOf("urn:it-wallet:pid:1")).toBe("pid");
    expect(credentialKindOf("eu.europa.ec.eudi.pid.1")).toBe("pid");
  });

  it("recognizes the IT-Wallet ID by its vct", () => {
    expect(credentialKindOf("urn:it-wallet:eid:1")).toBe("it-wallet-id");
  });

  it("does not take a configuration id for a credential type", () => {
    expect(credentialKindOf("dc_sd_jwt_pid")).toBe("other");
    expect(credentialKindOf("dc_sd_jwt_eid")).toBe("other");
    expect(credentialKindOf("https://issuer.example/course")).toBe("other");
    expect(credentialKindOf(undefined)).toBe("other");
  });
});

describe("declaredCredentialType", () => {
  it("reads the vct of an SD-JWT VC and the doctype of an mdoc configuration", () => {
    expect(
      declaredCredentialType({
        format: "dc+sd-jwt",
        vct: "urn:eudi:pid:it:1",
      }),
    ).toBe("urn:eudi:pid:it:1");
    expect(
      declaredCredentialType({
        doctype: "eu.europa.ec.eudi.pid.1",
        format: "mso_mdoc",
      }),
    ).toBe("eu.europa.ec.eudi.pid.1");
    expect(declaredCredentialType(undefined)).toBeUndefined();
  });
});

describe("resolveCredentialType", () => {
  const sdJwt = (vct: string) =>
    `${encode({ alg: "ES256" })}.${encode({ vct })}.sig~`;
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");

  it("reads the vct of issued SD-JWT VCs", () => {
    expect(issuedCredentialTypes([sdJwt("urn:eudi:pid:it:1")])).toEqual([
      "urn:eudi:pid:it:1",
    ]);
  });

  it("takes a credential for a PID when the issued vct is the PID's, whatever the configuration declares, and fails the type", () => {
    const resolution = resolveCredentialType(
      "dc_sd_jwt_identity",
      { format: "dc+sd-jwt", vct: "urn:example:identity:1" },
      ["urn:eudi:pid:it:1"],
    );

    expect(resolution.kind).toBe("pid");
    expect(resolution.problems).toEqual([
      "credential configuration dc_sd_jwt_identity declares urn:example:identity:1 but the issued credential has urn:eudi:pid:it:1",
    ]);
  });

  it("takes a configuration with the PID scope or claims for a PID and fails a non-PID vct", () => {
    const byScope = resolveCredentialType(
      "identity",
      { scope: "PersonIdentificationData", vct: "urn:example:identity:1" },
      ["urn:example:identity:1"],
    );
    const byClaims = resolveCredentialType("identity", {
      credential_metadata: {
        claims: [
          "given_name",
          "family_name",
          "birthdate",
          "place_of_birth",
          "nationalities",
        ].map((name) => ({ path: [name] })),
      },
      vct: "urn:example:identity:1",
    });

    for (const resolution of [byScope, byClaims]) {
      expect(resolution.kind).toBe("pid");
      expect(resolution.problems).toHaveLength(1);
      expect(resolution.problems[0]).toContain("urn:eudi:pid:it:1");
    }
  });

  it("leaves a consistent (Q)EAA and the IT-Wallet ID as they are", () => {
    expect(
      resolveCredentialType(
        "course",
        { scope: "course", vct: "https://issuer.example/course" },
        ["https://issuer.example/course"],
      ),
    ).toEqual({
      kind: "other",
      problems: [],
      types: ["https://issuer.example/course"],
    });
    expect(
      resolveCredentialType(
        "eid",
        { scope: "pid_eid", vct: "urn:it-wallet:eid:1" },
        ["urn:it-wallet:eid:1"],
      ).kind,
    ).toBe("it-wallet-id");
  });
});
