/// <reference path="../../types.d.ts" />

const rules = [
  { type: "input", field: "apiKey" as const, title: "API Key", value: "", props: { type: "password", showPassword: true, autocomplete: "off" }, validate: [{ required: true, message: "请登录 UnionAIGC 账户" }] },
  { type: "input", field: "apiUrl" as const, title: "API 地址", value: "https://yixian.lol" },
];

type YixianResponse = {
  success?: boolean;
  id?: string;
  status?: string;
  progress?: number;
  stage?: string;
  continuation?: { color_status?: string; message?: string; original_asset_id?: string };
  error?: unknown;
  message?: string;
  url?: string;
  urls?: string[];
  data?: { asset?: { id?: string; media_type?: string }; id?: string; task_id?: string; status?: string; error?: unknown; url?: string; urls?: string[] };
};
type YixianSnapshot = { base: string; body: { model: string; parameters: Record<string, unknown> } | { model: string; prompt: string; seconds: number; resolution?: string; ratio?: string; images: string[]; videos: string[]; audios: string[] }; continuation?: { request_id: string; source: { asset_id: string } | { task_id: string } } };

export const commonImageRatios = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];
const catalogModelPattern = /^(?:media-gen-[a-z0-9][a-z0-9.-]{2,110}|[A-Z][0-9]{2}-[A-Za-z0-9][A-Za-z0-9.-]{2,110})$/;
export const isCatalogModel = (model: string) => catalogModelPattern.test(model);
const imageSizePixels = new Map([["1K", "1024x1024"], ["2K", "2048x2048"], ["4K", "3840x2160"]]);
const imageSizeLabels = new Map([...imageSizePixels.keys()].flatMap(size => commonImageRatios.map(ratio => [resolveImageSize(size, ratio)!, size] as const)));

export function normalizeMediaModel<T extends ProviderModel>(model: T): T {
  if (model.type === "video" && model.workflowInputs) {
    const inputs = model.workflowInputs;
    const duration = inputs.duration;
    const resolution = inputs.pass2_resolution ?? inputs.resolution;
    const durations = duration?.type === "integer" && duration.min !== undefined && duration.max !== undefined
      ? Array.from({ length: Math.max(0, Math.min(3600, duration.max) - Math.max(1, duration.min) + 1) }, (_, index) => Math.max(1, duration.min!) + index)
      : [...new Set((model.durationResolutionMap ?? []).flatMap(row => row.duration))];
    const resolutions = resolution?.options ?? [...new Set((model.durationResolutionMap ?? []).flatMap(row => row.resolution))];
    const references = ["image", "video", "audio"].flatMap(type => {
      const count = Object.values(inputs).filter(rule => rule.type === type).length;
      return count ? [`${type}Reference:${count}`] : [];
    }) as (`${"image" | "video" | "audio"}Reference:${number}`)[];
    const requiredMedia = model.requiresReferenceMedia || Object.values(inputs).some(rule => ["image", "video", "audio"].includes(rule.type) && rule.required);
    return { ...model, mode: [...(requiredMedia ? [] : ["text"]), ...(references.length ? [references] : [])],
      minReferenceImages: Math.max(model.minReferenceImages ?? 0, Object.values(inputs).filter(rule => rule.type === "image" && rule.required).length),
      durationResolutionMap: [{ duration: durations, resolution: resolutions }],
      defaultDuration: typeof duration?.default === "number" ? duration.default : model.defaultDuration,
      defaultResolution: typeof resolution?.default === "string" ? resolution.default : model.defaultResolution,
      videoRatios: inputs.aspect_ratio?.options ?? model.videoRatios,
      supportsSeed: inputs.seed !== undefined,
      audio: model.id === "yixian-h3-motion" ? model.audio : model.id.startsWith("yixian-h3-") ? "native" : model.audio };
  }
  if (model.type === "video" && model.id === "yixian-h3-motion") {
    const resolutions = [...new Set([...(model.durationResolutionMap ?? []).flatMap(item => item.resolution), model.defaultResolution].filter((value): value is string => !!value))];
    const defaultDuration = model.defaultDuration !== undefined && Number.isSafeInteger(model.defaultDuration) && model.defaultDuration >= 1 && model.defaultDuration <= 60 ? model.defaultDuration : 10;
    return { ...model, label: model.label === model.id ? "YIXIAN H3 动作迁移" : model.label,
      mode: [["imageReference:1", "videoReference:1"]], minReferenceImages: 1,
      defaultDuration, durationResolutionMap: [{ duration: Array.from({ length: 60 }, (_, index) => index + 1), resolution: resolutions }],
      defaultResolution: resolutions.includes(model.defaultResolution ?? "") ? model.defaultResolution : undefined,
      videoRatios: model.videoRatios, audio: false };
  }
  // H3 工作流将解码音轨接入视频输出；旧目录的 false 仅表示没有独立开关。
  if (model.type === "video" && ["yixian-h3-u00n", "yixian-h3-u06", "yixian-h3-u08"].includes(model.id)
    && (model.audio === false || model.audio === undefined)) return { ...model, audio: "native" };
  if (model.type !== "image" || !/^gpt-image-2(?:[.-]|$)/i.test(model.id)) return model;
  const imageSizes = model.imageSizes ? [...new Set(model.imageSizes.map(size => imageSizeLabels.get(size) ?? size))] : undefined;
  return { ...model,
    imageSizes,
    defaultImageSize: model.id === "gpt-image-2.6" && imageSizes?.includes("4K") ? "4K"
      : model.defaultImageSize ? imageSizeLabels.get(model.defaultImageSize) ?? model.defaultImageSize : undefined,
  };
}

