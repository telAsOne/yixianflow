<template>
  <nodeSkeleton
    v-bind="nodeProps"
    :topVisible="node.selected"
    :bottomVisible="node.selected && actions?.mode === 'speed'"
    :bottomWidth="440"
    topWidth="max-content"
    :downloadUrl="previewUrl"
    :downloadName="outputFile?.url.split(/[\\/]/).at(-1)"
    :fullscreenVisible="false"
    style="width: 360px"
  >
    <template #topActions>
      <el-button
        :icon="IconScissors"
        :disabled="!previewUrl || uploading || actions?.processing"
        text
        title="截取音频"
        aria-label="截取音频"
        @click.stop="actions?.open('clip')"
        >截取</el-button
      >
      <el-button
        :icon="IconGauge"
        :disabled="!previewUrl || uploading || actions?.processing"
        text
        title="音频变速"
        aria-label="音频变速"
        @click.stop="actions?.open('speed')"
        >变速</el-button
      >
      <el-button
        :icon="IconTransfer"
        :loading="uploading"
        :disabled="actions?.processing"
        text
        title="替换音频"
        aria-label="替换音频"
        @click.stop="fileInput?.click()"
        >替换音频</el-button
      >
    </template>
    <div class="audioContent nopan">
      <audioPlayer
        v-if="previewUrl"
        ref="player"
        class="audioPreview"
        :src="previewUrl"
        @loadedmetadata="
          mediaPreview.onReady($event);
          updateNodeInternals();
        "
        @error="mediaPreview.onError"
        @retry="mediaPreview.retry"
      />
      <mediaPreviewStatus :preview="mediaPreview" />
      <input
        ref="fileInput"
        class="fileInput"
        type="file"
        accept="audio/*"
        aria-label="选择音频"
        :disabled="uploading || actions?.processing"
        @change="uploadAudio"
      />
      <el-button
        v-if="!outputs.audio"
        class="uploadButton"
        text
        :loading="uploading"
        title="上传音频"
        aria-label="上传音频"
        @dblclick.stop
        @click="fileInput?.click()"
      >
        <icon-upload v-if="!uploading" :size="48" stroke="1.5" />
      </el-button>
    </div>
    <section class="generationPanel nopan" @mousedown.stop @dblclick.stop>
      <el-select
        v-model="audioModel"
        filterable
        aria-label="音频生成模型"
        :loading="modelsLoading"
        :disabled="generating"
        placeholder="选择音频模型"
        @visibleChange="
          (visible: boolean) =>
            visible && loadModels().catch((error) => showError(error, '模型读取失败'))
        "
      >
        <el-option-group v-for="provider in modelGroups" :key="provider.id" :label="provider.label">
          <el-option
            v-for="item in provider.models"
            :key="item.modelId"
            :label="item.label"
            :value="JSON.stringify([item.providerId, item.modelId])"
          />
        </el-option-group>
      </el-select>
      <span v-if="selectedModel?.pricing?.catalog" class="generationOperation"
        >{{ selectedModel.pricing.catalog.audioOperation }} ·
        {{ modelPriceLabel(selectedModel) }}</span
      >
      <el-input
        v-model="prompt"
        type="textarea"
        :rows="3"
        placeholder="描述需要生成的音频"
        aria-label="音频提示词"
        :disabled="generating"
      />
      <el-input
        v-model="text"
        type="textarea"
        :rows="2"
        placeholder="朗读文本（需要时填写）"
        aria-label="朗读文本"
        :disabled="generating"
      />
      <template v-for="field in parameterFields" :key="field">
        <el-select
          v-if="field === 'mode'"
          v-model="parameters[field]"
          :aria-label="field"
          :disabled="generating"
        >
          <el-option v-for="option in parameterOptions(field)" :key="option" :label="option" :value="option" />
        </el-select>
        <el-select
          v-else-if="field === 'instrumental'"
          v-model="parameters[field]"
          :aria-label="field"
          :disabled="generating"
        >
          <el-option label="有歌词" value="false" />
          <el-option label="纯伴奏" value="true" />
        </el-select>
        <el-input
          v-else
          v-model="parameters[field]"
          :placeholder="field"
          :aria-label="field"
          :disabled="generating"
        />
      </template>
      <input
        ref="referenceInput"
        class="fileInput"
        type="file"
        multiple
        accept="image/*,audio/*,video/*"
        aria-label="选择参考素材"
        :disabled="generating"
        @change="selectReferences"
      />
      <el-button :disabled="generating" @click="referenceInput?.click()">选择参考素材</el-button>
      <div class="referenceUrl">
        <el-select
          v-model="referenceField"
          aria-label="参考素材类型"
          :disabled="generating || !referenceFields.length"
          placeholder="素材类型"
        >
          <el-option v-for="field in referenceFields" :key="field" :label="field" :value="field" />
        </el-select>
        <el-input
          v-model="referenceUrl"
          type="url"
          placeholder="导入公开 HTTPS 参考素材"
          aria-label="参考素材 HTTPS 地址"
          :disabled="generating"
        />
        <el-button :disabled="generating || !referenceUrl.trim()" @click="importReference"
          >导入</el-button
        >
      </div>
      <span v-if="references.length" class="generationReferences">{{
        references.map((item) => item.name).join("、")
      }}</span>
      <el-button
        type="primary"
        :loading="generating"
        :disabled="
          !selectedModel ||
          (!prompt.trim() &&
            !text.trim() &&
            !(
              selectedModel.pricing?.catalog?.audioOperation === 'asr' &&
              references.some((item) => item.mediaType === 'audio')
            ))
        "
        @click="generate"
        >生成音频</el-button
      >
    </section>
    <template v-if="actions?.mode === 'speed'" #bottom><div ref="speedTarget" /></template>
  </nodeSkeleton>
  <audioActions
    ref="actions"
    :file="outputFile"
    :src="previewUrl"
    :preview="mediaPreview"
    :target="speedTarget"
    :disabled="uploading"
    @pause="player?.pause()"
    @error="mediaPreview.onError"
    @retry="mediaPreview.retry"
  />
