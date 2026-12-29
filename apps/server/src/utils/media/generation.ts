import { t, translateMessage } from "@/lib/i18n";
import { mkdir, readFile, realpath, stat, unlink } from "@/utils/media/objectFiles";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";
import { mediaProviders, type Provider, type VideoTaskContext, type ImageTaskContext } from "@toonflow/providers";
import { isCatalogModel, resolveVideoParameters } from "@toonflow/providers/media/yixianVideo";
import type { GeneratedMedia, MediaGenerationRequest, MediaModel, MediaReference } from "@toonflow/tools-scaffold/runtime";
import { isMotionTransferModel } from "@toonflow/tool-media-generation/runtime";
import { getSettings } from "@/utils/conf";
import { getMediaProvider, listMediaProviders, loadMediaProviderSource, mediaErrorMessage } from "@/utils/media/provider";
import { lockWorkspaceFiles, resolveWorkspacePath, writeWorkspaceFile } from "@/utils/workspace/files";
import { beginWorkspaceOperation } from "@/utils/workspace/activity";
import { getVideoTask, runVideoTask } from "@/utils/media/videoTasks";
export { getVideoTask, getVideoTaskRequest } from "@/utils/media/videoTasks";
import { runImageTask } from "@/utils/media/imageTasks";
import { preparePlatformReferences, uploadPlatformReferences } from "@/utils/media/upload";
import { objectBlob } from "./objectStorage";
import { requireAccount, getAccount, getApiKey, getBaseUrl, getConfigState, refreshConfig } from "@/utils/account";
import { getManagedConfig } from "@/utils/account/config";
import { detectMimeType } from "@/utils/media/mimeType";
import { uploadVideoContinuationSource, validateVideoContinuation } from "@/utils/media/continuation";
export { getImageTask, getImageTaskRequest } from "@/utils/media/imageTasks";

const maxMediaSize = 100 * 1024 * 1024;
const mediaExtensions: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "image/avif": "avif", "image/bmp": "bmp", "image/tiff": "tiff",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/ogg": "ogv",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/ogg": "ogg", "audio/webm": "webm",
  "audio/flac": "flac", "audio/aac": "aac", "audio/mp4": "m4a", "audio/opus": "opus", "audio/pcm": "pcm",
};

function invalid(message: string): never {
  throw Object.assign(new Error(message), { status: 400 });
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function imageOptions(value: unknown, pattern: RegExp) {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.length <= 64 && item === item.trim() && pattern.test(item)))] : undefined;
}

export async function listMediaModels(): Promise<MediaModel[]> {
  if (!getAccount() || !getConfigState().revision) return [];
  const installedProviders = await listMediaProviders();
  const pricing = getManagedConfig()?.pricing;
  const { limits: uploadLimits, imageTotalMaxBytes } = getConfigState();
  const defaults = getSettings().defaultModels as Record<string, { modelId: string } | null> | undefined;
  const defaultImage = installedProviders.flatMap(provider => provider.models.map(model => ({ providerId: provider.id, ...model })))
    .find(model => model.type === "image" && model.id === "gpt-image-2.6");
  return installedProviders.flatMap(provider => provider.models.flatMap(model => {
    if (model.type !== "image" && model.type !== "video" && model.type !== "audio") return [];
    const builtIn = (mediaProviders as readonly Provider[]).find(item => item.id === provider.id)?.models.find(item => item.id === model.id);
    return [{
      providerId: provider.id, providerLabel: provider.label, modelId: model.id, label: model.label, type: model.type,
      pricing: provider.id === "yixianVideo" ? pricing?.[model.id] : undefined,
      uploadLimits: model.type === "image" ? { ...uploadLimits, requestTotalMaxBytes: imageTotalMaxBytes } : uploadLimits,
      isDefault: model.type === "image" && defaultImage ? provider.id === defaultImage.providerId && model.id === defaultImage.id
        : defaults?.[model.type]?.modelId === model.id,
      mode: model.mode, durationResolutionMap: model.durationResolutionMap, audio: model.audio,
      workflowInputs: model.workflowInputs, requiresReferenceMedia: model.requiresReferenceMedia,
      ...(model.type === "video" ? {
        videoRatios: imageOptions(model.videoRatios, /^[1-9]\d{0,3}:[1-9]\d{0,3}$/),
        referenceImageInput: model.referenceImageInput === "url" ? "url" : undefined,
        referenceAudioInput: model.referenceAudioInput === "url" ? "url" : undefined,
        supportsSeed: model.supportsSeed === true,
        minReferenceImages: typeof model.minReferenceImages === "number" && Number.isInteger(model.minReferenceImages) && model.minReferenceImages > 0 && model.minReferenceImages <= 64 ? model.minReferenceImages : undefined,
        defaultDuration: typeof model.defaultDuration === "number" && Number.isFinite(model.defaultDuration) && model.defaultDuration > 0 ? model.defaultDuration : undefined,
        defaultResolution: typeof model.defaultResolution === "string" ? model.defaultResolution : undefined,
      } : {}),
      taskRecovery: model.taskRecovery === true,
      ...(model.type === "image" ? {
        imageSizes: imageOptions(Array.isArray(model.imageSizes) ? model.imageSizes : builtIn?.imageSizes, /^[^\u0000-\u001f\u007f]+$/),
        imageRatios: imageOptions(Array.isArray(model.imageRatios) ? model.imageRatios : builtIn?.imageRatios, /^[1-9]\d{0,3}:[1-9]\d{0,3}$/),
        defaultImageSize: model.imageSizes?.includes(model.defaultImageSize ?? "") ? model.defaultImageSize : undefined,
        defaultImageRatio: model.imageRatios?.includes(model.defaultImageRatio ?? "") ? model.defaultImageRatio : undefined,
      } : {}),
    } as MediaModel];
  }));
}