export function resolveVideoParameters(model: Pick<ProviderModel, "workflowInputs">, supplied: Record<string, unknown> = {}, partial = false) {
  const inputs = model.workflowInputs ?? {};
  const standard = ["prompt", "duration", "resolution", "pass2_resolution", "aspect_ratio", "seed", "first_frame", "last_frame"];
  const parameters: Record<string, string | number | boolean> = {};
  for (const field of Object.keys(supplied)) {
    if (!inputs[field] || standard.includes(field) || ["image", "video", "audio"].includes(inputs[field]!.type)) throw new Error(`当前模型未开放参数 ${field}`);
  }
  for (const [field, rule] of Object.entries(inputs)) {
    if (standard.includes(field) || ["image", "video", "audio"].includes(rule.type)) continue;
    const value = supplied[field];
    if (value === undefined || value === null || value === "") {
      if (!partial && rule.required && rule.default === undefined) throw new Error(`请填写参数 ${field}`);
      continue;
    }
    if (rule.type === "integer" || rule.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value) || rule.type === "integer" && !Number.isSafeInteger(value)
        || rule.min !== undefined && value < rule.min || rule.max !== undefined && value > rule.max
        || /^duration(?:_\d+)?$/.test(field) && (value < 1 || value > 3600)) throw new Error(`参数 ${field} 超出允许范围`);
    } else if (rule.type === "boolean") {
      if (typeof value !== "boolean") throw new Error(`参数 ${field} 必须为布尔值`);
    } else if (typeof value !== "string" || rule.required && !value.trim() || rule.options && !rule.options.includes(value)
      || rule.min_length !== undefined && value.length < rule.min_length || rule.max_length !== undefined && value.length > rule.max_length) throw new Error(`参数 ${field} 的值无效`);
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") throw new Error(`参数 ${field} 的类型无效`);
    parameters[field] = value;
  }
  return parameters;
}

export function resolveImageSize(size: string | undefined, ratio: string | undefined) {
  if (!size) return size;
  const pixels = imageSizePixels.get(size) ?? size;
  if (!ratio) return pixels;
  const dimensions = /^(\d+)x(\d+)$/.exec(pixels);
  if (!dimensions) return size;
  let [width = 0, height = 0] = ratio.split(":").map(Number);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 || width / height < 1 / 3 || width / height > 3)
    throw new Error("GPT 图片比例须在 1:3～3:1 之间");
  let divisor = width;
  let remainder = height;
  while (remainder) [divisor, remainder] = [remainder, divisor % remainder];
  width /= divisor;
  height /= divisor;
  // ACT: 以档位像素量为预算，保持精确比例并对齐 16 像素；不放大或裁剪返回图片。
  const scale = Math.min(Math.sqrt(Math.min(Number(dimensions[1]) * Number(dimensions[2]), 8294400) / (width * height)), 3840 / Math.max(width, height));
  const unit = Math.floor(scale / 16) * 16;
  width *= unit;
  height *= unit;
  if (width * height < 655360) throw new Error("当前图片尺寸无法满足所选比例，请选择更高分辨率");
  return `${width}x${height}`;
}

async function readBytes(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error(`UnionAIGC 接口返回空正文（HTTP ${response.status}）`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("content-length")) > limit) throw new Error("UnionAIGC 接口响应超过接收上限");
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("UnionAIGC 接口响应超过接收上限");
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks, size);
}

