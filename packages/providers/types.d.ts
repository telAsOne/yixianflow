/// <reference types="bun" />

type ModelType = "text" | "image" | "video" | "audio";

type ImageMode = "text" | "singleImage" | "multiReference";
type VideoMode =
  | "singleImage"
  | "startEndRequired"
  | "endFrameOptional"
  | "startFrameOptional"
  | "text"
  | (`${"video" | "image" | "audio"}Reference:${number}`)[];

interface ProviderModel {
  catalog?: {
    audioOperation?: string;
    billingUnit: "per_second" | "per_request" | "per_image" | "per_10k_characters";
    /** 未声明时保持缺省，不推断输出分辨率。 */
    resolution?: string;
    /** 仅表示是否必须提供参考视频；是否支持视频参考由 limits.max_videos 表示。 */
    referenceVideo?: boolean;
    limits: { max_images: number; max_videos: number; max_audios: number; max_total?: number; prompt_max?: number; ratios?: string[]; audio_requires_visual?: boolean };
  };
  id: string;
  label: string;
  type: ModelType;
  think?: boolean;
  defaultThinkingLevel?: "off" | "low" | "medium" | "high";
  mode?: (ImageMode | VideoMode)[];
  associationSkills?: string;
  /** native 由模型原生合成声音，不发送独立的 generate_audio 开关。 */
  audio?: "optional" | "native" | boolean;
  imageSizes?: string[];
  imageRatios?: string[];
  defaultImageSize?: string;
  defaultImageRatio?: string;
  videoRatios?: string[];
  /** 图片和首尾帧须使用公网链接，本地图片由宿主上传。 */
  referenceImageInput?: "url";
  referenceInput?: "platformAsset";
  /** 参考音频须由宿主上传为公网链接。 */
  referenceAudioInput?: "url";
  supportsSeed?: boolean;
  minReferenceImages?: number;
  defaultDuration?: number;
  defaultResolution?: string;
  durationResolutionMap?: { duration: number[]; resolution: string[] }[];
  workflowInputs?: Record<string, { type: string; required: boolean; default?: unknown; min?: number; max?: number; min_length?: number; max_length?: number; options?: string[]; option_labels?: Record<string, string> }>;
  requiresReferenceMedia?: boolean;
  /** 此模型必须使用宿主的持久化操作记录。 */
  taskRecovery?: boolean;
  voices?: { title: string; voice: string }[];
}

interface ProviderFormRule {
  field: string;
  value: unknown;
}

type ProviderConfig<TRules extends readonly ProviderFormRule[]> = {
  [TRule in TRules[number] as TRule["field"]]: TRule["value"];
};

interface ProviderContext<TConfig = Record<string, unknown>> {
  config: TConfig;
  models: ProviderModel[];
  signal?: AbortSignal;
  /** 宿主直接注入工具，供应商无需 import；FFmpeg 为按需安装的插件能力。 */
  tool: ProviderTools;
  videoTask?: ProviderVideoTask;
  imageTask?: ProviderImageTask;
}

interface ProviderImageTaskState {
  phase: "prepared" | "submitting" | "accepted" | "queued" | "processing" | "reconciling" | "settling" | "downloading" | "failed" | "expired";
  taskId?: string;
  pollUrl?: string;
  submissions?: number;
  error?: string;
  retryAt?: number;
}

type ImageTaskAsset = (Extract<MediaInput, { type: "base64" | "url" }>) & { mediaType: "image" };
interface ProviderImageTask {
  readonly id: string;
  readonly state: ProviderImageTaskState;
  readonly requestSaved: boolean;
  readRequest(): Promise<{ endpoint: string; body: string }>;
  saveRequest(request: { endpoint: string; body: string }): Promise<void>;
  update(state: Partial<ProviderImageTaskState>): Promise<void>;
  readResult(): Promise<ImageTaskAsset[] | undefined>;
  saveResult(assets: ImageTaskAsset[]): Promise<void>;
}

interface ProviderVideoTaskState {
  phase: "prepared" | "submitting" | "queued" | "in_progress" | "downloading" | "postprocessing" | "failed";
  taskId?: string;
  progress?: number;
  error?: string;
  retryAt?: number;
  continuation?: { status: "running" | "applied" | "skipped"; message?: string; originalAssetId?: string };
}

