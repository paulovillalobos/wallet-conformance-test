# Test Execution Reference

### Issuance Flow Tests

The issuance flow validates credential issuance conformance according to [Credential Issuer Test Matrix](https://italia.github.io/eid-wallet-it-docs/versione-corrente/en/test-plans-credential-issuer.html).

#### Federation Metadata Tests

- **CI_001**: Calls the `.well-known/openid-federation` endpoint of the Credential Issuer and verifies that the request succeeds and the response body contains parseable Entity Configuration claims (`entityStatementClaims`). Confirms that the federation endpoint is reachable and returns valid data.

- **CI_002**: Verifies that the `.well-known/openid-federation` endpoint returns a response with `Content-Type: application/entity-statement+jwt`. Validated indirectly: the step succeeds only if the JWT is parsed correctly, which requires the server to serve the correct MIME type.

- **CI_003**: Verifies that the Entity Configuration JWT is signed and was discovered through the OpenID Federation path. Checks that the HTTP response status is 200 and that the metadata was obtained via federation (not a fallback), confirming the issuer participates in the trust chain. Runs only with `trust_anchor.verify = true`; with the default `false` it is reported as `NOT_CONFIGURED`.

- **CI_004**: Runs only with `trust_anchor.verify = true`. Builds and validates the Credential Issuer's Trust Chain up to a Trust Anchor in `trust.federation_trust_anchors`: every Entity Configuration verifies with its own keys, each Subordinate Statement is fetched from the `federation_fetch_endpoint` its issuer publishes and verifies with that issuer's key, and the chain ends at a configured Trust Anchor. It then checks that the Subordinate Statement about the Credential Issuer comes from one of its `authority_hints`, names it as `sub`, and that its `jwks` contains the key that signed the Credential Issuer's Entity Configuration. Skipped (not reached, a configuration limitation) when no Trust Anchor is configured; with `trust_anchor.verify = false` it is not configured, which blocks a complete verdict.

- **CI_005**: Inspects the Entity Configuration JWT and verifies the presence of at least one Trust Mark. Trust Marks are used to certify specific characteristics or compliance of the entity within the federation. This test is skipped for implementations using spec version 1.0.

- **CI_006**: Parses the Entity Configuration JWT payload and validates the presence and correct type of all six mandatory top-level claims: `iss` (issuer URL), `sub` (subject URL), `iat` (issued-at Unix timestamp), `exp` (expiration Unix timestamp), `jwks` (JSON Web Key Set), and `metadata` (federation metadata object). Uses Zod schema validation.

- **CI_008**: Inspects the `metadata` object inside the Entity Configuration and verifies that it contains three required sub-objects: `federation_entity` (OpenID Federation entity metadata), `oauth_authorization_server` (OAuth 2.0 authorization server metadata including token and PAR endpoints), and `openid_credential_issuer` (credential-specific metadata including credential endpoint and supported types). Fails if any section is absent, if the credential configuration under test declares no `format` or one IT-Wallet does not allow (`dc+sd-jwt` or `mso_mdoc`; `vc+sd-jwt` only in 1.0; credential-issuer-metadata.rst), or if `notification_endpoint` is not an HTTPS URL; with V1_4 also when it is missing (credential-issuer-metadata.rst: "notification_endpoint REQUIRED"). Reported as `NOT_CONFIGURED` when the environment variable `CI` is `true`.

- **CI_009**: Inspects the `metadata` object inside the Entity Configuration and verifies that the `openid_credential_verifier` key is present. This sub-object is required when the Credential Issuer acts as a verifier during user authentication (i.e., when it requests a PID presentation from the Wallet Instance via OpenID4VP). Fails if the key is absent.

- **CI_036**: Verifies that the Credential Issuer retrieves federation metadata via the `.well-known/openid-federation` endpoint. Confirms that metadata was discovered via the federation and that the entity statement contains `openid_credential_issuer` metadata.

- **CI_037**: Verifies that the Credential Issuer establishes trust in the Wallet Provider via the federation. Confirms that PAR was accepted and that the fetched entity statement includes `federation_entity` metadata.

#### Credential Offer Tests

- **CI_010**: Verifies that the `credential_offer_uri` (or the embedded `credential_offer`) has a valid structure. It checks that the URI starts with a recognized scheme (`openid-credential-offer://`, `haip-vci://`, or `https://`) and that the JSON offer can be successfully retrieved and parsed. CI_010, CI_012 and CI_013 need `issuance.credential_offer_uri`; without it they are `NOT_CONFIGURED` (the Issuer metadata does not say whether the Issuer offers credentials), or `NOT_APPLICABLE` when the operator sets `issuance.credential_offer = unsupported` to state that the Issuer issues no Credential Offer (the report shows the statement).

- **CI_012**: Resolves the Credential Offer and verifies the presence of mandatory top-level parameters: `credential_issuer`, `credential_configuration_ids` (as a non-empty array), and `grants`. These parameters are essential for the wallet to initiate the issuance process.

- **CI_013**: Inspects the `grants` object within the Credential Offer and verifies that it contains the `authorization_code` grant. This confirms the issuer supports the authorization code flow for credential issuance.

#### PAR Request Object Validation Tests

These are negative tests: each sends a deliberately malformed PAR request and verifies that the Credential Issuer rejects it. The shared setup runs the flow up to the PAR step to collect the wallet attestation, authorization server URL, and PAR endpoint needed to craft custom requests.

- **CI_015**: Sends a PAR Request Object JWT signed with a freshly generated key that does not match the key declared in the Wallet Attestation's `cnf.jwk`. Verifies that the issuer rejects the request, confirming that it validates the JWT signature against the key from the attestation rather than accepting any signature.

- **CI_015a**: Sends a PAR Request Object with `alg=ES256` in the JWT header but actually signed with the ES384 algorithm. Verifies that the issuer uses the `alg` header to select the verification algorithm (as required by RFC 9126/9101), rather than inferring the algorithm from the key. If the issuer ignored the header, it might accept the JWT; the test confirms it does not.

- **CI_015b**: Creates a synthetic Wallet Attestation signed by a freshly generated key that was never registered in the Trust Chain. Sends a PAR request with this fake attestation. Verifies that the issuer resolves the attestation's public key from the Trust Chain and rejects an attestation whose key is unknown.

- **CI_015c**: Sends a PAR Request Object where the `kid` header is set to `"wrong-kid-that-does-not-match"` even though the JWT is signed with the correct wallet key. Verifies that the issuer checks the `kid` header value against the key reference in the Wallet Attestation and rejects a mismatched identifier.

- **CI_015d**: Signs a valid PAR Request Object, then decodes the payload, modifies the `aud` claim to `"https://tampered.example.com"`, re-encodes it, and reassembles the token (original signature is now invalid for the modified payload). Verifies that the issuer detects payload tampering through cryptographic signature verification.

- **CI_017**: Sends a PAR request containing both `scope` and `authorization_details`. Verifies that the issuer correctly accepts the request, confirming it can interpret both parameters simultaneously.

- **CI_017a**: Sends a PAR request where both `scope` and `authorization_details` reference the same credential type. Verifies that the issuer accepts the request, implying that `authorization_details` is honoured as the primary source of credential configuration.

- **CI_019**: Sends a PAR Request Object signed with HMAC-SHA256 (`HS256`), a symmetric algorithm. Verifies that the issuer enforces the requirement for asymmetric algorithms only and rejects the request.

- **CI_020**: Sends a PAR request where the `client_id` field in the HTTP POST body is set to `"mallory_client_id_that_does_not_match"` while the JWT payload's `client_id` claim contains the real value. Verifies that the issuer enforces consistency between the POST body parameter and the JWT claim (RFC 9126 §2) and rejects the mismatched request.

- **CI_021**: Sends a PAR Request Object where the `iss` JWT claim is set to `"https://attacker.example.com"` while the actual wallet's `client_id` is different. Verifies that the issuer enforces the requirement that the `iss` claim must exactly equal `client_id`.

- **CI_022**: Sends a PAR Request Object where the `aud` claim is set to `"https://wrong.example.com"` instead of the issuer's own identifier URL. Verifies that the issuer validates the `aud` claim against its own identifier and rejects requests addressed to a different audience.

- **CI_023**: Builds a valid PAR request and injects an additional `request_uri` parameter into the HTTP POST body using a custom fetch interceptor, producing a request that contains both `request` and `request_uri`. Verifies that the issuer enforces RFC 9126 §2.1, which prohibits mixing these two parameters in the same PAR call.

- **CI_024**: Sends a PAR request with the `redirect_uri` parameter absent (set to `undefined`). Verifies that the issuer enforces the presence of this mandatory parameter and returns an error when it is missing.

- **CI_025**: Freezes the system clock 10 minutes in the past before generating the PAR Request Object, causing the JWT's `exp` claim to be already in the past at request time. Verifies that the issuer validates token expiration and rejects an expired Request Object.

- **CI_026**: Advances the system clock 10 minutes into the future before generating the PAR Request Object, producing a JWT with an `iat` claim 10 minutes ahead of the server's current time. Verifies that the issuer rejects tokens with a future `iat` that exceeds the permitted clock-skew tolerance.

- **CI_026a**: Rewinds the system clock 6 minutes before generating the PAR Request Object, producing a JWT with an `iat` that is 6 minutes in the past. Verifies that the issuer rejects stale tokens whose `iat` is beyond the 5-minute clock-skew window.

- **CI_027**: Creates a PAR Request Object with a fixed `jti` value and sends it twice. The first request must succeed (the server caches the `jti`). The second request with the identical `jti` must be rejected. Verifies that the issuer tracks previously seen `jti` values to prevent replay attacks.

- **CI_028a**: Builds a Proof-of-Possession (PoP) JWT signed with a fresh random key instead of the wallet unit key declared in the Wallet Attestation's `cnf.jwk`. Sends a PAR request with this tampered PoP. Verifies that the issuer validates the PoP signature against the `cnf.jwk` embedded in the attestation and rejects a PoP signed by an unregistered key.

- **CI_028b**: Builds a PoP JWT where the `aud` claim is set to `"https://attacker.example.com"` instead of the issuer's own URL. Verifies that the issuer checks the PoP `aud` claim and rejects a PoP addressed to the wrong audience.

- **CI_028c**: Builds a PoP JWT with `iat` 11 minutes in the past and `exp` 10 minutes in the past, making it already expired at request time. Verifies that the issuer validates the PoP expiration time and rejects an expired PoP.

- **CI_030**: Sends a PAR request with a Wallet Attestation of a Wallet Provider the federation does not know (`https://untrusted-wallet-provider.wct.example.org`), signed with a fresh key whose `x5c` and `trust_chain` do not lead to the configured Trust Anchor. Passes when the issuer answers HTTP 401 `invalid_client` (credential-issuance-endpoint.rst, PAR errors: client authentication failed) or HTTP 400 or 401 `invalid_client_attestation` (draft-ietf-oauth-attestation-based-client-auth-07 §6.2, which 1.4.7 cites), fails otherwise.

- **CI_035**: Sends a PAR request with a Wallet Attestation in the configured Wallet Provider's name (its entity identifier as `iss`) but signed by a fresh key, with an `x5c` and a `trust_chain` that are consistent with that key but do not lead to the configured Trust Anchor: the `x5c` intermediate and the Subordinate Statement in `trust_chain` are signed by a fresh key instead of the Trust Anchor. Every way of evaluating the Wallet Provider's trust refuses it: resolving the Wallet Provider in the federation gives its real key, which did not sign the attestation; the `x5c` path and the `trust_chain` do not reach the Trust Anchor. An issuer that only checks the signature against the key in `x5c` accepts it. Passes on the answers CI_030 accepts, fails otherwise. The suite setup sent the same PAR with the tool's own attestation and the issuer accepted it, so the refusal is about the Wallet Provider's trust.

- **CI_031**: Sends a PAR request with a wallet attestation that has been tampered with (e.g., modified `sub` claim). Verifies that the issuer detects the invalid cryptographic signature of the attestation and rejects the request.

- **CI_032**: Sends a PAR request with a wallet attestation that has already expired. Verifies that the issuer validates the attestation's expiration time (`exp` claim) and rejects the expired token.

- **CI_033**: Sends a PAR request where the PoP (Proof-of-Possession) is signed with a fresh random key instead of the key attested in the Wallet Attestation. Verifies that the issuer rejects the request, confirming it only accepts keys properly bound to a trusted Wallet Instance.

#### Pushed Authorization Request (PAR) Response Tests

These are positive checks run against the response of a successful PAR request.

- **CI_016**: Verifies that the Credential Issuer correctly handles a well-formed PAR request whose HTTP POST body is encoded as `application/x-www-form-urlencoded`. The test asserts that a successful PAR response was returned, which implicitly confirms the issuer parsed the form-encoded parameters correctly and did not reject the request due to encoding.

- **CI_040**: Reads the `expires_in` field in the successful PAR response and asserts that its value is at most 60 seconds. This enforces the requirement that the `request_uri` has a short validity window to limit replay exposure.

- **CI_041**: Reads the `request_uri` value from the PAR response, extracts the random token portion (the segment after the last `:` in the URN), and estimates its bit length (6 bits per character for base64, 4 bits for hex). Asserts that the estimated bit length is at least 128 bits, which is the minimum for cryptographic randomness.

- **CI_042**: Reads the full `request_uri` string from the PAR response and asserts that its total length does not exceed 512 ASCII characters, keeping it embeddable in a QR code or URL parameter.

- **CI_043**: Verifies that the PAR step completed without an error (no `error` field in the response). Confirms that the issuer accepted the well-formed request and returned HTTP 201 with a valid response body.

- **CI_044a**: Reads the `request_uri` field from the PAR response and asserts that it is a defined, non-empty string. This is the one-time URI the wallet will reference in the subsequent authorization request.

- **CI_044b**: Reads the `expires_in` field from the PAR response and asserts that it is a positive number. This value tells the wallet how many seconds the `request_uri` remains valid before it must start a new PAR.

- **CI_045**: Sends an invalid PAR request (e.g., signed with the wrong key) and verifies that the issuer returns an appropriate HTTP 4xx status code (e.g., 400 or 401). This ensures the issuer provides standard OAuth 2.0 error signaling at the HTTP layer. Reported as `NOT_CONFIGURED` when the environment variable `CI` is `true`.

- **CI_029**: Verifies that the Credential Issuer successfully resolves the Wallet Instance's trust chain and accepts a PAR request from a trusted wallet. The test checks that the PAR step returned a defined response with no error. It also decodes the wallet attestation JWT header: if a `trust_chain` array is embedded directly, the issuer resolved trust from there; otherwise, trust is resolved through the federation API endpoints (`.well-known/openid-federation`). Either path is accepted; what matters is that the issuer validated the attestation end-to-end and returned a successful PAR response.

#### Authorization Request Validation Tests

- **CI_047**: Verifies one-time use and time-based expiration of a `request_uri`. First attempts to reuse a `request_uri` that was already consumed in the shared setup step — the issuer must reject it. Then performs a new PAR, waits for the `request_uri` to expire (using the `expires_in` value), and attempts to use the expired URI — the issuer must also reject it.

- **CI_048**: Tests optional duplicate-request tolerance. Performs a new PAR to get a fresh `request_uri`, then sends two authorization requests with the same URI 2 seconds apart (concurrently via `Promise.all`). Asserts that both calls return the same result (both succeed or both fail). This verifies whether the issuer implements a grace period for near-simultaneous duplicate requests.

- **CI_049**: Verifies PAR–authorization correlation. Checks that the PAR response contained a `request_uri` matching the URN pattern `urn:ietf:params:oauth:request_uri:…`, and that the subsequent authorization step succeeded and returned an authorization `code`. If the issuer had not correctly associated the PAR session with the authorization request, the authorization would have failed.

- **CI_050**: Sends an authorization request without a `request_uri` parameter (empty string). Verifies that the issuer rejects the request, enforcing the PAR-only flow where authorization requests must reference a previously submitted PAR via `request_uri`.

- **CI_059**: Sends an invalid authorization request (e.g., missing `request_uri`) and verifies that the issuer returns an appropriate HTTP 4xx status code (e.g., 400, 401, or 403). This ensures consistent error reporting for authorization requests.

#### Authorization Tests

- **CI_054**: Verifies that the Credential Issuer completed user authentication via PID presentation. The test checks that the authorization step returned an authorization `code`, which is only issued after the issuer successfully validated the PID credential presented by the Wallet Instance via OpenID4VP.

- **CI_055**: Verifies that the issuer triggered the OpenID4VP protocol to request PID presentation from the Wallet. The test checks that the authorization step returned an authorization `code`, which can only be obtained after the wallet completed the OpenID4VP presentation exchange initiated by the issuer.

- **CI_056**: Verifies that the issuer sent the OpenID4VP presentation Request Object JWT to the Wallet Instance. The test checks that `requestObjectJwt` is defined in the authorization step response, confirming that the issuer delivered a signed request for the wallet to parse and respond to.

- **CI_058a**: Reads the `code` field from the authorization callback response and asserts that it is a defined non-empty string. This short-lived authorization code is subsequently exchanged for tokens at the token endpoint.

- **CI_058b**: Reads the `state` parameter from both the authorization callback response and from the original authorization request object. Asserts that the two values are exactly equal, confirming that the issuer echoed back the `state` without modification (CSRF protection per OAuth 2.0 §10.12).

- **CI_058c**: Reads the `iss` parameter from the authorization callback response and compares it to the issuer identifier obtained during the authorization step. Asserts they are equal, confirming the response is bound to the correct issuer (RFC 9207 — Authorization Server Issuer Identification).

#### Token Endpoint Validation Tests

These are negative tests that verify the token endpoint enforces all required validations.

- **CI_060**: Sends a token request with an authorization `code` set to `"unknown-code-123"` — a value that was never issued by the server. Verifies that the issuer rejects the request with `invalid_grant`, confirming it validates the authorization code against its own records.

- **CI_061**: Runs a fresh authorization flow to obtain a valid `code`. Sends two token requests using the same `code` (3 seconds apart). The first request must succeed. The second request must fail. Verifies that authorization codes are single-use only.

- **CI_061a**: Sends a token request with the correct `code` but with a mismatched `code_verifier` (`"wrong-verifier-123"` instead of the PKCE verifier generated during PAR). Verifies that the issuer enforces PKCE by checking the `code_verifier` against the stored `code_challenge` and rejects mismatches.

- **CI_062**: Sends a token request with the correct `code` and `code_verifier` but with a different `redirect_uri` (`"https://wrong.redirect.uri"`). Verifies that the issuer performs byte-for-byte matching of the `redirect_uri` against the value registered during PAR.

- **CI_063**: Creates a DPoP proof JWT for the token endpoint with `method: "GET"` instead of `"POST"`, producing an `htm` claim of `"GET"`. Sends this invalid DPoP proof with an otherwise valid token request. Verifies that the issuer validates the DPoP proof's `htm` claim and rejects the request.

#### Token Request Tests

- **CI_064**: Decodes the Access Token JWT from the token endpoint response and checks two timestamp claims: `exp` must be greater than the current Unix time (token is not yet expired), and `iat` must be less than the current Unix time (token was issued in the past). Confirms the Access Token is valid and immediately usable. With wallet version 1.4 it also requires the Token Response `authorization_details` to carry an entry for the credential configuration under test with `credential_identifiers` (REQUIRED in IT-Wallet 1.4.7 credential-issuance-endpoint.rst); without them the flow still continues with `credential_configuration_id`, so the later checks run.

- **CI_066**: Checks that `token_type` equals `"DPoP"`. Computes the JWK thumbprint of the DPoP public key stored in the token response. For every token returned (Access Token, and Refresh Token if present), decodes the JWT and asserts that the `cnf.jkt` claim matches the computed thumbprint. Confirms each token is cryptographically bound to the DPoP key.

- **CI_094**: Same DPoP binding verification as CI_066, applied specifically to the tokens generated after all validation checks pass. Confirms that both the Access Token and any Refresh Token carry a `cnf.jkt` claim equal to the JWK thumbprint of the DPoP key.

- **CI_095**: Asserts that the `access_token` field is defined and non-empty in the token endpoint response. Confirms that the issuer delivered at least the Access Token to the Wallet Instance after a successful token exchange.

- **CI_101**: Verifies that every token in the token response (Access Token and optional Refresh Token) carries a `cnf.jkt` claim equal to the JWK thumbprint of the same DPoP public key. Confirms that all tokens are bound to the same single key rather than different keys.

#### Nonce Request Tests

- **CI_068**: Calls the nonce endpoint after a successful token exchange and asserts that the response contains a `c_nonce` field that is a defined, non-empty string. The `c_nonce` is the server-issued challenge the Wallet Instance must embed in its credential proof JWT.

- **CI_069**: Validates two properties of the `c_nonce` value: (1) its length must be at least 32 characters, and (2) its Shannon entropy (computed over the character-frequency distribution of the string) must exceed 5 bits. Low entropy would indicate a predictable value that an attacker could guess before it is used.

#### Credential Request Tests

- **CI_014**: Verifies that the issued credential (SD-JWT VC or mdoc) is properly compiled and contains the expected claims. It uses a DCQL query to validate that the credential satisfies the requirements defined in the issuer's metadata for the requested credential type. Not applicable to the PID and the IT-Wallet ID, recognized by the `vct` or mdoc `doctype` the credential configuration declares and the one the issuer issued (as for CI_009, and the PID-only CI_051, CI_117 and CI_136), not by its id. These tests fail when the issued type differs from the declared one, or when a configuration has the PID scope but no PID type; any EUDI PID `vct` (`urn:eudi:pid:*`, `urn:eu.europa.ec.eudi:pid:*`) counts as a PID. The PID's claims alone do not make a configuration a PID, but with them and no PID type or scope the PID tests are not reached. For a PID, CI_117 also requires the exact `vct` `urn:eudi:pid:it:1` or the transitional `urn:it-wallet:pid:1` (credential-data-model-pid.rst). Not reached when the Issuer answers with a `transaction_id`.

- **CI_071**: Sends a credential request whose JWT proof, built and signed by the credential key exactly as in the default step, is missing the `nonce` claim. Verifies that the issuer detects the missing mandatory claim and rejects the request, rather than proceeding with an unauthenticated proof.

- **CI_072**: Constructs a batch credential request where the same proof JWT (with the same JWK) is duplicated in the `proofs.jwt` array. Verifies that the issuer rejects duplicate proof keys in a batch request. This test is skipped if the issuer does not advertise `batch_credential_issuance` in its metadata or if the wallet is configured for spec version 1.0.

- **CI_073**: Sends a credential request whose JWT proof has `typ: "JWT"` in the header instead of the required `"openid4vci-proof+jwt"`. Verifies that the issuer validates the `typ` header and rejects proofs declared with the wrong type.

- **CI_074**: Sends a credential request whose JWT proof is signed with HMAC-SHA256 (`HS256`), a symmetric algorithm. Verifies that the issuer enforces the requirement for asymmetric proof algorithms and rejects symmetric signatures.

- **CI_075**: Sends a credential request whose JWT proof is signed with a fresh random key while the `jwk` header still declares a different public key. The signature cannot verify against the declared JWK. Verifies that the issuer performs cryptographic verification of the proof signature.

- **CI_076**: Sends a credential request whose JWT proof `jwk` header contains the private key `d` parameter (EC private scalar). Verifies that the issuer detects the presence of private key material in a public-key field and rejects the request.

- **CI_077**: Sends a credential request with a proof whose `nonce` claim is set to `"this-nonce-was-never-issued-by-the-server"` — a value the server never generated. Verifies that the issuer checks the nonce against its own issued challenges and rejects unrecognized values.

- **CI_078a**: Advances the system clock 10 minutes into the future before building the credential proof JWT, producing an `iat` claim 10 minutes ahead of the server's current time. Verifies that the issuer rejects proofs with a future `iat` beyond the clock-skew tolerance.

- **CI_078b**: Rewinds the system clock 6 minutes before building the credential proof JWT, producing an `iat` claim 6 minutes in the past (beyond the assumed 5-minute tolerance window). Verifies that the issuer rejects stale proofs.

- **CI_079**: Runs a successful credential request and inspects each issued SD-JWT VC or mdoc-CBOR credential. For IT Wallet 1.4, it requires `status` only when the credential's technical validity period exceeds 24 hours; status is optional for short-lived credentials. Whenever present, it validates `status.status_list` has an integer `idx` and string `uri`. For versions 1.3 and 1.0, it retains the existing required `status.status_list` and `status.status_assertion.credential_hash_alg` validation, respectively. Not reached when the Issuer answers with a `transaction_id`.

- **CI_083a**: Sends a credential request whose JWT proof, correctly signed by the credential key, has `aud` set to the Credential Endpoint instead of the Credential Issuer Identifier. Verifies that the issuer checks the proof audience (OpenID4VCI 1.0 Appendix F.1 and F.4) rather than accepting any of its own URLs.

- **CI_083b**: Same as CI_083a with `aud` set to an unrelated entity (`https://attacker.example.com`). Verifies that the issuer rejects a proof addressed to someone else.

- **CI_084**: Runs a successful credential request and verifies that each issued credential is cryptographically bound to the wallet's key, supporting both SD-JWT VC and mdoc-CBOR formats. For SD-JWT VC, extracts the `cnf.jwk` claim from the JWT payload, computes its JWK thumbprint, and asserts it equals the thumbprint of the wallet's credential key pair. For mdoc-CBOR, extracts the `deviceKeyInfo.deviceKey` COSE_Key from the MSO inside `issuerAuth`, converts it to a JWK, computes its thumbprint, and asserts the same equality. Fails with an explicit error if a credential is neither SD-JWT VC nor mdoc-CBOR. Confirms the credential cannot be used by anyone other than the holder of the matching private key.

- **CI_084a**: Sends a credential request with `credential_configuration_id` set to `"unknown_credential_type_that_does_not_exist_in_issuer_metadata"`. Verifies that the issuer validates the credential type against its metadata and rejects requests for unknown types.

- **CI_118**: For each credential in the response, attempts to parse it first as an SD-JWT VC and, if that fails, as an mdoc-CBOR document. The test passes if at least one credential is successfully parsed as either format, confirming the issuer returns credentials in one of the two formats mandated by the specification.

#### Credential Request DPoP Tests

- **CI_082a**: Sends a credential request with no `DPoP` header at all. Verifies that the issuer requires a DPoP proof for credential endpoint access and rejects requests that omit it entirely.

- **CI_082b**: Sends a credential request with a DPoP proof whose `htm` claim is set to `"GET"` instead of the required `"POST"`. Verifies that the issuer validates the HTTP method claim against the actual request method (RFC 9449 §4.3 check 2).

- **CI_082c**: Sends a credential request with a DPoP proof whose `ath` (access token hash) claim is computed from a different (wrong) access token. Verifies that the issuer revalidates the `ath` claim against the actual access token used in the request (RFC 9449 §4.3 check 8).

- **CI_082d**: Sends a credential request with a DPoP proof that is missing the `ath` claim entirely (simulating reuse of a token-endpoint DPoP proof at the credential endpoint). Verifies that the issuer requires the `ath` claim at the credential endpoint, where token binding is mandatory (RFC 9449 §4.3).

- **CI_082e**: Sends a credential request with a DPoP proof whose `typ` header is set to `"JWT"` instead of the required `"dpop+jwt"`. Verifies that the issuer validates the type header of the DPoP proof (RFC 9449 §4.3 check 4).

- **CI_082f**: Sends a credential request with a DPoP proof that declares `alg: "none"`. Verifies that the issuer rejects unsigned DPoP proofs and enforces the requirement for a proper asymmetric algorithm (RFC 9449 §4.3 check 5).

- **CI_082g**: Sends a credential request with a DPoP proof signed by key A but with key B declared in the `jwk` header, so the signature does not verify against the declared key. Verifies that the issuer cryptographically verifies the DPoP proof signature against the key in the `jwk` header (RFC 9449 §4.3 check 6).

- **CI_082h**: Sends a credential request with a DPoP proof whose `jwk` header contains the private key `d` parameter alongside the public key coordinates. Verifies that the issuer rejects DPoP proofs that expose private key material in the header (RFC 9449 §4.3 check 7).

- **CI_082i**: Sends a credential request with a DPoP proof whose `htu` (HTTP target URI) claim points to a different endpoint than the actual credential endpoint URL. Verifies that the issuer validates `htu` against the current request URI (RFC 9449 §4.3 check 9).

- **CI_082j**: Sends a credential request with a DPoP proof whose `iat` is set 5 minutes in the past, placing it outside the server's freshness window. Verifies that the issuer enforces the DPoP proof freshness requirement and rejects stale proofs (RFC 9449 §4.3 check 11).

- **CI_083**: Sends a credential request where the DPoP proof is signed by a different key than the one bound to the access token (the `cnf.jkt` in the token does not match the DPoP proof's `jwk` thumbprint). Verifies that the issuer checks the DPoP key consistency between the access token binding and the current DPoP proof, refusing with HTTP 400 `invalid_dpop_proof` (the Credential Endpoint error table of credential-issuance-endpoint.rst) or HTTP 401 (RFC 9449, with `invalid_dpop_proof` or `invalid_token`). The 1.4.7 test plan describes CI_083 as the validation of the key proof (OpenID4VCI Appendix F.4); this test checks the DPoP binding, and CI_083a / CI_083b the key proof audience. CI_085 accepts the same answers for a request with an empty DPoP proof.

#### SD-JWT VC Data Model Tests

These tests verify the structural and cryptographic properties of issued SD-JWT VC credentials. Each test decodes the credential returned by a successful issuance flow and asserts conformance with the SD-JWT VC specification. Whether the suite applies is decided from the `format` of the credential configuration under test in the issuer metadata: for `dc+sd-jwt` (`vc+sd-jwt` in 1.0) the credential is issued and every issued credential must parse as an SD-JWT VC, otherwise the check fails; for another format (e.g. `mso_mdoc`) the tests are reported as not applicable and nothing is issued. With no declared format, or a format IT-Wallet does not allow (`dc+sd-jwt` or `mso_mdoc`; `vc+sd-jwt` only in 1.0), CI_008 fails once (`format` is REQUIRED in `credential_configurations_supported`, OpenID4VCI 1.0 §12.2.4) and the data-model tests are reported as not reached. The mdoc-CBOR Data Model Tests decide the same way for `mso_mdoc`. The run records the format the first of the two suites reads for each configuration; when the other suite reads another one (metadata that alternates between formats), its tests fail instead of becoming not applicable.

- **CI_120**: Extracts the `x5c` certificate chain from the JOSE header of each issued SD-JWT credential, reconstructs the issuer public key from the leaf certificate, and calls `jwtVerify` on the issuer-signed JWT portion. Verifies that the credential is cryptographically signed with the issuer's private key and that the signature can be validated against the key embedded in the certificate chain.

- **CI_121**: Extracts the `vct` claim from each SD-JWT VC payload and fetches the type metadata document from `https://<origin of the credential issuer>/.well-known/type-metadata?vct=<vct>` (credential-data-model.rst: `https://{Credential Issuer Domain}/.well-known/type-metadata`, so a path in the Credential Issuer Identifier is not kept). Verifies that the endpoint returns HTTP 200 and that the returned document's `vct` field matches the credential's `vct`. Confirms that the credential references a reachable and consistent type metadata document. When the credential carries `vct#integrity`, verifies it over the document as received (W3C SRI §3.3.5, which 1.4.7 credential-data-model.rst requires): the strongest of `sha256`, `sha384`, `sha512` listed decides and one of its values must match; `md5` or `sha1`, no allowed algorithm, or a mismatch fails. A 404, 401, 403, 405 or 410 makes it not applicable, as for CI_134: the Type Metadata Document is MAY in 1.4.7 credential-data-model.rst, which sets no status for an Issuer that provides none; but such an answer for a credential that carries `vct#integrity`, which binds a Type Metadata Document the Wallet MUST verify, fails, and so does an endpoint that does not answer.

- **CI_122**: Parses the JWT payload of each SD-JWT VC credential using a Zod schema and verifies the presence and correct types of all mandatory claims: `_sd` (non-empty array of digests), `_sd_alg` (string), `exp` (number), `iss` (URL string), `issuing_authority` (string), `issuing_country` (2-character string), and `vct` (string).

- **CI_123**: Reads the `_sd_alg` claim from each SD-JWT VC payload and asserts that it is one of the three supported hash algorithms: `sha-256`, `sha-384`, or `sha-512`. Verifies the issuer uses a recognized algorithm identifier for the selective disclosure digest function.

- **CI_124**: Iterates over all disclosures attached to each SD-JWT credential. For every disclosure that has a named key (i.e. a key–value disclosure, not an array-element disclosure), asserts that the key does not appear as a plain top-level field in the JWT payload. This verifies the correct SD separation between non-disclosed claims (kept in the payload) and selectively-disclosed claims (protected by digest only).

- **CI_125**: For each disclosure attached to an SD-JWT credential, re-computes its hash using the `_sd_alg` algorithm declared in the payload and the `@sd-jwt/core` `digest` function. Asserts that every recomputed hash appears where SD-JWT places it: in the `_sd` array of the payload or of a nested object, in an array as `{"...": digest}` for an array-element disclosure, or inside the value of another disclosure when the parent claim is itself selectively disclosable. Fails, as SD-JWT draft-22 §7.1 rejects them, on: a disclosure no reachable digest refers to, a disclosure included twice, a digest that appears more than once, a wrong element count for where the disclosure is referenced, a disclosed claim named `_sd` or `...`, a claim name that already exists at the level of the `_sd` key (plain or disclosed), and an array element object with a `...` key next to other keys.

- **CI_126**: Recursively walks the entire JWT payload and collects every `_sd` array found at any nesting level. Asserts that at least one `_sd` array is present and that every `_sd` array found — whether at the top level or inside a nested object — is non-empty and contains only non-empty string digests. This verifies §4.2.4 of the SD-JWT specification: every claim at each level of the JSON structure is explicitly marked as either selectively disclosable or not, and as a consequence, the `_sd` claim can legitimately appear multiple times at different levels within the SD-JWT.

- **CI_127**: Verifies structural integrity of array-element digest positioning as required by Section 4.2.4.2 of the SD-JWT specification. For every `{"...": "<digest>"}` placeholder found in any payload array (Pattern B), asserts: (1) the placeholder object has exactly one key (`...`) with no additional keys; (2) the value is a non-empty base64url string; (3) no digest value appears more than once across all placeholders; (4) every array-element disclosure's recomputed digest (2-element `[salt, value]` disclosures, identified by the absence of a claim name) is present as a placeholder at its exact array position. Decoy digests — placeholders with no matching disclosure, permitted by §4.2.5 — are accepted and logged. The test is silently skipped for credentials that use only Pattern A (whole-array disclosures) or contain no array disclosures.

- **CI_128**: Collects all `{"...": "<digest>"}` placeholder entries from payload arrays (Pattern B). For each array-element disclosure (a disclosure without a named key), re-computes its hash and asserts the result matches one of the collected placeholder digests. Skipped (reported as not applicable) when no credential uses Pattern B.

- **CI_129**: Verifies that array-valued disclosures are accessible and well-formed after decoding. For Pattern A (whole-array disclosures), asserts each disclosure's value is a non-empty array. For Pattern B (element-level disclosures), confirms at least one keyless disclosure is present. The test is skipped if the credential contains no array disclosures at all.

- **CI_130**: Splits the raw credential string by `~` and validates the Combined Format for Issuance structure. Asserts: the string contains at least 3 parts (issuer-signed JWT + one or more disclosures + trailing empty segment from the final `~`); the issuer-signed JWT is a valid compact JWS (three base64url parts separated by `.`); each disclosure segment is a non-empty base64url string; and the last segment is empty (confirming the mandatory trailing tilde).

- **CI_131**: Reads the JOSE header of each SD-JWT VC's issuer-signed JWT and checks all mandatory parameters: `typ` must equal `"dc+sd-jwt"`; `alg` must be one of `ES256`, `ES384`, `ES512`, `PS256`, `PS384`, or `PS512`; `kid` must be a non-empty string; and `x5c` must be a non-empty array. Verifies the header is compliant with the SD-JWT VC specification.

- **CI_132**: Reads the JWT payload and verifies all mandatory claims with type constraints: `iss` (non-empty string), `exp` (integer greater than the current Unix timestamp), `vct` (non-empty string), `issuing_authority` (string), `issuing_country` (exactly 2-character string, ISO 3166-1 Alpha-2), `_sd` (non-empty array), `_sd_alg` (string), and `status` (non-null object). More comprehensive than CI_122, this test also validates `exp` is in the future and `issuing_country` length.

- **CI_133**: Reads the `status.status_list` object from each SD-JWT VC payload and asserts that it contains `idx` (a finite integer) and `uri` (a non-empty string). This is a V1.3-only check; the test is skipped when the wallet is configured for spec version V1.0, which uses `status.status_assertion` instead.

- **CI_134**: Fetches the type metadata document at `/.well-known/type-metadata?vct=<vct>` on the credential issuer's origin (as for CI_121) for each issued SD-JWT credential. If the endpoint returns 404, 401, 403, 405 or 410 the test is not applicable: IT-Wallet 1.4.7 credential-data-model.rst says SD-JWT VC credentials "MAY be provided along with a Type Metadata Document". Such an answer fails when the credential carries `vct#integrity`; any other error status, or no answer, fails. If reachable, verifies HTTP 200 and that the `vct` field in the response matches the credential's `vct`. Similar to CI_121 but with an explicit skip path for implementations that do not expose the endpoint.

- **CI_134a**: For each SD-JWT credential, requires the type metadata endpoint to serve the document of the original `vct` (HTTP 200; any other answer fails, since an endpoint that fails for every `vct` would also refuse the uppercased one), then uppercases the `vct` value and queries the endpoint with the modified URI. Verifies that the endpoint either returns a non-200 status (rejecting the unknown type) or returns a document whose `vct` differs from the original. This confirms the endpoint performs case-sensitive matching of `vct` URIs, as required by the SD-JWT VC specification. Not applicable when every `vct` is already all-uppercase or when the endpoint answers 404, 401, 403, 405 or 410 for the original `vct` of every credential (the Issuer provides no Type Metadata, so a refusal of the uppercased one proves nothing), unless a credential carries `vct#integrity`, which fails; fails when the endpoint does not answer.

- **CI_135**: Fetches the type metadata document and validates its structure against the SD-JWT-VC §6.2 schema using Zod. Asserts that `vct` is present (required), and that all optional fields — `name`, `description`, `display`, `claims`, `schema`, `schema_uri` — have the correct types when present. Not applicable when the endpoint returns 404, 401, 403, 405 or 410 (Type Metadata is optional) for every issued credential and none has `vct#integrity`; any other non-200 status, or no answer, fails.

#### Status List Tests

- **CI_175**: Verifies that the Status List endpoint is reachable using the URI extracted from the credential's `status.status_list` claim. Asserts that the endpoint returns an HTTP 2xx response and a non-empty JWT body.

- **CI_176**: Verifies that the `idx` claim in the credential is a non-negative integer that corresponds to a valid entry within the fetched Status List byte array.

- **CI_177**: Verifies that the Status List Token is a cryptographically signed JWT with the `typ` header set to `statuslist+jwt`. It validates the signature against the public key found in the `x5c` header.

- **CI_178**: Verifies that the `bits` parameter in the Status List Token is one of the spec-defined values: 1, 2, 4, or 8.

- **CI_179**: Verifies that the compressed Status List (`lst`) is non-empty and that the resulting byte array is large enough to accommodate the credential's index (`idx`).

- **CI_180**: Verifies that the status value at the credential's `idx` in the Status List is `0x00` (VALID).

- **CI_181**: Verifies that the `lst` field in the Status List Token is correctly compressed using the DEFLATE/ZLIB algorithm and can be successfully decompressed.

- **CI_181a**: Confirms that decompression of the `lst` field produces valid data. (Note: exact compression level is advisory).

- **CI_182**: Explicitly checks that the Status List endpoint is available and returns an HTTP 2xx success status.

- **CI_183**: Verifies that the status value at the credential's `idx` is within the valid range permitted by the configured `bits` value (e.g., 0–1 for 1 bit, 0–255 for 8 bits).

- **CI_184**: Verifies that any additional application-specific state values in the Status List do not exceed the maximum value allowed by the `bits` configuration.

- **CI_185**: Verifies that the Status List Token payload contains all required claims: `iss` (issuer), `sub` (token URI), `iat` (issued-at), and `status_list` (containing `bits` and `lst`).

- **CI_186**: Verifies that the Status List Token's `exp` claim does not exceed `iat + 86400` seconds, enforcing a maximum 24-hour validity for the token.

- **CI_187**: Verifies the internal structure of the `status_list` claim, ensuring `bits` is an integer from the set {1, 2, 4, 8} and `lst` is a non-empty base64url-encoded string.

- **CI_190**: Verifies that the `status.status_list` object within the issued credential contains a valid `idx` (non-negative integer) and a valid `uri` (reachable URL).

- **CI_191**: Verifies that the Status List endpoint returns a response with the `Content-Type: application/statuslist+jwt` header.

- **CI_192**: Verifies that the Status List endpoint response either omits `Content-Encoding` (no HTTP compression) or, if present, includes `gzip`.

---

### Presentation Flow Tests

The presentation flow validates credential presentation conformance according to the [Remote Credential Verifier Test Matrix](https://italia.github.io/eid-wallet-it-docs/releases/1.4.7/en/test-plans-remote-presentation.html). The list below is the test titles of the three presentation spec files, in file order. A presentation run tests one flow (`presentation.flow_type`); RPR-84 needs both, so combine a same-device and a cross-device run with `wct report create <id> <format> --with <id>`.

#### Happy Flow (`happy.presentation.spec.ts`)

- **RPR-01**: Relying Party issues a correct URL using the base url provided within its metadata. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`. Reads the Relying Party's federation metadata: `NOT_REACHED` for an `x509_hash` `client_id` unless `presentation.verifier` is set.
- **RPR-02**: Relying Party issues QR Code successfully.
- **RPR-03**: Relying Party issues the QR-Code containing an URL using the base url provided within its metadata. Reads the Relying Party's federation metadata: `NOT_REACHED` for an `x509_hash` `client_id` unless `presentation.verifier` is set.
- **RPR-05**: Verify QR Code error correction level.
- **RPR-77**: QR Code Generation | QR Code uses the required Q error correction level.
- **RPR-07**: Relying Party accepts Wallet Instance metadata via POST and replies with an updated Request Object.
- **RPR-86**: Privacy Protection | Relying Party validates Wallet Instance metadata without User information.
- **RPR-87**: Request URI POST Method | Wallet Instance metadata is sent as form-encoded POST.
- **RPR-88**: Algorithm Validation | Request Object JWT alg is supported and not none or MAC.
- **RPR-08**: Relying Party issues the Request Object via HTTP GET response.
- **RPR-09**: Relying Party accepts defaults to GET method. Reads the Relying Party's federation metadata: `NOT_REACHED` for an `x509_hash` `client_id` unless `presentation.verifier` is set.
- **RPR-10**: Authorization request parameters match OpenID Credential Verifier metadata. Needs `trust_anchor.verify = true`, otherwise `NOT_CONFIGURED`.
- **RPR-12**: Relying Party receives and validates response with state and nonce values.
- **RPR-13**: Authorization Response is encrypted for one of the Relying Party public keys. Reads the Relying Party's federation metadata: `NOT_REACHED` for an `x509_hash` `client_id` unless `presentation.verifier` is set.
- **RPR-19**: User is redirected correctly, the endpoint works. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-23**: Relying Party supports all credential formats declared in vp_formats_supported metadata. Reads the Relying Party's federation metadata: `NOT_REACHED` for an `x509_hash` `client_id` unless `presentation.verifier` is set.
- **RPR-28**: response_code has sufficient entropy with at least 32 URL-safe characters. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-62**: User Consent | Wallet returns optional claims requested by the Relying Party.
- **RPR-78**: Wallet Attestation request correctly uses standard DCQL query.
- **RPR-79**: claims parameter is not included in DCQL query for Wallet Attestation.
- **RPR-80**: vct_values parameter is correctly required in DCQL query.
- **RPR-81**: Wallet Nonce | Relying Party checks wallet_nonce when present.
- **RPR-82**: Response Types | response_types_supported is set to vp_token when present. Reads the Relying Party's federation metadata: `NOT_REACHED` for an `x509_hash` `client_id` unless `presentation.verifier` is set.
- **RPR-83**: Relying Party correctly provides and handles redirect_uri. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-84a**: Flow Support | Relying Party supports the Same Device Flow. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-84b**: Flow Support | Relying Party supports the Cross Device Flow. Cross Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `same-device`.
- **RPR-85**: Endpoint Security | request_uri is attested in verifier metadata request_uris. Reads the Relying Party's federation metadata: `NOT_REACHED` for an `x509_hash` `client_id` unless `presentation.verifier` is set.
- **RPR-89**: JWT typ parameter is correctly set to oauth-authz-req+jwt.
- **RPR-90**: response_mode parameter is correctly set to direct_post.jwt.
- **RPR-91**: response_type parameter is correctly set to vp_token.
- **RPR-92**: Relying Party sends Authorization Response to correct response_uri endpoint.
- **RPR-93**: nonce parameter has sufficient entropy with at least 32 characters.
- **RPR-101**: Presentation Array | vp_token contains the requested signed presentations.
- **RPR-102**: SD-JWT VP contains a KB-JWT proof.
- **RPR-104**: KB-JWT protected header contains required typ and alg.
- **RPR-105**: KB-JWT payload contains required iat, aud, nonce, and sd_hash.
- **RPR-106**: KB-JWT aud claim equals the Relying Party unique entity identifier.
- **RPR-107**: KB-JWT nonce claim equals the Request Object nonce.
- **RPR-110**: Response Processing | Response URI returns HTTP 200 on successful processing.
- **RPR-95**: Response URI Security | response_uri is attested in verifier metadata response_uris. Reads the Relying Party's federation metadata: `NOT_REACHED` for an `x509_hash` `client_id` unless `presentation.verifier` is set.
- **RPR-112**: Response Code Inclusion | Relying Party includes response code in redirect_uri. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-94**: JWT exp parameter is correctly set and not expired.

#### Authorization Request (`authorization-request.presentation.spec.ts`)

- **RPR-25**: Malformed claims in presentation payload | RP rejects a response whose decrypted payload contains malformed claims.
- **RPR-26**: Malformed claims in presented credentials | RP rejects a response whose credential claims are malformed.
- **RPR-36**: Verify handling of large response payloads.
- **RPR-37**: Response encryption failures | RP rejects a response encrypted with a wrong key.
- **RPR-38**: Invalid signatures | RP rejects a response with tampered JARM integrity.
- **RPR-39**: Invalid nonce values | RP rejects a response containing a nonce mismatch.
- **RPR-49**: Unsupported content types | RP rejects a response posted with an unsupported Content-Type.
- **RPR-52**: Response decryption failures | RP rejects malformed JWE content.
- **RPR-53**: SD-JWT integrity verification failure | RP rejects a response containing a tampered KB-JWT signature.
- **RPR-103**: KB-JWT signature validation using public key | RP rejects a response whose KB-JWT is validly signed by the wrong key.
- **RPR-54**: Relying Party Response | RP returns an error response for response validation failures.
- **RPR-55**: Relying Party Response | RP returns an error response for response processing errors.
- **RPR-60**: Invalid HTTP methods | RP rejects GET request to response_uri.
- **RPR-63**: Response signature failures | RP rejects a response whose JARM ciphertext has been corrupted.
- **RPR-65**: Invalid JWT signatures | RP rejects a response whose JWT integrity is deliberately broken.
- **RPR-66**: Invalid JWT claims | RP rejects a response with invalid claim sets inside the encrypted payload.
- **RPR-67**: Relying Party Response | RP returns an error response for response parsing errors.
- **RPR-68**: Relying Party Response | RP returns an error response for timed-out authorization responses.

#### Response and Redirect URI (`redirect-uri.presentation.spec.ts`)

- **RPR-14**: Error response is sent.
- **RPR-17**: Fake HTTP Cookie | RP rejects a valid response submitted with a forged session cookie.
- **RPR-20**: Invalid redirect_uri handling | RP rejects when wallet follows a redirect to an invalid target.
- **RPR-29**: Invalid response codes | RP gracefully handles invalid response_code in redirect. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-30**: Verify handling of unauthorized access. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-31**: Test handling of invalid session IDs. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-32**: Verify handling of expired sessions. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-33**: Test handling of server errors. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-34**: Verify handling of slow network conditions. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-40**: Relying Party Response | RP rejects malformed authorization responses.
- **RPR-42**: Status Endpoint | RP returns an error response for timed-out sessions. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-43**: Status Endpoint | RP rejects invalid status codes. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-44**: Redirect URI | RP rejects invalid user sessions. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-45**: Redirect URI | RP handles unavailable services with an error response. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-56**: Protected Resource Endpoint | RP denies unauthorized session access. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-57**: Redirect URI | RP returns an error response for invalid redirect parameters. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-58**: Redirect URI | RP returns an error response for redirect failures. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-59**: Same Device Flow | RP handles wallet cancellation with access_denied. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-41**: Missing response parameters | RP rejects a response_uri POST that omits the 'response' parameter.
- **RPR-64**: Response format errors | RP rejects a malformed form payload to response_uri.
- **RPR-69**: Status Endpoint | RP returns an error response for expired sessions. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-70**: Status Endpoint | RP returns an error response for session renewal errors. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-71**: Redirect URI | RP returns an error response for redirect loop errors. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-72**: Redirect URI | RP returns an error response for redirect security errors. Same Device Flow only: `NOT_CONFIGURED` when `presentation.flow_type` is `cross-device`.
- **RPR-98**: Error response content type | RP returns application/json for error responses on response_uri.
- **RPR-99**: Error response parameters | RP includes error and error_description in error responses.
- **RPR-108**: Authorization Error Response handling | RP correctly handles explicit authorization error from wallet.
- **RPR-109**: Authorization Error Response encoding | RP parses authorization errors over application/x-www-form-urlencoded.
- **RPR-114**: Validation error response on response_uri | RP returns correct error structure upon wallet submission failure.
