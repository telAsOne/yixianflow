import { expect, test } from "bun:test";
import { defaultUploadLimits, maxImageUploadBytes, uploadLimitsSchema } from "../src/types/account";

test("platform image upload limit accepts 30 MiB and rejects larger limits", () => {
  expect(defaultUploadLimits.imageMaxBytes).toBe(30 * 1024 * 1024);
  expect(uploadLimitsSchema.safeParse({ ...defaultUploadLimits, imageMaxBytes: maxImageUploadBytes }).success).toBe(true);
  expect(uploadLimitsSchema.safeParse({ ...defaultUploadLimits, imageMaxBytes: maxImageUploadBytes + 1 }).success).toBe(false);
});
