import { expect, test } from "bun:test";
import { fitReviewImageToUploadLimit } from "../src/utils/media/upload";

const MiB = 1024 * 1024;

test("review PNG resizing retries smaller dimensions when its first output exceeds the upload limit", async () => {
  const attempts: Array<{ width: number; height: number }> = [];
  const result = await fitReviewImageToUploadLimit(12000, 8000, 32 * MiB, 30 * MiB, async (width, height, attempt) => {
    attempts.push({ width, height });
    return { width, height, size: attempt === 0 ? 34 * MiB : 24 * MiB };
  });

  expect(attempts).toHaveLength(2);
  expect(attempts[1].width * attempts[1].height).toBeLessThan(attempts[0].width * attempts[0].height);
  expect(result.size).toBeLessThanOrEqual(30 * MiB);
});

test("review image resizing stops after bounded attempts when the output cannot fit", async () => {
  let attempts = 0;
  await expect(fitReviewImageToUploadLimit(12000, 8000, 32 * MiB, 30 * MiB, async (width, height) => {
    attempts++;
    return { width, height, size: 31 * MiB };
  })).rejects.toThrow("Review image cannot be reduced below the platform upload limit");
  expect(attempts).toBe(10);
});