</template>

<script setup lang="ts">
import { validateMediaFiles } from "@toonflow/node-shared/mediaLimits";
import { useMediaPreview } from "@toonflow/node-shared/useMediaPreview";
import mediaPreviewStatus from "@toonflow/node-shared/mediaPreviewStatus";
import { computed, ref, watch } from "vue";
import { IconMusic, IconUpload, IconTransfer, IconScissors, IconGauge } from "@tabler/icons-vue";
import { ElButton, ElMessage } from "element-plus";
import {
  nodeSkeleton,
  nodeTools,
  useNode,
  z,
  type NodeHandle,
} from "@toonflow/nodes-scaffold/runtime";
import { useMediaModels } from "@toonflow/node-shared/useMediaModels";
import audioPlayer from "./components/audioPlayer.vue";
import audioActions from "./components/audioActions.vue";

defineOptions({
  inheritAttrs: false,
  icon: IconMusic,
  handles: [
    { id: "audio", type: "source", dataType: "AUDIO", label: "音频输出" },
  ] satisfies NodeHandle[],
});
const { id, node, nodeProps, outputs, nodeEvent, files, ai, updateNodeInternals } = useNode({
  label: "音频",
});
type AudioReference = {
  path: string;
  name: string;
  mimeType: string;
  mediaType: "image" | "audio" | "video";
};
const data = computed(
  () =>
    node.data as {
      model: string;
      audioPrompt?: string;
      audioText?: string;
      audioParameters?: Record<string, string>;
      audioReferences?: AudioReference[];
    },
);
data.value.model ??= "";
const {
  models,
  modelsLoading,
  modelGroups: allModelGroups,
  loadModels,
  modelPriceLabel,
} = useMediaModels("audio", data, () => generating.value || uploading.value, ai.getMediaModels);
const audioModels = computed(() =>
  models.value.filter((item) => !!item.pricing?.catalog?.audioOperation),
);
const modelGroups = computed(() =>
  allModelGroups.value
    .map((provider) => ({
      ...provider,
      models: provider.models.filter((item) => !!item.pricing?.catalog?.audioOperation),
    }))
    .filter((provider) => provider.models.length > 0),
);
const selectedModel = computed(() =>
  audioModels.value.find(
    (item) => JSON.stringify([item.providerId, item.modelId]) === data.value.model,
  ),
);
const parameterFields = computed(() => {
  const operation = selectedModel.value?.pricing?.catalog?.audioOperation;
  const fields: Record<string, string[]> = {
    voice_text: ["seconds"],
    voice_translation: ["language"],
    music: ["seconds"],
    speech_doubao: ["voice", "language"],
    speech_byteplus: ["voice"],
    seed_reading: ["voice", "mode"],
    seed_dubbing: ["voice", "mode"],
    index: ["voice", "maximum_seconds", "emotion"],
    mimo: ["mode", "maximum_seconds", "voice", "style", "voice_prompt", "language"],
    asr: ["maximum_seconds", "language"],
    song: ["instrumental", "source_task_id", "source_index", "continue_at", "style", "title"],
    vocal_song: ["title", "style"],
    generate: ["instrumental", "style", "title"],
    stems: ["source_task_id", "source_index"],
    concat: ["source_task_id", "source_index"],
    speed: ["source_task_id", "source_index", "speed"],
    crop: ["source_task_id", "source_index", "range_start", "range_end"],
    fade: ["source_task_id", "source_index", "fade_in", "fade_out"],
    instrumental: ["source_task_id", "source_index", "style", "title"],
    cover: ["source_task_id", "source_index", "style", "title"],
    vocals: ["source_task_id", "source_index", "style", "title"],
  };
  return fields[operation ?? ""] ?? [];
});
function parameterOptions(field: string) {
  const operation = selectedModel.value?.pricing?.catalog?.audioOperation;
  if (field !== "mode") return [];
  if (operation === "mimo") return ["tts", "voice_design", "voice_clone", "asr"];
  if (operation === "seed_reading" || operation === "seed_dubbing")
    return ["text-reading", "omni-dubbing"];
  return [];
}
const generating = ref(false);
const generationController = ref<AbortController>();
const prompt = computed({
  get: () => data.value.audioPrompt ?? "",
  set: (value) => {
    data.value.audioPrompt = value;
  },
});
const text = computed({
  get: () => data.value.audioText ?? "",
  set: (value) => {
    data.value.audioText = value;
  },
});
const parameters = computed({
  get: () => (data.value.audioParameters ??= {}),
  set: (value) => {
    data.value.audioParameters = value;
  },
});
const references = computed({
  get: () => (data.value.audioReferences ??= []),
  set: (value) => {
    data.value.audioReferences = value;
  },
});
const referenceFields = computed(() => {
  const limits = selectedModel.value?.pricing?.catalog?.limits;
  if (!limits) return [];
  const counts = {
    images: references.value.filter((item) => item.mediaType === "image").length,
    videos: references.value.filter((item) => item.mediaType === "video").length,
    audios: references.value.filter((item) => item.mediaType === "audio").length,
  };
  return (["images", "videos", "audios"] as const).filter((field) => {
    const maximum = field === "images" ? limits.max_images : field === "videos" ? limits.max_videos : limits.max_audios;
    return maximum > counts[field];
  });
});
const audioModel = computed({
  get: () => data.value.model,
  set: (value) => {
    data.value.model = value;
  },
});
const referenceUrl = ref("");
const referenceField = ref<"images" | "videos" | "audios">("images");
watch(referenceFields, (fields) => {
  if (!fields.includes(referenceField.value)) referenceField.value = fields[0] ?? "images";
}, { immediate: true });
const referenceInput = ref<HTMLInputElement>();
const fileInput = ref<HTMLInputElement>();
const uploading = ref(false);
const player = ref<InstanceType<typeof audioPlayer>>();
const actions = ref<InstanceType<typeof audioActions>>();
const speedTarget = ref<HTMLElement>();

