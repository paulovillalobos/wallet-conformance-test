import { digest, ES256 } from "@sd-jwt/crypto-nodejs";
import { SDJwtVcInstance } from "@sd-jwt/sd-jwt-vc";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  collectDisclosureDigests,
  findDisclosureDigestProblems,
} from "@/logic/sd-jwt";

describe("collectDisclosureDigests", () => {
  it("returns the digests of the top-level _sd array", () => {
    const payload = { _sd: ["a", "b"], _sd_alg: "sha-256", iss: "x" };

    expect(collectDisclosureDigests(payload)).toMatchObject({
      arrayElements: [],
      objectProperties: ["a", "b"],
    });
  });

  it("returns the digests of a nested object's _sd array", () => {
    const payload = { _sd: ["a"], address: { _sd: ["b", "c"] } };

    expect(collectDisclosureDigests(payload).objectProperties).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("keeps array-element digests written as {'...': digest} apart from _sd digests", () => {
    const payload = {
      _sd: ["a"],
      nationalities: [{ "...": "b" }, "IT", { "...": "c" }],
    };

    expect(collectDisclosureDigests(payload)).toMatchObject({
      arrayElements: ["b", "c"],
      objectProperties: ["a"],
    });
  });

  it("collects digests from a disclosure value into the same sets", () => {
    const found = collectDisclosureDigests({ _sd: ["a"] });
    // the value of a disclosed array claim whose elements are disclosures too
    collectDisclosureDigests([{ "...": "b" }, { "...": "c" }], found);

    expect(found).toMatchObject({
      arrayElements: ["b", "c"],
      objectProperties: ["a"],
    });
  });

  it("ignores values that are not digests", () => {
    const payload = { _sd: ["a", 1, null], list: [{ "...": 2 }, { x: 1 }] };

    expect(collectDisclosureDigests(payload)).toMatchObject({
      arrayElements: [],
      objectProperties: ["a"],
    });
  });
});

/** A disclosure as CI_125 passes it: digest of the base64url encoding. */
function disclosure(elements: unknown[]) {
  const encoded = Buffer.from(JSON.stringify(elements)).toString("base64url");
  return {
    digest: createHash("sha256").update(encoded).digest("base64url"),
    encoded,
    value: elements[elements.length - 1],
  };
}

describe("findDisclosureDigestProblems (SD-JWT draft-22 §7.1)", () => {
  const givenName = disclosure(["salt-1", "given_name", "Mario"]);
  const nationality = disclosure(["salt-2", "IT"]);

  it("accepts object and array-element disclosures in their own places", () => {
    const payload = {
      _sd: [givenName.digest],
      nationalities: [{ "...": nationality.digest }],
    };

    expect(
      findDisclosureDigestProblems(payload, [givenName, nationality]),
    ).toEqual([]);
  });

  it("rejects a two-element disclosure referenced from an _sd array", () => {
    const payload = { _sd: [nationality.digest] };

    expect(findDisclosureDigestProblems(payload, [nationality])).toEqual([
      expect.stringContaining("has 2 elements, not 3"),
    ]);
  });

  it("rejects a three-element disclosure referenced from an array element", () => {
    const payload = { nationalities: [{ "...": givenName.digest }] };

    expect(findDisclosureDigestProblems(payload, [givenName])).toEqual([
      expect.stringContaining("has 3 elements, not 2"),
    ]);
  });

  it("rejects a digest that appears more than once", () => {
    const payload = {
      _sd: [givenName.digest],
      address: { _sd: [givenName.digest] },
    };

    expect(findDisclosureDigestProblems(payload, [givenName])).toEqual([
      expect.stringContaining("appears more than once"),
    ]);
  });

  it("rejects a disclosure no digest refers to", () => {
    expect(findDisclosureDigestProblems({ _sd: [] }, [givenName])).toEqual([
      expect.stringContaining("is not referenced by any digest"),
    ]);
  });

  it("does not count digests inside a disclosure nothing refers to", () => {
    // orphan's value refers to givenName, but no digest refers to orphan
    const orphan = disclosure([
      "salt-3",
      "address",
      { _sd: [givenName.digest] },
    ]);

    expect(
      findDisclosureDigestProblems({ _sd: [] }, [orphan, givenName]),
    ).toEqual([
      expect.stringContaining(`disclosure ${orphan.digest} is not referenced`),
      expect.stringContaining(
        `disclosure ${givenName.digest} is not referenced`,
      ),
    ]);
  });

  it("follows digests through nested disclosures", () => {
    const address = disclosure([
      "salt-4",
      "address",
      { _sd: [givenName.digest] },
    ]);

    expect(
      findDisclosureDigestProblems({ _sd: [address.digest] }, [
        address,
        givenName,
      ]),
    ).toEqual([]);
  });

  it("rejects a disclosure of the reserved claim names _sd and ...", () => {
    const sd = disclosure(["salt-5", "_sd", ["x"]]);
    const dots = disclosure(["salt-6", "...", "x"]);

    expect(
      findDisclosureDigestProblems({ _sd: [sd.digest, dots.digest] }, [
        sd,
        dots,
      ]),
    ).toEqual([
      expect.stringContaining("reserved claim name _sd"),
      expect.stringContaining("reserved claim name ..."),
    ]);
  });

  it("rejects a claim both disclosed and plain, or disclosed twice, at one level", () => {
    const again = disclosure(["salt-7", "given_name", "Luigi"]);

    expect(
      findDisclosureDigestProblems(
        { _sd: [givenName.digest], given_name: "Mario" },
        [givenName],
      ),
    ).toEqual([
      expect.stringContaining("claim given_name appears more than once"),
    ]);
    expect(
      findDisclosureDigestProblems({ _sd: [givenName.digest, again.digest] }, [
        givenName,
        again,
      ]),
    ).toEqual([
      expect.stringContaining("claim given_name appears more than once"),
    ]);
  });

  it("rejects the same disclosure included twice", () => {
    expect(
      findDisclosureDigestProblems({ _sd: [givenName.digest] }, [
        givenName,
        givenName,
      ]),
    ).toEqual([expect.stringContaining("is included more than once")]);
  });

  it("does not take {'...': digest} with other keys for an array element digest", () => {
    const payload = {
      nationalities: [{ "...": nationality.digest, note: "x" }],
    };

    expect(findDisclosureDigestProblems(payload, [nationality])).toEqual([
      expect.stringContaining('have a "..." key next to other keys'),
      expect.stringContaining("is not referenced by any digest"),
    ]);
  });

  it("accepts an SD-JWT VC issued with nested and array-element disclosures", async () => {
    const { privateKey } = await ES256.generateKeyPair();
    const sdjwt = new SDJwtVcInstance({
      hashAlg: "sha-256",
      hasher: digest,
      saltGenerator: () => crypto.randomUUID(),
      signAlg: ES256.alg,
      signer: await ES256.getSigner(privateKey),
    });
    const compact = await sdjwt.issue(
      {
        iss: "https://issuer.example.com",
        nationalities: ["IT", "FR"],
        place_of_birth: { country: "IT", locality: "Roma" },
        vct: "https://issuer.example.com/vct/pid",
      },
      {
        _sd: ["nationalities", "place_of_birth"],
        nationalities: { _sd: [0, 1] },
        place_of_birth: { _sd: ["country", "locality"] },
      },
    );

    // Same steps as CI_125
    const decoded = await sdjwt.decode(compact);
    const payload = decoded.jwt?.payload as Record<string, unknown>;
    const disclosures = await Promise.all(
      (decoded.disclosures ?? []).map(async (disc) => ({
        digest: await disc.digest({ alg: "sha-256", hasher: digest }),
        encoded: disc.encode(),
        value: disc.value,
      })),
    );

    expect(disclosures).toHaveLength(6);
    expect(findDisclosureDigestProblems(payload, disclosures)).toEqual([]);
  });
});