type VideoDownloadSource = "original" | "publicCdn" | "gateway" | "publicHttpCdn";

interface ProviderVideoTask {
  readonly id: string;
  readonly idHash: string;
  readonly state: ProviderVideoTaskState;
  readonly requestSaved: boolean;
  readonly downloaded?: DownloadedVideoAsset;
  readRequest(): Promise<string>;
  saveRequest(body: string): Promise<void>;
  /** 仅在未受理请求的素材引用失效时，重新读取原任务的参考图片。 */
  readReferenceImages(): Promise<MediaInput[]>;
  update(state: Partial<ProviderVideoTaskState>): Promise<void>;
  /** 下载原始 MP4，保存断点并校验完整性；凭据只用于当前请求，不持久化。 */
  download(url: string, headers: Record<string, string>, source?: VideoDownloadSource): Promise<DownloadedVideoAsset>;
}

interface MediaRequest {
  model: string;
  /** 仅放供应商专属参数；公共字段的映射与支持范围由供应商校验。 */
  other?: Record<string, unknown>;
}

/** 抽象层的媒体来源；供应商负责转换为平台需要的 URL、文件或字节。 */
type MediaInput =
  | { type: "url"; url: string; mimeType?: string; name?: string; assetId?: string }
  | { type: "file"; file: Blob; mimeType: string; name: string }
  | { type: "base64"; data: string; mimeType: string; name?: string }
  | { type: "binary"; data: Uint8Array; mimeType: string; name?: string };

type MediaInputReference = MediaInput & { assetId?: string };

/** 仅由宿主持久化下载签发，生成流程核对对象身份后接收，不接受供应商自行指定文件。 */
type DownloadedVideoAsset = { type: "file"; path: string; mimeType: "video/mp4"; mediaType: "video" };
type MediaAsset = (MediaInput & { mediaType: "image" | "video" | "audio" }) | DownloadedVideoAsset;

type MediaImageInfo = { width: number; height: number; format: string };
type MediaImageResizeOptions = { width?: number; height?: number; format?: "jpeg" | "png" | "webp"; quality?: number };

interface AudioConvertOptions {
  format: "wav" | "mp3";
  /** 裁剪起点，单位秒，含边界；缺省为 0。 */
  startSeconds?: number;
  /** 裁剪终点，单位秒，不含边界；缺省为音频末尾。 */
  endSeconds?: number;
  /** 目标采样率；缺省保持原采样率。 */
  sampleRate?: number;
  /** mp3 比特率，单位 kbps；缺省 128，仅 format 为 mp3 时生效。 */
  bitrateKbps?: number;
}

/** 缺少可用 FFmpeg 时抛出；由宿主前端询问下载安装，供应商应继续向上抛出。 */
interface FfmpegRequiredError extends Error {
  name: "FfmpegRequiredError";
  code: "FFMPEG_REQUIRED";
  status: 424;
}

interface ProviderTools {
  fetch: typeof globalThis.fetch;
  /** 提取供应商错误正文中的可读原因，并隐藏配置中的密钥和 URL 查询参数。 */
  errorMessage(value: unknown): string;
  hash: typeof Bun.hash;
  sha256(value: string | Uint8Array): string;
  /** 按供应商、地址和密钥隔离并串行处理素材缓存，防止多个节点重复上传。 */
  withReferenceCache<T>(action: (cache: ProviderReferenceCache) => Promise<T>): Promise<T>;
  image: typeof Bun.Image;
  /** 公共图片基础处理工具；供应商可在 processMedia 中按自身模型能力使用。 */
  media: {
    inspectImage(input: MediaInput): Promise<MediaImageInfo>;
    resizeImage(input: MediaInput, options: MediaImageResizeOptions): Promise<MediaInput>;
  };
  /**
   * 音频裁剪转码；仅接受 WAV 格式的内存字节并返回处理后的内存字节，不支持文件路径、URL 或其他压缩格式输入。
   */
  audio: {
    convert(input: Uint8Array, options: AudioConvertOptions): Promise<{ data: Uint8Array; mimeType: string }>;
  };
  /**
   * 获取绑定当前工作区的原生 @renmu/fluent-ffmpeg 工厂，沿用链式调用、事件、流和 ffprobe 回调。
   * 仅显式文件路径经过工作区边界检查；原始参数、滤镜及清单中的间接 I/O 不是沙箱。
   * 宿主始终注入此入口，调用时检查 FFmpeg/FFprobe；没有工作目录的调试上下文不能使用。
   * 缺失时抛出 FfmpegRequiredError，并通知在线前端询问下载；不会后台自动安装。
   * 安装后由用户重新发起操作，供应商不要捕获此错误后自动重试完整生成请求。
   * 输出覆盖行为沿用原生库；调用方负责文件命名、处理 end/error 及通过 command.kill 取消运行。
   * @throws {FfmpegRequiredError} 未安装或当前设置未找到可用的 FFmpeg。
   * @example const ffmpeg = await this.tool.ffmpeg(); const command = ffmpeg("assets/input.mp4").videoCodec("libx264");
   */
  ffmpeg(): Promise<import("@toonflow/ffmpeg/types").FfmpegFactory>;
}