const outputFile = computed(() =>
  outputs.value.audio?.dataType === "AUDIO" ? outputs.value.audio.value : undefined,
);
const mediaPreview = useMediaPreview(outputFile);
const previewUrl = mediaPreview.url;

async function selectReferences(event: Event) {
  const input = event.target as HTMLInputElement;
  const selectedFiles = [...(input.files ?? [])];
  input.value = "";
  for (const file of selectedFiles) {
    try {
      const mediaType = file.type.startsWith("image/")
        ? "image"
        : file.type.startsWith("audio/")
          ? "audio"
          : file.type.startsWith("video/")
            ? "video"
            : "";
      if (!mediaType) throw new Error("请选择图片、视频或音频参考素材");
      await validateMediaFiles([file]);
      const path = await files.uploadFile(file);
      references.value = [
        ...references.value,
        { path, name: file.name, mimeType: file.type, mediaType },
      ];
    } catch (error) {
      showError(error, "参考素材上传失败");
    }
  }
}

async function importReference() {
  if (!selectedModel.value?.pricing?.catalog || !referenceUrl.value.trim()) return;
  const field = referenceField.value;
  if (!referenceFields.value.includes(field)) return void ElMessage.error("当前模型不接受更多此类参考素材");
  try {
    const response = await fetch("/api/video-studio/media/import", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: referenceUrl.value.trim(),
        model: selectedModel.value.modelId,
        field,
      }),
    });
    const envelope = (await response.json()) as {
      success?: boolean;
      data?: { content_url?: string; asset?: { media_type?: string; mime_type?: string } };
      message?: string;
    };
    if (!response.ok || envelope.success !== true || !envelope.data?.content_url)
      throw new Error(envelope.message || "参考链接导入失败");
    const media = await fetch(envelope.data.content_url, { credentials: "omit" });
    if (!media.ok) throw new Error("已导入的参考素材无法读取");
    const blob = await media.blob();
    const mimeType = envelope.data.asset?.mime_type || blob.type;
    const type = envelope.data.asset?.media_type || "";
    if (
      (type !== "image" && type !== "audio" && type !== "video") ||
      !mimeType.startsWith(type + "/")
    )
      throw new Error("参考素材类型与模型输入不匹配");
    const path = await files.uploadFile(new File([blob], "catalog-reference", { type: mimeType }));
    references.value = [
      ...references.value,
      { path, name: "catalog-reference", mimeType, mediaType: type },
    ];
    referenceUrl.value = "";
  } catch (error) {
    showError(error, "参考链接导入失败");
  }
}

