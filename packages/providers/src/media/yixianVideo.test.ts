import { expect, test } from "bun:test";
import yixianVideo from "./yixianVideo";

test("音频目录提交和轮询使用站点根路径", async () => {
  const calls: string[] = [];
  const context = {
    config: { apiUrl: "https://yixian.lol/v1", apiKey: "test-key" },
    models: [{ id: "media-gen-speech", type: "audio", catalog: { audioOperation: "voice_text", limits: { max_images: 0, max_videos: 0, max_audios: 0, max_total: 0 } } }],
    signal: undefined,
    tool: {
      errorMessage: (value: unknown) => typeof value === "string" ? value : "provider error",
      fetch: async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.endsWith("/media-catalog/audio"))
          return Response.json({ id: "task-1", status: "queued" });
        if (url.endsWith("/media-catalog/audio/task-1"))
          return Response.json({ id: "task-1", status: "SUCCESS", url: "https://yixian.lol/output.wav" });
        if (url === "https://yixian.lol/output.wav")
          return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/wav" } });
        throw new Error(`Unexpected request: ${url}`);
      },
    },
  };

  const assets = await yixianVideo.generateAudio!.call(context as never, {
    model: "media-gen-speech",
    text: "你好",
  });

  expect(calls).toEqual([
    "https://yixian.lol/media-catalog/audio",
    "https://yixian.lol/media-catalog/audio/task-1",
    "https://yixian.lol/output.wav",
  ]);
  expect(assets).toEqual([{ type: "base64", data: "AQID", mimeType: "audio/wav", mediaType: "audio" }]);
});
