import { z } from "zod";

export type { MediaModel, MediaReference, MediaGenerationRequest, GeneratedMedia, MediaContext } from "@toonflow/tools-scaffold/runtime";

const relativePath = z.string().min(1).max(2048).refine(
  path => !/^[\\/]|[:\u0000-\u001f]/.test(path) && path.split(/[\\/]/).every(part => part && part !== "." && part !== ".."),
  "路径必须是工作区内的相对路径，不能包含空路径段或 ..",
);
const imageReference = z.strictObject({ path: relativePath, mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/i) });
const videoReference = z.strictObject({ path: relativePath, mimeType: z.string().regex(/^video\/[a-z0-9.+-]+$/i) });
const audioReference = z.strictObject({ path: relativePath, mimeType: z.string().regex(/^audio\/[a-z0-9.+-]+$/i) });
const imageUrl = z.url({ protocol: /^https$/ }).max(8192).refine(value => {
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.hash;
  } catch { return false; }
}, "参考图须为不含账号密码或片段的公网 HTTPS 直链");
const frameReference = z.union([imageReference, z.strictObject({ url: imageUrl })]);
const sharedFields = {
  providerId: z.string().regex(/^[a-z][a-zA-Z0-9]{0,95}$/),
  modelId: z.string().trim().min(1).max(256),
  prompt: z.string().trim().min(1).max(100000),
  outputDirectory: relativePath.optional(),
  images: z.array(imageReference).max(64).optional(),
  ratio: z.string().regex(/^[1-9]\d{0,3}:[1-9]\d{0,3}$/).optional(),
};
const referenceMode = z.templateLiteral([z.enum(["image", "video", "audio"]), "Reference:", z.number()])
  .refine(value => /Reference:(?:[1-9]\d?|1\d{2}|2[0-4]\d|25[0-6])$/.test(value), "参考数量必须在 1 到 256 之间");

export const listMediaModelsSchema = z.strictObject({});
export const videoTaskSchema = z.strictObject({ outputDirectory: relativePath.default("assets/generated") });
export const resumeVideoTaskSchema = videoTaskSchema.extend({ operationId: z.uuid() });
export const imageGenerationSchema = z.strictObject({
  ...sharedFields,
  prompt: z.string().min(1).max(100000).refine(value => !!value.trim(), "请输入生成提示词"),
  operationId: z.uuid().optional(),
  size: z.string().trim().min(1).max(64).optional(),
});
export function isMotionTransferModel(providerId: string, modelId: string) {
  return providerId === "yixianVideo" && modelId === "yixian-h3-motion";
}

export const videoGenerationSchema = z.strictObject({
  ...sharedFields,
  referenceImageUrls: z.array(imageUrl).max(9).optional(),
  prompt: z.string().max(100000),
  operationId: z.uuid().optional(),
  videos: z.array(videoReference).max(64).optional(),
  continuation: z.strictObject({ videoIndex: z.number().int().min(0).max(63), matchColor: z.boolean().optional() }).optional(),
  audios: z.array(audioReference).max(64).optional(),
  firstFrame: frameReference.optional(),
  lastFrame: frameReference.optional(),
  resolution: z.string().trim().min(1).max(64).optional(),
  duration: z.number().finite().positive().max(3600).optional(),
  seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  segmentReferences: z.array(z.strictObject({
    images: z.array(z.number().int().min(0).max(35)).max(9),
    audios: z.array(z.number().int().min(0).max(11)).max(3),
  })).length(4).optional(),
  other: z.record(z.string().max(96), z.json()).optional(),
  generateAudio: z.boolean().optional().describe("模型 audio=optional 时设置声音开关；native 为模型原生声音，无独立开关，声音设计写在提示词中；未声明能力时省略"),
  mode: z.union([
    z.enum(["singleImage", "startEndRequired", "endFrameOptional", "startFrameOptional", "text"]),
    z.array(referenceMode).min(1).max(3),
  ]).optional(),
}).superRefine((request, ctx) => {
  const fourParts = request.providerId === "yixianVideo" && request.modelId === "yixian-h3-u10a";
  if (request.segmentReferences && !fourParts) ctx.addIssue({ code: "custom", path: ["segmentReferences"], message: "只有 U10A 支持分段素材" });
  const options = { ...request.other };
  if (fourParts) {
    for (const key of ["prompt_2", "prompt_3", "prompt_4"]) {
      const text = options[key];
      if (typeof text === "string" && text.length <= 20000) delete options[key];
    }
  }
  if (new TextEncoder().encode(JSON.stringify(options)).length > 16384)
    ctx.addIssue({ code: "custom", path: ["other"], message: "供应商参数不能超过 16 KiB" });
}).refine(request => isMotionTransferModel(request.providerId, request.modelId) || !!request.prompt.trim(), {
  message: "请输入生成提示词",
  path: ["prompt"],
});
export const audioGenerationSchema = z.strictObject({
  providerId: sharedFields.providerId,
  modelId: sharedFields.modelId,
  prompt: sharedFields.prompt,
  outputDirectory: sharedFields.outputDirectory,
  images: sharedFields.images,
  audios: z.array(audioReference).max(64).optional(),
  voice: z.string().trim().min(1).max(256).optional(),
  speed: z.number().finite().positive().optional(),
  volume: z.number().finite().optional(),
  pitch: z.number().finite().optional(),
  language: z.string().trim().min(1).max(64).optional(),
  format: z.string().trim().min(1).max(64).optional(),
  sampleRate: z.number().int().positive().optional(),
});