async function videoProvider(providerId: string, modelId: string, signal?: AbortSignal) {
  const info = await getMediaProvider(providerId);
  if (!info.models.some(model => model.id === modelId && model.type === "video")) invalid("所选视频模型不存在");
  const configs = record(getSettings().mediaProviderConfigs);
  return loadMediaProviderSource(info.source, record(configs[providerId]), signal);
}

export async function getVideoOptions(providerId: string, modelId: string, signal?: AbortSignal) {
  const provider = await videoProvider(providerId, modelId, signal);
  if (!provider.getVideoOptions) invalid("此供应商没有动态视频选项");
  return provider.getVideoOptions(modelId);
}

export async function getVideoReferences(providerId: string, modelId: string, query: { source: "input" | "output"; offset: number; search: string }, signal?: AbortSignal) {
  const provider = await videoProvider(providerId, modelId, signal);
  if (!provider.getVideoReferences) invalid("此供应商没有面板素材库");
  return provider.getVideoReferences(modelId, query);
}

export async function getVideoReference(providerId: string, modelId: string, source: "input" | "output", path: string, signal: AbortSignal) {
  const provider = await videoProvider(providerId, modelId, signal);
  if (!provider.getVideoReference) invalid("此供应商没有面板素材下载能力");
  const asset = await provider.getVideoReference(modelId, source, path);
  return assetBytes(asset, asset.mediaType, signal);
}

export async function readReference(cwd: string, reference: MediaReference, mediaType: string, signal?: AbortSignal): Promise<Extract<MediaInput, { type: "base64" }>> {
  signal?.throwIfAborted();
  const { path } = await resolveWorkspacePath(cwd, reference.path);
  const info = await stat(path);
  if (!info.isFile() || info.size > maxMediaSize) invalid("参考媒体须为不超过 100 MB 的文件");
  const bytes = await readFile(path, { signal });
  if (!bytes.length || bytes.length > maxMediaSize) invalid("参考媒体为空或超过 100 MB");
  const mimeType = detectMimeType(bytes, reference.mimeType);
  if (!mimeType.startsWith(`${mediaType}/`)) invalid(t`参考媒体类型须为 ${mediaType}`);
  return { type: "base64", data: bytes.toString("base64"), mimeType, name: reference.path };
}

async function downloadAsset(url: string, signal?: AbortSignal) {
  if (!/^https?:\/\//i.test(url)) invalid("生成结果必须使用 HTTP 或 HTTPS 地址");
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(t`下载生成结果失败（HTTP ${response.status}）`);
  if (Number(response.headers.get("content-length")) > maxMediaSize) {
    await response.body?.cancel();
    invalid("生成文件不能超过 100 MB");
  }
  const reader = response.body?.getReader();
  if (!reader) invalid("生成结果为空");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxMediaSize) invalid("生成文件不能超过 100 MB");
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return { bytes: Buffer.concat(chunks, size), mimeType: response.headers.get("content-type") ?? "" };
}

