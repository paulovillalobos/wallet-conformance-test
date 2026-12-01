import { describe, expect, it } from "vitest";

import { createKeys } from "@/logic";
import {
  getTokenResponseCredentialIdentifier,
  TokenRequestExecuteResponse,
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

describe("getTokenResponseCredentialIdentifier", () => {
  it("returns the first credential_identifiers entry of the Token Response", async () => {
    const response = await tokenResponse([
      {
        credential_configuration_id: "dc_sd_jwt_PersonIdentificationData",
        credential_identifiers: ["issuer-chosen-id-1", "issuer-chosen-id-2"],
        type: "openid_credential",
      },
    ] as TokenRequestExecuteResponse["authorization_details"]);

    expect(getTokenResponseCredentialIdentifier(response)).toBe(
      "issuer-chosen-id-1",
    );
  });

  it("returns undefined when the Token Response has no authorization_details", async () => {
    expect(
      getTokenResponseCredentialIdentifier(await tokenResponse()),
    ).toBeUndefined();
    expect(getTokenResponseCredentialIdentifier(undefined)).toBeUndefined();
  });

  it("returns undefined when authorization_details has no credential_identifiers", async () => {
    const response = await tokenResponse([
      {
        credential_configuration_id: "dc_sd_jwt_PersonIdentificationData",
        type: "openid_credential",
      },
    ] as TokenRequestExecuteResponse["authorization_details"]);

    expect(getTokenResponseCredentialIdentifier(response)).toBeUndefined();
  });
});