interface ProviderReferenceCacheEntry {
  ref?: string;
  expiresAt: number;
  source?: string;
  fallbackReason?: string;
}

interface ProviderReferenceCache {
  get(sha256: string): Promise<ProviderReferenceCacheEntry | undefined>;
  set(sha256: string, entry: ProviderReferenceCacheEntry): Promise<void>;
  remove(sha256: string): Promise<void>;
}

interface ImageRequest extends MediaRequest {
  prompt: string;
  /** 参考图。 */
  images?: MediaInput[];
  mask?: MediaInput;
  /** 生成数量。 */
  n?: number;
  /** 画面宽高比，如 16:9。 */
  ratio?: string;
  /** 输出尺寸，如 1K、2K、4K 或 1024x1024；具体格式由供应商转换。 */
  size?: string;
  /** 画质档位，如 low、medium、high，由供应商映射。 */
  quality?: string;
  /** 输出编码格式，如 png、jpeg、webp。 */
  outputFormat?: string;
}

interface VideoRequest extends MediaRequest {
  segmentReferences?: { images: number[]; audios: number[] }[];
  prompt: string;
  /** 由平台服务端准备续接素材，索引指向 videos 中的来源。 */
  continuation?: { videoIndex: number; sourceTaskId?: string };
  seed?: number;
  /** 当前生成模式；参考模式数组声明各类参考媒体数量上限。 */
  mode?: VideoMode;
  /** 参考图；首尾帧通过 firstFrame、lastFrame 单独传入。 */
  images?: MediaInput[];
  videos?: MediaInput[];
  audios?: MediaInput[];
  firstFrame?: MediaInput;
  lastFrame?: MediaInput;
  /** 输出时长，单位秒；支持范围由供应商按模型校验。 */
  duration?: number;
  /** 画面宽高比，如 16:9。 */
  ratio?: string;
  /** 分辨率档位，如 720p、1080p。 */
  resolution?: string;
  generateAudio?: boolean;
  watermark?: boolean;
}

/** 基础音频生成参数；text、prompt 至少提供一项，非空校验与模型能力检查由供应商负责。 */
type AudioRequest = MediaRequest & {
  /** 待朗读的文本，用于文本转语音。 */
  text?: string;
  /** 音频创作或语音风格提示词，可与待朗读的 text 分开传入。 */
  prompt?: string;
  /** 参考音频，可附带该段音频的准确转写文本；上传或复刻流程由供应商处理。 */
  audios?: (MediaInputReference & { text?: string })[];
  videos?: MediaInput[];
  /** 音频创作参考图；数量以及能否与参考音频同传，由供应商按模型校验。 */
  images?: MediaInputReference[];
  /** 系统或已复刻的音色标识，由供应商映射到平台的音色参数。 */
  voice?: string;
  /** 语速倍率，1 为正常语速；供应商负责转换平台的语速刻度。 */
  speed?: number;
  /** 音量增益，单位 dB，0 为原始音量；供应商负责转换平台的音量刻度。 */
  volume?: number;
  /** 抽象层以半音表示音调偏移，0 为原音调；供应商负责映射平台刻度并校验支持范围。 */
  pitch?: number;
  /** 情绪，如 happy、sad、angry；由供应商映射并校验模型及音色是否支持。 */
  emotion?: string;
  /** 合成语言或方言，如 zh-CN、en、yue；由供应商映射，缺省沿用模型默认行为。 */
  language?: string;
  /** 是否规范化数字等文本的读法；支持语种与处理规则由供应商按模型校验。 */
  normalizeText?: boolean;
  /** 输出编码格式，如 mp3、wav、pcm、flac、opus；由供应商映射平台的格式名称。 */
  format?: string;
  /** 输出采样率，单位 Hz。 */
  sampleRate?: number;
  audio?: string;
  other?: Record<string, unknown>;
  /** 输出编码码率，单位 kbps；仅适用于支持配置码率的格式，由供应商转换平台单位。 */
  bitrateKbps?: number;
} & ({ text: string } | { prompt: string });