async function assetBytes(asset: MediaAsset, mediaType: "image" | "video" | "audio", signal?: AbortSignal) {
  if (!asset || asset.mediaType !== mediaType) invalid("供应商返回的媒体类型不正确");
  let bytes: Uint8Array;
  let mimeType = asset.mimeType ?? "";
  if (asset.type === "url") {
    const result = await downloadAsset(asset.url, signal);
    bytes = result.bytes;
    const responseMimeType = result.mimeType.split(";")[0].trim().toLowerCase();
    mimeType = responseMimeType && responseMimeType !== "application/octet-stream" ? result.mimeType : mimeType;
  } else if (asset.type === "base64") {
    const data = /^data:([^;,]+);base64,([\s\S]+)$/.exec(asset.data);
    const content = (data?.[2] ?? asset.data).replace(/\s/g, "");
    if (content.length > Math.ceil(maxMediaSize / 3) * 4 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(content) || content.length % 4 === 1) invalid("生成结果的 base64 内容无效或超过 100 MB");
    bytes = Buffer.from(content, "base64");
    mimeType = data?.[1] ?? mimeType;
  } else if (asset.type === "binary" && ArrayBuffer.isView(asset.data) && asset.data.BYTES_PER_ELEMENT === 1) {
    bytes = asset.data;
  } else { return invalid("供应商返回了无效的媒体结果"); }
  if (!bytes.byteLength || bytes.byteLength > maxMediaSize) invalid("生成文件为空或超过 100 MB");
  mimeType = detectMimeType(bytes, mimeType);
  if (!mimeType.startsWith(`${mediaType}/`) || !mediaExtensions[mimeType]) invalid("生成结果不是支持的图片、视频或音频格式");
  return { bytes, mimeType };
}

const activeNodeGenerations = new Set<string>();

export async function generateMedia(
  cwd: string, mediaType: "image" | "video" | "audio", request: MediaGenerationRequest,
  signal?: AbortSignal, videoTask?: VideoTaskContext, imageTask?: ImageTaskContext,
): Promise<GeneratedMedia[]> {
  requireAccount();
  const directory = await realpath(cwd);
  const outputDirectory = request.outputDirectory ?? "assets/generated";
  const output = await resolveWorkspacePath(directory, outputDirectory, true);
  const parts = relative(directory, output.path).replaceAll("\\", "/").split("/");
  const nodePath = parts[0] === "assets" && parts[1] !== "generated" && (parts.length === 2 || parts.length === 3 && parts[2] === "inpaint")
    ? join(directory, "assets", parts[1]!) : undefined;
  const key = !videoTask && !imageTask && nodePath ? process.platform === "win32" ? nodePath.toLowerCase() : nodePath : undefined;
  if (key && activeNodeGenerations.has(key)) throw Object.assign(new Error("此节点已有设备正在生成，请等待完成，未提交新的生成任务"), { status: 409 });
  const releaseOperation = beginWorkspaceOperation(directory);
  if (key) activeNodeGenerations.add(key);
  try {
    if (mediaType === "image" && !imageTask) {
      return await runImageTask(directory, request, { apiKey: getApiKey(), apiUrl: getBaseUrl() },
        (saved, context) => generateMedia(directory, "image", saved, signal, undefined, context),
        error => mediaErrorMessage(error, { apiKey: getApiKey(), apiUrl: getBaseUrl() }) || "图片生成失败", signal, "result");
    }
    return await generateMediaResult(directory, mediaType, request, signal, videoTask, imageTask);
  }
  finally { if (key) activeNodeGenerations.delete(key); releaseOperation(); }
}

