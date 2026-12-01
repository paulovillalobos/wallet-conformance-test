import { describe, expect, it } from "vitest";

import { createKeys } from "@/logic";
import {
  getTokenResponseCredentialIdentifier,
  resolveCredentialRequestIdentifier,
  TokenRequestExecuteResponse,
  tokenResponseAuthorizationDetailsProblem,
} from "@/step/issuance/token-request-step";

async function tokenResponse(
  authorizationDetails?: TokenRequestExecuteResponse["authorization_details"],
): Promise<TokenRequestExecuteResponse> {
  return {
    access_token: "access-token",
    authorization_details: authorizationDetails,
    dPoPKey: await createKeys(),
    expires_in: 60,
    token_type: "DPoP",
  } as TokenRequestExecuteResponse;
}

const PID = "dc_sd_jwt_PersonIdentificationData";

describe("getTokenResponseCredentialIdentifier", () => {
  it("returns the first credential_identifiers entry of the authorization_details entry of the configuration under test", async () => {
    const response = await tokenResponse([
      {
        credential_configuration_id: "mso_mdoc_mDL",
        credential_identifiers: ["mdl-id"],
        type: "openid_credential",
      },
      {
        credential_configuration_id: PID,
        credential_identifiers: ["issuer-chosen-id-1", "issuer-chosen-id-2"],
        type: "openid_credential",
      },
    ] as TokenRequestExecuteResponse["authorization_details"]);

    expect(getTokenResponseCredentialIdentifier(response, PID)).toBe(
      "issuer-chosen-id-1",
    );
  });

  it("falls back to an identifier of another entry rather than credential_configuration_id, which it MUST NOT use then", async () => {
    const response = await tokenResponse([
      { credential_configuration_id: "other", type: "openid_credential" },
      {
        credential_configuration_id: "mso_mdoc_mDL",
        credential_identifiers: ["mdl-id"],
        type: "openid_credential",
      },
    ] as TokenRequestExecuteResponse["authorization_details"]);

    expect(getTokenResponseCredentialIdentifier(response, PID)).toBe("mdl-id");
  });

  it("returns undefined when the Token Response has no authorization_details", async () => {
    expect(
      getTokenResponseCredentialIdentifier(await tokenResponse(), PID),
    ).toBeUndefined();
    expect(
      getTokenResponseCredentialIdentifier(undefined, PID),
    ).toBeUndefined();
  });

  it("returns undefined when authorization_details has no credential_identifiers", async () => {
    const response = await tokenResponse([
      { credential_configuration_id: PID, type: "openid_credential" },
    ] as TokenRequestExecuteResponse["authorization_details"]);

    expect(getTokenResponseCredentialIdentifier(response, PID)).toBeUndefined();
  });
});

describe("tokenResponseAuthorizationDetailsProblem (CI_064)", () => {
  it("accepts an entry for the configuration under test with credential_identifiers", async () => {
    const response = await tokenResponse([
      {
        credential_configuration_id: PID,
        credential_identifiers: ["id-1"],
        type: "openid_credential",
      },
    ] as TokenRequestExecuteResponse["authorization_details"]);

    expect(
      tokenResponseAuthorizationDetailsProblem(response, PID),
    ).toBeUndefined();
  });

  it("rejects a Token Response without authorization_details", async () => {
    expect(
      tokenResponseAuthorizationDetailsProblem(await tokenResponse(), PID),
    ).toContain("has no authorization_details");
  });

  it("rejects authorization_details with no entry for the configuration under test", async () => {
    const response = await tokenResponse([
      {
        credential_configuration_id: "mso_mdoc_mDL",
        credential_identifiers: ["id-1"],
        type: "openid_credential",
      },
    ] as TokenRequestExecuteResponse["authorization_details"]);

    expect(tokenResponseAuthorizationDetailsProblem(response, PID)).toContain(
      `no entry for credential_configuration_id ${PID}`,
    );
  });

  it("rejects an entry without credential_identifiers", async () => {
    const response = await tokenResponse([
      { credential_configuration_id: PID, type: "openid_credential" },
    ] as TokenRequestExecuteResponse["authorization_details"]);

    expect(tokenResponseAuthorizationDetailsProblem(response, PID)).toContain(
      "has no credential_identifiers",
    );
  });
});

describe("resolveCredentialRequestIdentifier", () => {
  it("uses the Token Response credential_identifier when there is one", async () => {
    const response = await tokenResponse([
      {
        credential_configuration_id: "dc_sd_jwt_PersonIdentificationData",
        credential_identifiers: ["issuer-chosen-id-1"],
        type: "openid_credential",
      },
    ] as TokenRequestExecuteResponse["authorization_details"]);

    expect(
      resolveCredentialRequestIdentifier(
        response,
        "dc_sd_jwt_PersonIdentificationData",
      ),
    ).toEqual({
      credentialIdentifier: "issuer-chosen-id-1",
      useCredentialConfigurationId: false,
    });
  });

  it("falls back to the configuration id, sent as credential_configuration_id, when there is none", async () => {
    expect(
      resolveCredentialRequestIdentifier(
        await tokenResponse(),
        "dc_sd_jwt_PersonIdentificationData",
      ),
    ).toEqual({
      credentialIdentifier: "dc_sd_jwt_PersonIdentificationData",
      useCredentialConfigurationId: true,
    });
  });
});