/**
 * 三种生成函数统一返回最终媒体数组，不能返回任务 ID 或原始平台响应。
 * ACT: 本层只约定完整结果；供应商内部处理轮询/流读取，失败时抛出异常。
 */
type GenerateMedia<TRequest, TConfig = Record<string, unknown>> = (
  this: ProviderContext<TConfig>,
  request: TRequest,
) => Promise<MediaAsset[]>;

interface ProviderUpdateInfo {
  hasUpdate: boolean;
  latestVersion: string;
  notice: string;
}

interface ProviderDefinition<TRules extends readonly ProviderFormRule[] = readonly ProviderFormRule[]> {
  id: string;
  label: string;
  /** 供应商品牌图标，支持图片 URL 或 data:image/...;base64,...。 */
  icon?: string;
  /** 适配文件版本，独立于模型版本；新增供应商应填写，缺省仅兼容旧文件。 */
  version?: string;
  apiUrl?: string;
  /**
   * 媒体模型列表 GET 地址，使用配置的 apiKey 作为 Bearer 凭据，返回 { data: 模型数组 }。
   * 模型须含 id，type 可由 URL 的 type 参数或同名已有模型补全。
   * 可选 modelInfo 对象提供模型能力（如 mode、audio、durationResolutionMap、imageSizes、imageRatios），获取时合并至模型顶层。
   * 模型目录由 UnionAIGC 管理面板维护。
   */
  modelsUrl?: string;
  protocol?: "openai-completions" | "openai-responses" | "anthropic-messages";
  /** 厂商说明的 Markdown 内容。 */
  readme?: string;
  rules: TRules;
  models: ProviderModel[];
  /** 检查供应商适配文件是否有更新。 */
  checkForUpdates?: (this: ProviderContext<ProviderConfig<TRules>>) => Promise<ProviderUpdateInfo>;
  /** 获取更新文件的完整源码；写入与应用由宿主负责。 */
  updateVendor?: (this: ProviderContext<ProviderConfig<TRules>>) => Promise<string>;
  /** 未实现的方法保持缺省，调用方据此判断能力是否可用。 */
  generateImage?: GenerateMedia<ImageRequest, ProviderConfig<TRules>>;
  generateVideo?: GenerateMedia<VideoRequest, ProviderConfig<TRules>>;
  getVideoOptions?: (this: ProviderContext<ProviderConfig<TRules>>, model: string) => Promise<Record<string, unknown>>;
  getVideoReferences?: (this: ProviderContext<ProviderConfig<TRules>>, model: string, query: { source: "input" | "output"; offset: number; search: string }) => Promise<{ items: { path: string; name: string; mimeType: string; size: number }[]; total: number }>;
  getVideoReference?: (this: ProviderContext<ProviderConfig<TRules>>, model: string, source: "input" | "output", path: string) => Promise<MediaAsset>;
  generateAudio?: GenerateMedia<AudioRequest, ProviderConfig<TRules>>;
  /** 可选的供应商媒体预处理；未实现时保持原请求。 */
  processMedia?: (this: ProviderContext<ProviderConfig<TRules>>, request: ImageRequest | VideoRequest | AudioRequest) => Promise<ImageRequest | VideoRequest | AudioRequest>;
}