async function apiRequest(context: ProviderContext, url: string, headers: Record<string, string>, init: RequestInit = {}) {
  const response = await context.tool.fetch(url, { ...init, headers: { ...headers, ...init.headers }, signal: AbortSignal.timeout(init.method === "POST" ? 300000 : 30000), redirect: "error", cache: "no-store" });
  const bytes = await readBytes(response, 1024 * 1024);
  let value: YixianResponse;
  try { value = JSON.parse(bytes.toString("utf8")); }
  catch { throw new Error(`UnionAIGC 接口未返回有效 JSON（HTTP ${response.status}），请保留原任务核查`); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("UnionAIGC 接口返回的数据格式无效");
  return { response, value };
}

function responseMessage(context: ProviderContext, response: Response, value: YixianResponse) {
  return context.tool.errorMessage(`UnionAIGC HTTP ${response.status}：${context.tool.errorMessage(value) || "接口未返回有效结果"}`);
}

function modelFor(context: ProviderContext, id: string, type: ModelType) {
  const model = context.models.find(model => model.id === id && model.type === type);
  if (!model) throw new Error("模型不可用，请选择其他模型");
  return normalizeMediaModel(model);
}

function catalogReferenceUrl(input: MediaInput) {
  if (input.type !== "url" || !input.assetId || input.url.length > 4096) throw new Error("请先将参考素材上传到平台");
  const url = new URL(input.url);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("平台素材链接无效");
  return input.url;
}

async function createSnapshot(context: ProviderContext, base: string, headers: Record<string, string>, request: VideoRequest): Promise<YixianSnapshot> {
  const model = modelFor(context, request.model, "video");
  const motionTransfer = request.model === "yixian-h3-motion";
  const u10a = request.model === "yixian-h3-u10a";
  if (request.segmentReferences && !u10a) throw new Error("当前模型不接受分段素材");
  if (u10a && (request.videos?.length || request.continuation || request.firstFrame || request.lastFrame)) throw new Error("U10A 仅支持图片和音频参考");
  if (!motionTransfer && !request.prompt.trim()) throw new Error("请输入生成提示词");
  const images = request.images ?? [];
  const videos = request.videos ?? [];
  const audios = request.audios ?? [];
  if (motionTransfer && (images.length < 1 || videos.length !== 1 || audios.length > 0 || request.continuation || request.firstFrame || request.lastFrame))
    throw new Error("角色迁移需要角色参考图和一个引导视频");
  const imageCount = images.length + (request.continuation ? 1 : 0);
  if (request.continuation && (!Number.isSafeInteger(request.continuation.videoIndex) || request.continuation.videoIndex < 0 || !videos[request.continuation.videoIndex]))
    throw new Error("续接来源必须是已添加的视频参考");
  const count = images.length + videos.length + audios.length;
  const matches = (mode: ImageMode | VideoMode) => {
    if (Array.isArray(mode)) return !request.firstFrame && !request.lastFrame && count > 0
      && [["image", imageCount], ["video", videos.length], ["audio", audios.length]].every(([type, count]) =>
        Number(count) <= Number(mode.find(value => value.startsWith(type + "Reference:"))?.split(":")[1] ?? 0));
    if (mode === "text") return count === 0 && !request.firstFrame && !request.lastFrame;
    if (mode === "singleImage") return images.length === 1 && !videos.length && !audios.length && !request.firstFrame && !request.lastFrame;
    if (mode === "startEndRequired") return count === 0 && !!request.firstFrame && !!request.lastFrame;
    if (mode === "endFrameOptional") return count === 0 && !!request.firstFrame;
    if (mode === "startFrameOptional") return count === 0 && !!request.lastFrame;
    return false;
  };
  const modes = model.mode ?? [];
  if (!modes.some(mode => (request.mode === undefined || JSON.stringify(mode) === JSON.stringify(request.mode)) && matches(mode)))
    throw new Error("参考素材与模型声明的生成模式或数量不匹配");
  if (imageCount < (model.minReferenceImages ?? 0)) throw new Error(`此模型至少需要 ${model.minReferenceImages} 张参考图片`);
  if (request.watermark !== undefined) throw new Error("此模型没有声明这些高级参数");
  const extra = resolveVideoParameters(model, request.other);
  if (model.requiresReferenceMedia && images.length + videos.length === 0) throw new Error("此模型需要图片或视频参考，音频不能替代");
  if (request.model === "yixian-h3-u10b" && (videos.length !== 1 || request.continuation)) throw new Error("U10B 需要一个来源视频，请使用普通视频参考");
  const duration = request.duration ?? model.defaultDuration;
  if (motionTransfer && (!Number.isSafeInteger(duration) || duration! < 1 || duration! > 60)) throw new Error("角色迁移时长须为 1～60 秒");
  const resolution = request.resolution ?? model.defaultResolution;
  const rows = model.durationResolutionMap ?? [];
  if (duration !== undefined && !rows.some(row => row.duration.includes(duration) && (resolution === undefined || row.resolution.includes(resolution))))
    throw new Error("时长或分辨率不在模型声明的范围内");
  if (resolution !== undefined && !rows.some(row => row.resolution.includes(resolution) && (duration === undefined || row.duration.includes(duration))))
    throw new Error("分辨率不在模型声明的范围内");
  if (request.ratio !== undefined && !model.videoRatios?.includes(request.ratio)) throw new Error("画面比例不在模型声明的范围内");
  if (request.seed !== undefined && (!model.supportsSeed || !Number.isSafeInteger(request.seed) || request.seed < 0)) throw new Error("模型不支持此 seed 或 seed 不是非负安全整数");
  if (request.generateAudio !== undefined) {
    if (model.audio === "native" && !request.generateAudio) throw new Error("当前模型原生生成声音，没有独立声音开关；请在提示词中描述声音，静音处理须在生成后执行");
    if (model.audio === undefined) throw new Error("当前模型未声明声音能力，不能用 generateAudio 判断或切换声音");
    if (model.audio === false && request.generateAudio || model.audio === true && !request.generateAudio) throw new Error("声音设置不符合模型声明");
  }
  if (isCatalogModel(request.model)) {
    const catalog = model.catalog;
    if (!catalog || typeof duration !== "number" || !Number.isSafeInteger(duration) || duration <= 0 || duration > 3600)
      throw new Error("当前视频规格不可用，请刷新模型");
    if (request.continuation || request.firstFrame || request.lastFrame || videos.length > catalog.limits.max_videos ||
      catalog.referenceVideo === true && !videos.length)
      throw new Error("视频参考与当前规格不匹配");
    return { base, body: {
      model: request.model, prompt: request.prompt, seconds: duration, resolution: catalog.resolution || undefined,
      ratio: catalog.limits.ratios?.length ? request.ratio : undefined,
      images: images.map(catalogReferenceUrl), videos: videos.map(catalogReferenceUrl), audios: audios.map(catalogReferenceUrl),
    } };
  }
  const parameters: Record<string, unknown> = { ...extra, ...(request.prompt.trim() ? { prompt: request.prompt } : {}) };
  if (u10a) {
    if (!model.workflowInputs || !duration || request.prompt.length > 20000) throw new Error("请刷新 U10A 模型配置并检查第一段提示词和时长");
    const start = Number(extra.start_segment ?? model.workflowInputs.start_segment?.default ?? 1);
    const count = Number(extra.segment_count ?? model.workflowInputs.segment_count?.default ?? -1);
    const last = count === -1 ? 4 : start + count - 1;
    if (!Number.isInteger(start) || !Number.isInteger(last) || start < 1 || last > 4 || last < start) throw new Error("U10A 生成范围必须在第 1 至第 4 段内");
    if (extra.seed_mode === "fixed" && request.seed === undefined) throw new Error("固定种子模式需要填写种子");
    if (typeof extra.project === "string" && !/^[\p{Script=Han}A-Za-z0-9_]+$/u.test(extra.project)) throw new Error("项目名只能包含汉字、字母、数字和下划线");
    for (const [kind, inputs] of [["image", images], ["audio", audios]] as const) {
      const assigned = new Set<number>();
      for (let segment = 0; segment < 4; segment++) {
        // 旧任务按原始扁平顺序恢复。新节点按段内编号交错排列，同一素材只上传一次。
        const indices = request.segmentReferences?.[segment]?.[kind === "image" ? "images" : "audios"]
          ?? inputs.map((_, index) => index).filter(index => index % 4 === segment);
        if (indices.length > (kind === "image" ? 9 : 3) || new Set(indices).size !== indices.length) throw new Error(`第 ${segment + 1} 段参考素材数量或顺序无效`);
        for (const [slot, index] of indices.entries()) {
          const field = `ref_${kind}_${slot * 4 + segment}`;
          const input = inputs[index];
          if (!Number.isSafeInteger(index) || !input || input.type !== "url" || !input.assetId || model.workflowInputs[field]?.type !== kind)
            throw new Error(`第 ${segment + 1} 段素材不可用，请重新选择`);
          parameters[field] = { asset_id: input.assetId };
          assigned.add(index);
        }
      }
      if (assigned.size !== inputs.length) throw new Error("U10A 存在未分配的参考素材");
    }
    for (let segment = 0; segment < 4; segment++) {
      const text = segment === 0 ? request.prompt : extra[`prompt_${segment + 1}`];
      const seconds = segment === 0 ? duration : extra[`duration_${segment + 1}`] ?? model.workflowInputs[`duration_${segment + 1}`]?.default;
      if (typeof text !== "string" || !text.trim() || text.length > 20000 || typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 3 || seconds > 15)
        throw new Error(`第 ${segment + 1} 段需要有效提示词和 3～15 秒时长`);
      if (segment < start - 1 || segment >= last) continue;
      if (parameters[`ref_audio_${segment}`] && !parameters[`ref_image_${segment}`]) throw new Error(`第 ${segment + 1} 段使用音频时须同时选择图片`);
      for (const match of text.matchAll(/<(Picture|Audio|Video)\s+(\d+)>/gi)) {
        const kind = match[1]!.toLowerCase() === "picture" ? "image" : match[1]!.toLowerCase();
        if (!parameters[`ref_${kind}_${(Number(match[2]) - 1) * 4 + segment}`]) throw new Error(`第 ${segment + 1} 段的 ${match[0]} 没有对应素材`);
      }
    }
  }
  if (duration !== undefined) parameters.duration = duration;
  if (resolution !== undefined) parameters[model.workflowInputs?.pass2_resolution ? "pass2_resolution" : "resolution"] = resolution;
  if (request.ratio !== undefined) parameters.aspect_ratio = request.ratio;
  if (request.seed !== undefined) parameters.seed = request.seed;
  if (model.audio === true) parameters.generate_audio = true;
  else if (model.audio === "optional" && request.generateAudio !== undefined) parameters.generate_audio = request.generateAudio;
  for (const [field, input] of [
    ...(u10a ? [] : images.map((input, index) => [`ref_image_${index}`, input] as const)),
    ...videos.map((input, index) => [`ref_video_${index}`, input] as const),
    ...(u10a ? [] : audios.map((input, index) => [`ref_audio_${index}`, input] as const)),
    ["first_frame", request.firstFrame], ["last_frame", request.lastFrame],
  ] as [string, MediaInput | undefined][]) {
    if (!input) continue;
    if (request.continuation?.sourceTaskId && field === `ref_video_${request.continuation.videoIndex}`) continue;
    if (input.type !== "url" || !input.assetId) throw new Error("参考素材尚未上传到 UnionAIGC 平台");
    parameters[field] = { asset_id: input.assetId };
  }
  if (request.continuation) {
    const field = `ref_video_${request.continuation.videoIndex}`;
    const source = request.continuation.sourceTaskId ? { task_id: request.continuation.sourceTaskId } : parameters[field] as { asset_id: string };
    delete parameters[field];
    return { base, body: { model: request.model, parameters }, continuation: { request_id: context.videoTask!.id, source } };
  }
  return { base, body: { model: request.model, parameters } };
}

async function generateImage(this: ProviderContext, request: ImageRequest): Promise<MediaAsset[]> {
  const model = modelFor(this, request.model, "image");
  const images = request.images ?? [];
  const modes = model.mode ?? [];
  if (!request.prompt.trim()) throw new Error("请输入生成提示词");
  if (!modes.some(mode => mode === "text" && images.length === 0 || mode === "singleImage" && images.length === 1
    || mode === "multiReference" && images.length >= Math.max(1, model.minReferenceImages ?? 0))) throw new Error("参考图片不符合模型声明的生成模式");
  const requestedSize = request.size ?? model.defaultImageSize;
  const flexibleSize = /^gpt-image-2(?:[.-]|$)/i.test(request.model);
  const size = requestedSize && flexibleSize ? imageSizeLabels.get(requestedSize) ?? requestedSize : requestedSize;
  const ratio = request.ratio ?? model.defaultImageRatio;
  if (size !== undefined && !model.imageSizes?.includes(size)) throw new Error(`当前模型不支持图片尺寸 ${size}，size 可选：${model.imageSizes?.join("、") || "未声明，请省略 size"}；请按 listMediaModels 或节点 getConfig 返回的能力填写，本次未提交生成`);
  if (ratio !== undefined && !model.imageRatios?.includes(ratio)) throw new Error(`当前模型不支持画面比例 ${ratio}，ratio 可选：${model.imageRatios?.join("、") || "未声明，请省略 ratio"}；本次未提交生成`);
  const n = request.n ?? 1;
  if (!Number.isSafeInteger(n) || n < 1) throw new Error("图片数量无效");
  // ACT: 图片优化与生成沿用宿主的十分钟上限；关闭 Bun 独立 socket 超时，由 signal 统一约束等待。
  if (/^(gemini-|nano-banana)/i.test(request.model)) {
    if (n !== 1) throw new Error("Gemini 每次生成一张图片，请分别确认后生成");
    const content: ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[] = [{ type: "text", text: request.prompt }];
    for (const input of images) {
      if (input.type !== "file") throw new Error("图像参考必须为工作区文件");
      const mimeType = input.mimeType || input.file.type;
      if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) throw new Error("Gemini 参考图须为 PNG、JPEG 或 WebP 图片");
      content.push({ type: "image_url", image_url: { url: `data:${mimeType};base64,${Buffer.from(await input.file.arrayBuffer()).toString("base64")}` } });
    }
    const response = await this.tool.fetch(`${this.config.apiUrl}/v1/chat/completions`, {
      method: "POST", headers: { Authorization: `Bearer ${this.config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: request.model, messages: [{ role: "user", content }],
        extra_body: { google: { image_config: { image_size: size ?? model.imageSizes?.[0], aspect_ratio: ratio ?? model.imageRatios?.[0] } } } }),
      signal: AbortSignal.timeout(10 * 60_000), timeout: false, redirect: "error",
    });
    const result = JSON.parse((await readBytes(response, 150 * 1024 * 1024)).toString("utf8")) as { choices?: { message?: { content?: string } }[]; error?: unknown };
    if (!response.ok) throw new Error(this.tool.errorMessage(result) || `Gemini 图像生成失败（HTTP ${response.status}）`);
    const text = result.choices?.[0]?.message?.content;
    const matches = typeof text === "string" ? [...text.matchAll(/!\[[^\]]*\]\(data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)\)/g)] : [];
    if (!matches.length) throw new Error("Gemini 未返回图片，请检查提示词或平台生成记录后再重试");
    return matches.map(match => ({ type: "base64", data: match[2]!, mimeType: match[1]!, mediaType: "image" }));
  }
  const outputSize = flexibleSize ? resolveImageSize(size, ratio) : size;
  const fields = { model: request.model, prompt: request.prompt, n, ...(outputSize ? { size: outputSize } : {}), ...(ratio ? { aspect_ratio: ratio } : {}) };
  const headers: Record<string, string> = { Authorization: `Bearer ${this.config.apiKey}` };
  let body: RequestInit["body"];
  const catalogImage = isCatalogModel(request.model);
  if (catalogImage) {
    const catalog = model.catalog;
    if (!catalog || n !== 1 || images.length > catalog.limits.max_images) throw new Error("当前图片规格或参考数量不可用");
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({ model: request.model, prompt: request.prompt, n, response_format: "b64_json",
      resolution: catalog.resolution || undefined, ratio: catalog.limits.ratios?.length ? ratio : undefined,
      images: images.map(catalogReferenceUrl) });
  } else if (images.length) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.append(key, String(value));
    for (const input of images) {
      if (input.type !== "file") throw new Error("图像参考必须为工作区文件");
      form.append("image[]", input.file, input.name);
    }
    body = form;
  } else { headers["Content-Type"] = "application/json"; body = JSON.stringify(fields); }
  const response = await this.tool.fetch(`${this.config.apiUrl}/v1/images/${images.length && !catalogImage ? "edits" : "generations"}`, {
    method: "POST", headers, body, signal: AbortSignal.timeout(10 * 60_000), timeout: false, redirect: "error",
  });
  const bytes = await readBytes(response, 150 * 1024 * 1024);
  const result = JSON.parse(bytes.toString("utf8")) as { data?: { url?: string; b64_json?: string }[]; error?: unknown };
  if (!response.ok || !Array.isArray(result.data) || !result.data.length) throw new Error(this.tool.errorMessage(result) || `UnionAIGC 图像生成失败（HTTP ${response.status}）`);
  return result.data.map(item => {
    if (typeof item.b64_json === "string" && item.b64_json) return { type: "base64", data: item.b64_json, mimeType: "image/png", mediaType: "image" };
    if (typeof item.url === "string" && /^https:\/\//.test(item.url)) return { type: "url", url: item.url, mediaType: "image" };
    throw new Error("UnionAIGC 未返回有效图片");
  });
}

async function wait(context: ProviderContext, milliseconds: number) {
  context.signal?.throwIfAborted();
  await context.videoTask!.update({ retryAt: Date.now() + milliseconds });
  if (milliseconds > 60000) throw new Error(`UnionAIGC 接口要求等待 ${Math.ceil(milliseconds / 1000)} 秒，请稍后恢复原任务`);
  await new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(context.signal?.reason); };
    const timer = setTimeout(() => { context.signal?.removeEventListener("abort", abort); resolve(); }, milliseconds);
    context.signal?.addEventListener("abort", abort, { once: true });
    if (context.signal?.aborted) { context.signal.removeEventListener("abort", abort); abort(); }
  });
}

async function generateAudio(this: ProviderContext<ProviderConfig<typeof rules>>, request: AudioRequest): Promise<MediaAsset[]> {
  const model = modelFor(this, request.model, "audio");
  const catalog = model.catalog;
  if (!catalog?.audioOperation) throw new Error("当前音频模型未声明可用的生成操作");
  const images = request.images ?? [];
  const videos = request.videos ?? [];
  const audios = request.audios ?? [];
  const limits = catalog.limits;
  const total = images.length + videos.length + audios.length;
  if (images.length > limits.max_images || videos.length > limits.max_videos ||
    audios.length > limits.max_audios || limits.max_total && total > limits.max_total)
    throw new Error("参考素材超过当前音频规格上限");
  const url = new URL(this.config.apiUrl.trim());
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !["/", "/v1", "/v1/"].includes(url.pathname))
    throw new Error("UnionAIGC API 地址须为 HTTPS 站点根地址或 /v1 地址");
  const apiKey = this.config.apiKey.trim().replace(/^Bearer\s+/i, "").trim();
  if (!apiKey) throw new Error("请登录 UnionAIGC 账户");
  const base = url.origin;
  const headers = { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" };
  const body = {
    model: request.model,
    prompt: request.prompt,
    text: request.text,
    voice: request.voice,
    speed: request.speed,
    volume: request.volume,
    pitch: request.pitch,
    emotion: request.emotion,
    language: request.language,
    normalizeText: request.normalizeText,
    format: request.format,
    sampleRate: request.sampleRate,
    audio: request.audio,
    ...request.other,
    images: images.map(catalogReferenceUrl),
    videos: videos.map(catalogReferenceUrl),
    audios: audios.map(catalogReferenceUrl),
  };
  const response = await this.tool.fetch(base + "/media-catalog/audio", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(130000),
    timeout: false,
    redirect: "error",
  });
  let result = JSON.parse((await readBytes(response, 4 * 1024 * 1024)).toString("utf8")) as YixianResponse;
  const taskId = result.id ?? result.data?.id ?? result.data?.task_id;
  if (!response.ok || !taskId)
    throw new Error(this.tool.errorMessage(result) || "音频任务提交失败（HTTP " + response.status + "）");
  const deadline = Date.now() + 10 * 60 * 1000;
  while (!["SUCCESS", "FAILED", "FAILURE"].includes(result.status ?? result.data?.status ?? "")) {
    this.signal?.throwIfAborted();
    if (Date.now() >= deadline) throw new Error("音频任务仍在运行，请稍后从任务中心查看");
    await new Promise<void>((resolve, reject) => {
      const signal = this.signal;
      const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(signal?.reason); };
      const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, 2500);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
    const query = await this.tool.fetch(base + "/media-catalog/audio/" + encodeURIComponent(taskId), {
      headers,
      signal: this.signal,
      timeout: false,
      redirect: "error",
    });
    result = JSON.parse((await readBytes(query, 4 * 1024 * 1024)).toString("utf8")) as YixianResponse;
    if (!query.ok) throw new Error(this.tool.errorMessage(result) || "音频任务查询失败（HTTP " + query.status + "）");
  }
  if (["FAILED", "FAILURE"].includes(result.status ?? result.data?.status ?? ""))
    throw new Error(this.tool.errorMessage(result) || "音频任务生成失败");
  const outputURL = result.url ?? result.urls?.[0] ?? result.data?.url ?? result.data?.urls?.[0];
  if (!outputURL) throw new Error("音频任务未返回可下载结果");
  const resolved = new URL(outputURL, base);
  if (resolved.protocol !== "https:" || resolved.username || resolved.password) throw new Error("音频结果地址无效");
  const download = await this.tool.fetch(resolved, {
    headers: { Authorization: "Bearer " + apiKey },
    signal: this.signal,
    timeout: false,
    redirect: "error",
  });
  const bytes = await readBytes(download, 150 * 1024 * 1024);
  if (!download.ok || !bytes.length) throw new Error("音频结果下载失败（HTTP " + download.status + "）");
  const responseMimeType = download.headers.get("content-type")?.split(";")[0]?.toLowerCase() || "audio/mpeg";
  const mimeType = responseMimeType === "audio/x-wav" ? "audio/wav" : responseMimeType;
  if (!mimeType.startsWith("audio/")) throw new Error("音频任务返回了非音频文件");
  return [{ type: "base64", data: Buffer.from(bytes).toString("base64"), mimeType, mediaType: "audio" }];
}

export default {
  id: "yixianVideo",
  label: "UnionAIGC",
  version: "2.0.0",
  apiUrl: "https://yixian.lol",
  readme: "模型及能力由 UnionAIGC 平台统一管理。",
  rules,
  models: [],
  generateImage,
  generateAudio,
  async generateVideo(request: VideoRequest): Promise<MediaAsset[]> {
    const task = this.videoTask;
    if (!task) throw new Error("UnionAIGC 视频需要持久化任务支持，请从视频节点或媒体生成工具使用");
    const apiKey = this.config.apiKey.trim().replace(/^Bearer\s+/i, "").trim();
    if (!apiKey) throw new Error("请填写 UnionAIGC API Key");
    const url = new URL(this.config.apiUrl.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !["/", "/v1", "/v1/"].includes(url.pathname)) throw new Error("UnionAIGC API 地址须为 HTTPS 站点根地址或 /v1 地址");
    const base = url.origin;
    const headers = { Authorization: `Bearer ${apiKey}` };
    if (task.state.phase === "failed") throw new Error(task.state.error || "UnionAIGC 原任务已失败，请确认后发起新生成");
    if (task.state.retryAt && task.state.retryAt > Date.now()) await wait(this, task.state.retryAt - Date.now());
    if (!task.state.taskId) {
      const snapshot: YixianSnapshot = task.requestSaved ? JSON.parse(await task.readRequest()) : await createSnapshot(this, base, headers, request);
      if (task.state.phase !== "prepared" && !(snapshot.continuation && task.state.phase === "submitting")) throw new Error("UnionAIGC 提交受理状态尚未确认且没有任务编号，请到视频专栏核查；恢复不会重新提交生成");
      if (snapshot.base !== base) throw new Error("恢复任务须使用原 UnionAIGC API 地址");
      if (!task.requestSaved) await task.saveRequest(JSON.stringify(snapshot));
      // ACT: UnionAIGC 未提供提交幂等查询；提交前持久化状态，回执丢失时停止，避免重复付费生成。
      this.signal?.throwIfAborted();
      await task.update({ phase: "submitting", retryAt: undefined, error: undefined });
      const endpoint = snapshot.continuation ? "/v1/video-continuations" : "/v1/videos";
      const submission = await apiRequest(this, `${base}${endpoint}`, headers, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...snapshot.body, ...snapshot.continuation }) });
      const response = submission.response;
      const value: YixianResponse = snapshot.continuation && submission.value.success === true
        ? { id: submission.value.data?.task_id, status: submission.value.data?.status, error: submission.value.data?.error }
        : submission.value;
      if (snapshot.continuation && value.status === "failed") {
        const error = this.tool.errorMessage(value) || "续接提交失败，请查看原记录";
        await task.update({ phase: "failed", error });
        throw new Error(error);
      }
      if (!response.ok || typeof value.id !== "string" || !value.id.trim() || value.id.length > 2048) {
        const message = responseMessage(this, response, value);
        const rejected = response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status) && !value.id;
        await task.update({ ...(rejected ? { phase: "failed" as const } : {}), error: message });
        throw new Error(message);
      }
      await task.update({ taskId: value.id, phase: "queued", error: undefined });
    }
    const taskUrl = `${base}/v1/videos/${encodeURIComponent(task.state.taskId!)}`;
    const deadline = Date.now() + 60 * 60 * 1000;
    let failures = 0;
    while (task.state.phase !== "downloading") {
      this.signal?.throwIfAborted();
      if (Date.now() >= deadline) throw new Error("UnionAIGC 本地等待已满 60 分钟，请恢复原任务继续查询");
      let result: Awaited<ReturnType<typeof apiRequest>>;
      try { result = await apiRequest(this, taskUrl, headers); }
      catch (error) {
        this.signal?.throwIfAborted();
        if (++failures >= 3) throw error;
        await wait(this, failures * 5000);
        continue;
      }
      const { response, value } = result;
      if (!response.ok) {
        if ([408, 429].includes(response.status) || response.status >= 500) {
          const header = response.headers.get("retry-after");
          const delay = header ? /^\d+(\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now() : 0;
          const milliseconds = Math.max(++failures * 5000, Number.isFinite(delay) ? delay : 0);
          await task.update({ retryAt: Date.now() + milliseconds });
          if (failures < 3) { await wait(this, milliseconds); continue; }
        }
        throw new Error(responseMessage(this, response, value));
      }
      failures = 0;
      if (value.id !== task.state.taskId) throw new Error("UnionAIGC 返回的任务编号不匹配，已保留原任务");
      const colorStatus = value.continuation?.color_status;
      const continuation = colorStatus ? {
        status: colorStatus === "applied" ? "applied" as const : colorStatus === "skipped" ? "skipped" as const : "running" as const,
        message: colorStatus === "applied" || colorStatus === "skipped" ? "视频已完成" : "处理中",
        originalAssetId: value.continuation?.original_asset_id || undefined,
      } : undefined;
      if (value.status === "failed") {
        const error = this.tool.errorMessage(value) || "UnionAIGC 视频生成失败";
        await task.update({ phase: "failed", error, retryAt: undefined });
        throw new Error(error);
      }
      if (value.status === "completed") { await task.update({ phase: "downloading", progress: 100, retryAt: undefined, error: undefined, continuation }); break; }
      if (!["queued", "in_progress"].includes(value.status ?? "")) throw new Error("UnionAIGC 返回未知任务状态，已保留原任务，请稍后恢复查询");
      const progress = typeof value.progress === "number" && Number.isFinite(value.progress) && value.progress >= 0 && value.progress <= 100 ? value.progress : undefined;
      await task.update({ phase: value.stage === "postprocessing" ? "postprocessing" : value.status === "queued" ? "queued" : "in_progress", progress, retryAt: undefined, error: undefined, continuation });
      await wait(this, 5000);
    }
    return [await task.download(`${taskUrl}/content`, headers, "gateway")];
  },
} satisfies ProviderDefinition<typeof rules>;