async function generateMediaResult(
  directory: string,
  mediaType: "image" | "video" | "audio",
  request: MediaGenerationRequest,
  signal?: AbortSignal,
  videoTask?: VideoTaskContext,
  imageTask?: ImageTaskContext,
): Promise<GeneratedMedia[]> {
  signal?.throwIfAborted();
  const motionTransfer = mediaType === "video" && isMotionTransferModel(request.providerId, request.modelId);
  if (!motionTransfer && !request.prompt.trim() && !(mediaType === "audio" && request.audio)) invalid("请输入生成提示词");
  const savedImages = imageTask ? await imageTask.readResult() : undefined;
  const restoring = videoTask?.requestSaved === true || imageTask?.requestSaved === true || !!savedImages;
  const outputDirectory = request.outputDirectory ?? "assets/generated";
  const catalogRequest = request.providerId === "yixianVideo" && isCatalogModel(request.modelId);
  const previous = catalogRequest && mediaType === "video" && !videoTask && request.operationId
    ? await getVideoTask(directory, outputDirectory) : undefined;
  const accepted = videoTask?.state.taskId || (previous?.operationId === request.operationId && previous?.modelId === request.modelId && previous?.taskId);
  if (!restoring && !accepted) await refreshConfig(false);
  signal?.throwIfAborted();
  const providerInfo = await getMediaProvider(request.providerId);
  const current = providerInfo.models.find(model => model.id === request.modelId && model.type === mediaType);
  // 已经有远端任务 ID 的视频和已落盘的图片只允许恢复原结果。runVideoTask 会再次核对请求和账户。
  const recoverOnly = catalogRequest && ((mediaType === "video" && !!accepted) || (mediaType === "image" && !!savedImages));
  const model: typeof current = current ?? (recoverOnly
    ? { id: request.modelId, type: mediaType, label: request.modelId, taskRecovery: mediaType === "video" } : undefined);
  if (!model) throw Object.assign(new Error("所选媒体模型不存在或类型不匹配，请重新选择"), { status: 400, code: "toonflow.model_unavailable" });
  const configurations = record(getSettings().mediaProviderConfigs);
  const provider = await loadMediaProviderSource(providerInfo.source, record(configurations[providerInfo.id]), signal, undefined, directory, videoTask, imageTask);
  const generate = mediaType === "image" ? provider.generateImage : mediaType === "video" ? provider.generateVideo : provider.generateAudio;
  if (typeof generate !== "function") invalid(t`此供应商不支持${translateMessage({ image: "图片", video: "视频", audio: "音频" }[mediaType])}生成`);
  const rules = Array.isArray(provider.rules) ? provider.rules : [];
  if (rules.some(rule => rule.field === "apiKey") && (typeof provider.config.apiKey !== "string" || !provider.config.apiKey.trim())) invalid("请先在媒体模型设置中配置供应商 API Key");
  if (!videoTask?.requestSaved && !recoverOnly) {
    if (catalogRequest) {
      const catalog = model.catalog;
      if (!catalog) invalid("当前规格已下架，请刷新模型列表");
      if (request.firstFrame || request.lastFrame || request.continuation) invalid("当前规格不支持首尾帧或视频续接");
      const limits = catalog.limits;
      const images = request.images?.length ?? 0;
      const videos = request.videos?.length ?? 0;
      const audios = request.audios?.length ?? 0;
      if (images > limits.max_images || videos > limits.max_videos || audios > limits.max_audios ||
        limits.max_total && images + videos + audios > limits.max_total) invalid("参考素材超过当前规格上限");
      if (catalog.referenceVideo !== (videos > 0)) invalid(catalog.referenceVideo ? "当前规格必须提供参考视频" : "请选择支持视频参考的规格");
      if (limits.audio_requires_visual && audios && !images && !videos) invalid("参考音频需要搭配图片或视频");
      if (limits.prompt_max && Array.from(request.prompt).length > limits.prompt_max || new TextEncoder().encode(request.prompt).length > 64000)
        invalid("提示词超过当前规格上限");
    }
    if (mediaType === "video" && providerInfo.id === "yixianVideo") resolveVideoParameters(model, request.other);
    if (mediaType === "video") validateVideoContinuation(request, model);
    if (mediaType === "video" && typeof model.minReferenceImages === "number" && (request.images?.length ?? 0) + (request.referenceImageUrls?.length ?? 0) + (request.continuation ? 1 : 0) < model.minReferenceImages) invalid(`当前模型至少需要 ${model.minReferenceImages} 张参考图片`);
    if (request.referenceImageUrls?.length && (mediaType !== "video" || model.referenceImageInput !== "url")) invalid("当前模型不支持参考图链接输入");
    if ([request.firstFrame, request.lastFrame].some(frame => frame && "url" in frame) && (mediaType !== "video" || model.referenceImageInput !== "url")) invalid("当前模型不支持首尾帧链接输入");
    if (mediaType === "video" && (request.mode === "startEndRequired" || Array.isArray(model.mode) && model.mode.length === 1 && model.mode[0] === "startEndRequired")) {
      if (!request.firstFrame || !request.lastFrame) invalid("首尾帧模式需要同时提供首帧和尾帧图片");
      if (request.images?.length || request.referenceImageUrls?.length || request.audios?.length || request.videos?.length) invalid("首尾帧模式不支持额外参考图片、音频或视频");
    }
    if (mediaType === "video" && model.referenceImageInput === "url" && (request.images?.length ?? 0) + (request.referenceImageUrls?.length ?? 0) + (request.continuation ? 1 : 0) > 9) invalid("本地参考图、自动末帧与 HTTPS 链接合计最多 9 张");
    if (request.seed !== undefined && (mediaType !== "video" || model.supportsSeed !== true || !Number.isSafeInteger(request.seed) || request.seed < 0)) invalid("当前模型不支持 seed 或 seed 不是非负安全整数");
    if (mediaType === "video" && model.referenceAudioInput === "url") {
      const modes = Array.isArray(model.mode) ? model.mode.filter(Array.isArray) : [];
      const limit = Math.max(0, ...modes.flat().filter((value): value is string => typeof value === "string" && /^audioReference:\d+$/.test(value)).map(value => Number(value.split(":")[1])));
      if ((request.audios?.length ?? 0) > limit) invalid(`当前模型最多支持 ${limit} 段参考音频`);
    }
  }
  if (mediaType === "video" && model.taskRecovery === true && !videoTask) {
    return runVideoTask(directory, request, provider.config,
      (saved, context) => generateMedia(directory, "video", saved, signal, context),
      () => Promise.all((request.images ?? []).map(image => readReference(directory, image, "image", signal))), provider.tool.errorMessage, signal);
  }
  // 恢复使用首次保存的原始请求，不重新读取可能已修改或删除的参考素材。
  let images: MediaInput[] | undefined;
  let audios: MediaInput[] | undefined;
  let videos: MediaInput[] | undefined;
  let firstFrame: MediaInput | undefined;
  let lastFrame: MediaInput | undefined;
  if (!restoring) {
    const source = request.continuation && request.videos?.[request.continuation.videoIndex];
    const frames = [request.firstFrame, request.lastFrame].filter((frame): frame is MediaReference => !!frame && "path" in frame);
    if (request.referenceImageUrls?.length || [request.firstFrame, request.lastFrame].some(frame => frame && "url" in frame)) invalid("UnionAIGC 参考素材须先保存到工作区");
    const references = [
      ...(request.images ?? []).map(item => ({ ...item, mediaType: "image" as const })),
      ...(request.audios ?? []).map(item => ({ ...item, mediaType: "audio" as const })),
      ...(request.videos ?? []).filter((_, index) => index !== request.continuation?.videoIndex).map(item => ({ ...item, mediaType: "video" as const })),
      ...frames.map(item => ({ ...item, mediaType: "image" as const })),
    ];
    if ((mediaType === "video" || mediaType === "audio" && catalogRequest) && model.referenceInput === "platformAsset") {
      const uploaded = await uploadPlatformReferences(directory, references, signal);
      let index = request.images?.length ?? 0;
      images = uploaded.slice(0, index);
      audios = uploaded.slice(index, index += request.audios?.length ?? 0);
      videos = uploaded.slice(index, index += (request.videos?.length ?? 0) - (source ? 1 : 0));
      if (source) videos.splice(request.continuation!.videoIndex, 0, await uploadVideoContinuationSource(directory, source, signal));
      if (request.firstFrame) firstFrame = uploaded[index++];
      if (request.lastFrame) lastFrame = uploaded[index];
    } else if (mediaType === "audio" && catalogRequest) {
      const uploaded = await uploadPlatformReferences(directory, references, signal);
      const imageCount = request.images?.length ?? 0;
      images = uploaded.slice(0, imageCount);
      audios = uploaded.slice(imageCount);
    } else if (mediaType === "image" && catalogRequest) {
      images = await uploadPlatformReferences(directory, references, signal);
    } else if (mediaType === "image") {
      const prepared = await preparePlatformReferences(directory, references, signal, getConfigState().imageTotalMaxBytes);
      images = await Promise.all(prepared.map(async item => ({ type: "file" as const, file: await objectBlob(item.path, { type: item.mimeType, multipart: true }), mimeType: item.mimeType, name: item.name })));
    }
  }
  signal?.throwIfAborted();
  const assets = savedImages ?? (mediaType === "audio"
    ? await provider.generateAudio!({
      model: request.modelId, text: request.text || request.prompt, prompt: request.prompt, images, videos, audios, audio: request.audio,
      voice: request.voice, speed: request.speed, volume: request.volume, pitch: request.pitch, language: request.language, format: request.format, sampleRate: request.sampleRate,
      other: request.other,
    })
    : mediaType === "image"
    ? await provider.generateImage!({ model: request.modelId, prompt: request.prompt, images, ratio: request.ratio, size: request.size })
    : await provider.generateVideo!({
      model: request.modelId, prompt: request.prompt, images,
      videos, audios,
      continuation: request.continuation ? { videoIndex: request.continuation.videoIndex } : undefined,
      firstFrame, lastFrame,
      ratio: request.ratio, resolution: request.resolution, duration: request.duration,
      generateAudio: request.generateAudio, mode: request.mode, seed: request.seed,
      other: request.other, segmentReferences: request.segmentReferences,
    }));
  if (!Array.isArray(assets) || !assets.length) invalid("供应商未返回生成结果");
  if (videoTask && assets.length !== 1) invalid("此任务应生成一条视频");
  if (imageTask && assets.length !== 1) invalid("图片任务返回的数量与渠道约定不符，已保留原任务");
  const imageAssets = imageTask ? assets.map(asset => {
    if (asset.mediaType !== "image" || asset.type !== "url" && asset.type !== "base64") invalid("供应商未返回可保存的图片回执");
    return { ...asset, mediaType: "image" as const };
  }) : undefined;
  if (imageTask && imageAssets && !savedImages) await imageTask.saveResult(imageAssets);
  if (videoTask?.downloaded) {
    if (assets[0] !== videoTask.downloaded) invalid("供应商返回的文件不是本任务下载结果");
    signal?.throwIfAborted();
    const { path, mimeType, mediaType: resultType } = videoTask.downloaded;
    return [{ path, mimeType, mediaType: resultType }];
  }
  const written: string[] = [];
  const result: GeneratedMedia[] = [];
  try {
    for (const [index, asset] of assets.entries()) {
      signal?.throwIfAborted();
      const { bytes, mimeType } = await assetBytes(asset, mediaType, signal);
      signal?.throwIfAborted();
      if (imageTask && imageAssets && asset.type === "url") {
        imageAssets[index] = { type: "base64", data: Buffer.from(bytes).toString("base64"), mimeType, mediaType: "image" };
        await imageTask.saveResult(imageAssets);
      }
      const output = await resolveWorkspacePath(directory, outputDirectory, true);
      const release = lockWorkspaceFiles([output.path]);
      try {
        await mkdir(output.path, { recursive: true });
        const suffix = imageTask && assets.length > 1 ? `_${index + 1}` : "";
        const file = join(outputDirectory, `${mediaType}${videoTask?.id ?? imageTask?.id ?? crypto.randomUUID()}${suffix}.${mediaExtensions[mimeType]}`);
        const { path } = await resolveWorkspacePath(directory, file);
        signal?.throwIfAborted();
        try { await writeWorkspaceFile(path, bytes, true); written.push(path); }
        catch (error) {
          if ((!videoTask && !imageTask) || (error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const existing = await stat(path);
          if (!existing.isFile() || existing.size !== bytes.byteLength) throw new Error("原任务媒体文件已发生变化，请保留文件并检查");
          const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
          if (digest(await readFile(path)) !== digest(bytes)) throw new Error("原任务媒体文件内容不同，未覆盖已有文件");
        }
        result.push({ path: relative(directory, path).replace(/\\/g, "/"), mimeType, mediaType });
      } finally { release(); }
    }
    signal?.throwIfAborted();
    return result;
  } catch (err) {
    // ACT: 只回滚本次创建的文件，保留目录中已有的节点资源。
    if (!videoTask && !imageTask) await Promise.all(written.map(path => unlink(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; })));
    throw err;
  }
}

export { validateReferenceSelection } from "./upload";
