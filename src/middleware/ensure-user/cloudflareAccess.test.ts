import { errors as joseErrors } from "jose";
import type * as JoseModule from "jose";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/lib/errors";
import { resolveCloudflareAccessContext } from "./cloudflareAccess";

const mocks = vi.hoisted(() => ({
  jwtVerify: vi.fn(),
  createRemoteJWKSet: vi.fn(() => vi.fn()),
  resolveSharedWorkspaceContext: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({
  env: {
    TEAM_DOMAIN: "https://test-team.cloudflareaccess.com",
    POLICY_AUD: "test-policy-audience",
  },
}));
vi.mock("jose", async (importOriginal) => ({
  ...(await importOriginal<typeof JoseModule>()),
  jwtVerify: mocks.jwtVerify,
  createRemoteJWKSet: mocks.createRemoteJWKSet,
}));
vi.mock("./delegated", () => ({
  resolveSharedWorkspaceContext: mocks.resolveSharedWorkspaceContext,
}));

const sentinelEmail = "synthetic-claim@example.invalid";
const sentinelToken = "synthetic-private-access-token";
const sentinelCause = "synthetic-private-cause";
const payload = { email: sentinelEmail, sub: "synthetic-private-user" };

function verificationError(claim: string) {
  const message = `${sentinelEmail} ${sentinelToken}`;
  const error =
    claim === "exp"
      ? new joseErrors.JWTExpired(message, payload, claim, "check_failed")
      : new joseErrors.JWTClaimValidationFailed(
          message,
          payload,
          claim,
          "check_failed",
        );
  return Object.assign(error, {
    cause: new Error(`${sentinelCause} ${sentinelToken}`),
    token: sentinelToken,
    headers: { authorization: sentinelToken },
  });
}

describe("resolveCloudflareAccessContext", () => {
  it.each([
    ["exp", "UNAUTHENTICATED", "JWTExpired", "ERR_JWT_EXPIRED"],
    [
      "aud",
      "AUTH_CONFIG_MISSING",
      "JWTClaimValidationFailed",
      "ERR_JWT_CLAIM_VALIDATION_FAILED",
    ],
    [
      "iss",
      "AUTH_CONFIG_MISSING",
      "JWTClaimValidationFailed",
      "ERR_JWT_CLAIM_VALIDATION_FAILED",
    ],
  ])(
    "logs only safe metadata for a failed %s claim without changing auth classification",
    async (claim, appCode, errorName, errorCode) => {
      mocks.jwtVerify.mockRejectedValueOnce(verificationError(claim));
      const log = vi.spyOn(console, "error").mockImplementation(() => {});

      const resolution = resolveCloudflareAccessContext(
        new Headers({ "cf-access-jwt-assertion": sentinelToken }),
      );
      await expect(resolution).rejects.toBeInstanceOf(AppError);
      await expect(resolution).rejects.toMatchObject({ code: appCode });
      expect(log.mock.calls).toEqual([
        ["cloudflare.access.verification_failed", { errorName, errorCode }],
      ]);
      const logged = JSON.stringify(log.mock.calls);
      for (const sensitive of [
        sentinelEmail,
        sentinelToken,
        sentinelCause,
        payload.sub,
        "payload",
        "cause",
        "headers",
        "message",
        "authorization",
      ]) {
        expect(logged).not.toContain(sensitive);
      }
      expect(mocks.resolveSharedWorkspaceContext).not.toHaveBeenCalled();
    },
  );
});
