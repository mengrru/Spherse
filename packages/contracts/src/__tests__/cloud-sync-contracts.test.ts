import { describe, expect, it } from "vitest";
import {
  parseCloudCommitResponse,
  parseCloudCreateSpaceResponse,
  parseCloudGetSpaceResponse,
  parseCloudListSpacesResponse,
  parseCloudPresignDownloadResponse,
  parseCloudPresignUploadResponse,
  parseCloudRevisionConflictResponse,
  parseCloudSpaceChangesResponse,
  parseContract,
  schemas,
} from "../index.js";

const SAMPLE_SHA = "a".repeat(64);

describe("cloud-sync contracts", () => {
  const sampleSpace = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "My World",
    role: "owner" as const,
    headRevision: 3,
    storageBytes: 4096,
    activeFileCount: 5,
    createdAt: "2027-01-02T10:00:00Z",
    updatedAt: "2027-01-02T12:00:00Z",
  };

  const sampleQuota = {
    usedBytes: 4096,
    maxUserBytes: 1_073_741_824,
    maxSpaceBytes: 524_288_000,
    maxFileBytes: 20_971_520,
    spaceCount: 1,
    maxSpacesPerUser: 20,
  };

  it("validates list, create, and get space responses", () => {
    const listPayload = { spaces: [sampleSpace], quota: sampleQuota };
    expect(parseCloudListSpacesResponse(listPayload)).toEqual(listPayload);
    expect(parseCloudCreateSpaceResponse({ space: sampleSpace })).toEqual({ space: sampleSpace });
    expect(parseCloudGetSpaceResponse({ space: sampleSpace, quota: sampleQuota })).toEqual({
      space: sampleSpace,
      quota: sampleQuota,
    });

    expect(() =>
      parseCloudListSpacesResponse({
        spaces: [{ ...sampleSpace, role: "admin" }],
        quota: sampleQuota,
      }),
    ).toThrow(/Invalid payload/);
  });

  it("validates changes response with live entries, tombstones, and cursor", () => {
    const payload = {
      headRevision: 4,
      role: "editor" as const,
      resetRequired: false,
      entries: [
        {
          path: "notes/a.md",
          deleted: false,
          sha256: SAMPLE_SHA,
          sizeBytes: 120,
          revision: 3,
          updatedBy: "22222222-2222-4222-8222-222222222222",
          updatedAt: "2027-01-02T11:00:00Z",
        },
        {
          path: "notes/old.md",
          deleted: true,
          sizeBytes: 0,
          revision: 4,
          updatedBy: "22222222-2222-4222-8222-222222222222",
          updatedAt: "2027-01-02T11:05:00Z",
        },
      ],
      hasMore: true,
      nextCursor: "eyJyIjo0LCJwIjoibm90ZXMvb2xkLm1kIn0",
    };
    expect(parseCloudSpaceChangesResponse(payload)).toEqual(payload);
    expect(() =>
      parseCloudSpaceChangesResponse({ ...payload, headRevision: -1 }),
    ).toThrow(/Invalid payload/);
  });

  it("validates presign upload and download responses", () => {
    const uploadPayload = {
      results: [
        { sha256: SAMPLE_SHA, status: "exists" as const },
        {
          sha256: "b".repeat(64),
          status: "upload" as const,
          uploadUrl: "https://acct.r2.cloudflarestorage.com/bucket/k?X-Amz-Signature=deadbeef",
          method: "PUT" as const,
          headers: {
            "Content-Type": "application/octet-stream",
            "x-amz-checksum-sha256": "base64==",
          },
          expiresAt: "2027-01-02T12:10:00Z",
        },
      ],
    };
    expect(parseCloudPresignUploadResponse(uploadPayload)).toEqual(uploadPayload);

    const downloadPayload = {
      urls: {
        [SAMPLE_SHA]: {
          downloadUrl: "https://acct.r2.cloudflarestorage.com/bucket/k?X-Amz-Signature=beef",
          sizeBytes: 120,
          expiresAt: "2027-01-02T12:10:00Z",
        },
      },
    };
    expect(parseCloudPresignDownloadResponse(downloadPayload)).toEqual(downloadPayload);

    expect(() =>
      parseCloudPresignUploadResponse({
        results: [{ sha256: "short", status: "exists" }],
      }),
    ).toThrow(/Invalid payload/);
  });

  it("validates commit request, commit response, and revision conflict response", () => {
    const commitReq = {
      baseRevision: 0,
      idempotencyKey: "idem-1",
      deviceId: "dev-1",
      spaceName: "Renamed Space",
      ops: [
        { op: "upsert" as const, path: "notes/a.md", sha256: SAMPLE_SHA, sizeBytes: 10 },
        { op: "delete" as const, path: "notes/old.md", expectedRevision: 0 },
      ],
    };
    expect(parseContract(schemas.cloudCommitRequest, commitReq)).toEqual(commitReq);

    const commitRes = {
      revision: 1,
      headRevision: 1,
      storageBytes: 10,
      idempotentReplay: false,
    };
    expect(parseCloudCommitResponse(commitRes)).toEqual(commitRes);

    const conflictRes = {
      error: {
        code: "revision_conflict" as const,
        message: "Space revision has advanced; pull changes before committing",
      },
      headRevision: 5,
      conflicts: ["notes/a.md"],
    };
    expect(parseCloudRevisionConflictResponse(conflictRes)).toEqual(conflictRes);
    expect(() =>
      parseCloudRevisionConflictResponse({
        error: { code: "other_error", message: "no" },
        headRevision: 5,
      }),
    ).toThrow(/Invalid payload/);
  });
});
