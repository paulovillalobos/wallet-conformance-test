import {
  createRefreshTokenChain,
  withTemporaryNotificationBackup,
} from "#/helpers/refresh-token-validation-helpers";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { Config, ReissuanceFlowResponse } from "@/types";

import { createKeys, loadNotificationCredentialResponseBackup } from "@/logic";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

function walletBackupDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "wct-refresh-backup-"));
  temporaryDirectories.push(directory);
  // Stand-ins for the wallet keys that live next to the notification backups.
  writeFileSync(path.join(directory, "wallet_unit_jwks"), "{}");
  writeFileSync(path.join(directory, "wallet_provider_jwks"), "{}");
  return directory;
}

describe("withTemporaryNotificationBackup", () => {
  it("adds the notification backup to the wallet's own backup_storage_path (CI_096)", async () => {
    const backupStoragePath = walletBackupDirectory();
    const { privateKey } = await createKeys();

    const seen = await withTemporaryNotificationBackup(
      backupStoragePath,
      {
        access_token: "invalid-access-token-ci-096",
        dpop_jwk: privateKey,
        refresh_token: "invalid-refresh-token-ci-096",
      },
      async (notificationId) =>
        loadNotificationCredentialResponseBackup(
          backupStoragePath,
          notificationId,
        ).refresh_token,
    );

    expect(seen).toBe("invalid-refresh-token-ci-096");
    expect(readdirSync(backupStoragePath).sort()).toEqual([
      "notifications",
      "wallet_provider_jwks",
      "wallet_unit_jwks",
    ]);
  });

  it("removes the notification backup afterwards, also when the flow throws", async () => {
    const backupStoragePath = walletBackupDirectory();
    const { privateKey } = await createKeys();
    let usedNotificationId = "";

    await expect(
      withTemporaryNotificationBackup(
        backupStoragePath,
        {
          access_token: "a",
          dpop_jwk: privateKey,
          refresh_token: "r",
        },
        async (notificationId) => {
          usedNotificationId = notificationId;
          throw new Error("flow failed");
        },
      ),
    ).rejects.toThrow("flow failed");

    expect(readdirSync(path.join(backupStoragePath, "notifications"))).toEqual(
      [],
    );
    expect(() =>
      loadNotificationCredentialResponseBackup(
        backupStoragePath,
        usedNotificationId,
      ),
    ).toThrow();
  });
});

describe("createRefreshTokenChain", () => {
  it("sends the latest refresh token the Issuer returned in each re-issuance (CI_114, CI_091-093, CI_102)", async () => {
    const backupStoragePath = walletBackupDirectory();
    const dPoPKey = await createKeys();
    const sentRefreshTokens: (string | undefined)[] = [];
    let issued = 0;

    // Issuer that rotates the refresh token on success and rejects when asked to.
    const issuer = (rejects: boolean) => {
      const config = {
        issuance: {},
        wallet: { backup_storage_path: backupStoragePath },
      } as unknown as Config;
      return {
        getConfig: () => config,
        reissuance: async (): Promise<ReissuanceFlowResponse> => {
          const backup = loadNotificationCredentialResponseBackup(
            backupStoragePath,
            config.issuance.notification_id_reissuance ?? "",
          );
          sentRefreshTokens.push(backup.refresh_token);
          if (rejects) {
            return { success: false, tokenResponse: { success: false } };
          }
          return {
            success: true,
            tokenResponse: {
              response: {
                access_token: `at-${++issued}`,
                dPoPKey,
                refresh_token: `rt-${issued}`,
                token_type: "DPoP",
              },
              success: true,
            },
          } as ReissuanceFlowResponse;
        },
      };
    };

    const chain = createRefreshTokenChain({
      access_token: "at-0",
      dpop_jwk: dPoPKey.privateKey,
      refresh_token: "rt-0",
    });

    await chain.reissue(issuer(false));
    await chain.reissue(issuer(true));
    await chain.reissue(issuer(false));
    await chain.reissue(issuer(true));

    expect(sentRefreshTokens).toEqual(["rt-0", "rt-1", "rt-1", "rt-2"]);
    expect(chain.latest().refresh_token).toBe("rt-2");
  });
});