async function generate() {
  if (generating.value || !selectedModel.value?.pricing?.catalog) return;
  const limits = selectedModel.value.pricing.catalog.limits;
  const imageFiles = references.value.filter((item) => item.mediaType === "image");
  const audioFiles = references.value.filter((item) => item.mediaType === "audio");
  const videoFiles = references.value.filter((item) => item.mediaType === "video");
  const operation = selectedModel.value.pricing.catalog.audioOperation ?? "";
  if (
    imageFiles.length > limits.max_images ||
    audioFiles.length > limits.max_audios ||
    videoFiles.length > limits.max_videos ||
    (limits.max_total && references.value.length > limits.max_total)
  ) {
    ElMessage.error("参考素材超过当前模型上限");
    return;
  }
  if (
    (["voice_video", "seed_dubbing"].includes(operation) &&
      (!videoFiles.length || !audioFiles.length)) ||
    (operation === "voice_translation" && !videoFiles.length) ||
    (operation === "voice_text" && !audioFiles.length) ||
    (operation === "sound_fx" && (!videoFiles.length || !audioFiles.length))
  ) {
    ElMessage.error("请按当前音频模型要求提供参考素材");
    return;
  }
  generating.value = true;
  const controller = new AbortController();
  generationController.value = controller;
  try {
    const { directory } = await files.getWorkspaceFiles().list();
    let audioData: string | undefined;
    const asrMode = operation === "asr" || operation === "mimo" && parameters.value.mode === "asr";
    if (asrMode) {
      const reference = audioFiles[0];
      if (!reference || !["audio/wav", "audio/x-wav"].includes(reference.mimeType))
        throw new Error("语音转写需要 WAV 文件");
      const bytes = new Uint8Array(await files.getWorkspaceFiles().read(reference.path));
      if (
        !bytes.length ||
        bytes.length > 7500000 ||
        bytes.length < 12 ||
        String.fromCharCode(...bytes.subarray(0, 4)) !== "RIFF" ||
        String.fromCharCode(...bytes.subarray(8, 12)) !== "WAVE"
      )
        throw new Error("WAV 文件内容无效或超过可用上限");
      let binary = "";
      for (let index = 0; index < bytes.length; index += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
      audioData = "data:audio/wav;base64," + btoa(binary);
    }
    const result = await ai.generateAudio(
      {
        providerId: selectedModel.value.providerId,
        modelId: selectedModel.value.modelId,
        prompt: prompt.value || text.value,
        text: text.value || undefined,
        audio: audioData,
        images: imageFiles,
        videos: videoFiles,
        audios: asrMode ? [] : audioFiles,
        other: Object.fromEntries(
          Object.entries(parameters.value)
            .map(([name, value]) => [
              name,
              name === "speed" ||
              name === "seconds" ||
              name === "maximum_seconds" ||
              name === "range_start" ||
              name === "range_end" ||
              name === "fade_in" ||
              name === "fade_out" ||
              name === "source_index" ||
              name === "continue_at"
                ? Number(value)
                : name === "instrumental"
                  ? value === "true"
                  : value,
            ])
            .filter(
              ([, value]) => value !== "" && (typeof value !== "number" || Number.isFinite(value)),
            ),
        ),
        directory,
        outputDirectory: "assets/" + id + "/audio-generation",
      },
      controller.signal,
    );
    const output = result[0];
    if (!output) throw new Error("模型没有返回音频结果");
    outputs.value.audio = {
      dataType: "AUDIO",
      value: { url: output.path, mimeType: output.mimeType },
    };
  } catch (error) {
    showError(error, "音频生成失败");
  } finally {
    if (generationController.value === controller) generationController.value = undefined;
    generating.value = false;
  }
}

nodeEvent.on("save", (reason) => {
  if (generating.value) throw new Error("音频生成等待中，请完成后再切换或刷新节点");
  if (uploading.value) throw new Error("音频处理中，请完成后再切换或刷新节点");
  if (reason === "reload" && actions.value?.processing)
    throw new Error("音频处理中，请完成或取消后再刷新节点");
});
nodeEvent.on("delete", async () => {
  if (generating.value) {
    generationController.value?.abort();
    throw new Error(
      "已停止本地等待，已提交的音频任务和费用不会因此取消。请确认任务状态后再删除节点",
    );
  }
  if (uploading.value) throw new Error("音频上传中，请稍后删除节点");
  uploading.value = true;
  try {
    await actions.value?.cancelAndWait();
    await files.removeNodeFiles();
  } finally {
    uploading.value = false;
  }
});

nodeTools.register({
  name: "setAudio",
  description: "选择工作区内已有的音频文件作为此节点的输出，path 使用工作区相对路径",
  parameters: z.strictObject({
    path: z.string().min(1).max(4096),
    mimeType: z.string().regex(/^audio\/[a-zA-Z0-9.+-]+$/),
  }),
  async execute({ path, mimeType }, { signal }) {
    signal?.throwIfAborted();
    if (uploading.value || actions.value?.processing) throw new Error("音频处理中，请稍后重试");
    uploading.value = true;
    try {
      const content = await files.getWorkspaceFiles().read(path);
      signal?.throwIfAborted();
      if (!content.byteLength || content.byteLength > 100 * 1024 * 1024)
        throw new Error("音频不能为空且不能超过 100 MB");
      outputs.value.audio = { dataType: "AUDIO", value: { url: path, mimeType } };
      return outputs.value.audio;
    } finally {
      uploading.value = false;
    }
  },
});

async function uploadAudio(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || uploading.value || actions.value?.processing) return;
  if (!file.type.startsWith("audio/")) return void ElMessage.error("请选择音频文件");
  uploading.value = true;
  try {
    await validateMediaFiles([file]);
    const url = await files.uploadFile(file);
    // ACT: 复制节点可能仍引用旧音频，替换输出不删除共享文件。
    outputs.value.audio = { dataType: "AUDIO", value: { url, mimeType: file.type } };
  } catch (error) {
    showError(error, "音频替换失败");
  } finally {
    uploading.value = false;
  }
}

function showError(error: unknown, fallback: string) {
  const message = (error as { response?: { data?: { message?: string } } })?.response?.data
    ?.message;
  ElMessage.error(message || (error instanceof Error ? error.message : fallback));
}
</script>

<style scoped lang="scss">
.audioContent {
  position: relative;
  min-height: 144px;
  display: flex;
  align-items: center;

  .audioPreview {
    display: block;
    width: 100%;
    border-radius: var(--el-border-radius-base);
  }

  .fileInput {
    display: none;
  }

  .uploadButton {
    width: 100%;
    height: 144px;
    padding: 0;
    color: var(--el-text-color-placeholder);

    &:hover {
      color: var(--el-color-primary);
    }
  }
}
</style>
