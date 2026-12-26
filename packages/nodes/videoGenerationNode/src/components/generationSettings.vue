<template>
  <el-popover trigger="click" placement="top-start" width="min(340px, calc(100vw - 24px))" :disabled="disabled" :showArrow="false" :popperStyle="{ padding: '14px' }">
    <template #reference>
      <el-button class="settingsButton" text size="small" :disabled="disabled" aria-label="视频生成设置">
        <span class="ratioShape" :style="ratioStyle(ratio)" aria-hidden="true" />
        <span class="settingValue"><small>比例</small>{{ ratio || '未选择' }}</span>
        <span v-if="resolutions.length" class="settingValue"><small>画质</small>{{ resolutionRule?.option_labels?.[resolution] || resolution || '未选择' }}</span>
        <span v-if="showDuration && duration" class="settingValue"><small>时长</small>{{ duration }} 秒</span>
        <icon-chevron-up :size="14" aria-hidden="true" />
      </el-button>
    </template>
    <div class="generationSettings nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @dblclick.stop @keydown.stop @wheel.stop>
      <div v-if="modes.length" class="sectionLabel">生成模式</div>
      <el-select v-if="modes.length" v-model="mode" :disabled="disabled" :teleported="false" aria-label="视频生成模式">
        <el-option v-for="item in modes" :key="item.value" :value="item.value" :label="item.label" />
      </el-select>
      <div v-if="durations.length || resolutions.length" class="outputOptions">
        <div v-if="showDuration && durations.length" class="outputField">
          <div class="sectionLabel">时长</div>
          <el-select v-model="duration" :disabled="disabled" :teleported="false" aria-label="视频时长">
            <el-option v-for="item in durations" :key="item" :value="item" :label="`${item}秒`" />
          </el-select>
        </div>
        <div v-if="resolutions.length" class="outputField">
          <div class="sectionLabel">分辨率</div>
          <el-select v-model="resolution" :disabled="disabled" :teleported="false" aria-label="视频分辨率">
            <el-option v-for="item in resolutions" :key="item" :value="item" :label="resolutionRule?.option_labels?.[item] || item" />
          </el-select>
        </div>
      </div>
      <div class="sectionLabel">通用比例</div>
      <div class="ratioOptions" role="group" aria-label="视频比例">
        <el-button v-for="item in ratios" :key="item" class="ratioButton" :disabled="disabled" :aria-label="`比例 ${item}`" :aria-pressed="ratio === item" @click="ratio = item">
          <span class="ratioContent">
            <span class="ratioShape" :style="ratioStyle(item)" aria-hidden="true" />
            <span>{{ item }}</span>
          </span>
        </el-button>
      </div>
      <div v-if="model?.audio === 'optional'" class="audioOption">
        <span class="sectionLabel">生成音频</span>
        <el-switch v-model="generateAudio" :disabled="disabled" aria-label="生成音频" />
      </div>
      <p v-else class="audioDescription">{{ audioConfig.description }}</p>
      <div v-if="model?.supportsSeed === true" class="seedField">
        <div class="sectionLabel">随机种子（seed，可选）</div>
        <el-input-number v-model="seed" :controls="false" :min="-Infinity" :max="Infinity" :disabled="disabled" placeholder="留空使用供应商默认值" aria-label="视频随机种子 seed" />
        <div v-if="seed != null && (!Number.isSafeInteger(seed) || seed < 0)" class="fieldError" role="alert">seed 必须为 JavaScript 安全范围内的非负整数</div>
      </div>
      <div v-for="[field, rule] in extraInputs" :key="field" class="parameterField">
        <div class="sectionLabel">{{ parameterLabels[field] || field }}{{ rule.required ? '（必填）' : '' }}</div>
        <el-select v-if="rule.type === 'enum'" :modelValue="String(parameters[field] ?? rule.default ?? '')" :disabled="disabled" :teleported="false" :aria-label="parameterLabels[field] || field" @update:modelValue="setParameter(field, $event)">
          <el-option v-for="value in rule.options" :key="value" :value="value" :label="rule.option_labels?.[value] || value" />
        </el-select>
        <el-input-number v-else-if="rule.type === 'integer' || rule.type === 'number'" :modelValue="numberValue(parameters[field] ?? rule.default)" :min="rule.min" :max="rule.max" :step="rule.type === 'integer' ? 1 : 0.1" :precision="rule.type === 'integer' ? 0 : undefined" :disabled="disabled" :aria-label="parameterLabels[field] || field" @update:modelValue="setParameter(field, $event)" />
        <el-switch v-else-if="rule.type === 'boolean'" :modelValue="(parameters[field] ?? rule.default) === true" :disabled="disabled" :aria-label="parameterLabels[field] || field" @update:modelValue="setParameter(field, $event)" />
        <el-input v-else :modelValue="String(parameters[field] ?? rule.default ?? '')" :type="rule.type === 'prompt' ? 'textarea' : 'text'" :autosize="rule.type === 'prompt' ? { minRows: 3, maxRows: 8 } : undefined" :maxlength="rule.max_length" :disabled="disabled" :aria-label="parameterLabels[field] || field" @update:modelValue="setParameter(field, $event)" />
      </div>
    </div>
  </el-popover>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { ElButton, ElPopover, ElSelect, ElOption, ElSwitch, ElInputNumber, ElInput } from "element-plus";
import { IconChevronUp } from "@tabler/icons-vue";
import type { NodeMediaModel } from "@toonflow/nodes-scaffold/runtime";
import { getVideoAudioConfig } from "@toonflow/node-shared/videoAudio";

const props = defineProps<{ model?: NodeMediaModel; disabled?: boolean; ratios: string[]; showDuration?: boolean }>();
const duration = defineModel<number | undefined>("duration", { required: true });
const resolution = defineModel<string>("resolution", { required: true });
const ratio = defineModel<string>("ratio", { required: true });
const mode = defineModel<string>("mode", { required: true });
const generateAudio = defineModel<boolean>("generateAudio", { required: true });
const seed = defineModel<number | null | undefined>("seed", { required: true });
const parameters = defineModel<Record<string, string | number | boolean>>("parameters", { default: () => ({}) });
const showDuration = computed(() => props.showDuration !== false);
const audioConfig = computed(() => getVideoAudioConfig(props.model, generateAudio.value));
const modeLabels: Record<string, string> = {
  text: "文生视频", singleImage: "单图参考", startEndRequired: "首尾帧必填", endFrameOptional: "尾帧可选", startFrameOptional: "首帧可选",
};
const modes = computed(() => (props.model?.mode ?? []).map(item => ({
  value: JSON.stringify(item),
  label: Array.isArray(item) ? "混合参考" : modeLabels[item] ?? item,
})));
const mappings = computed(() => props.model?.durationResolutionMap ?? []);
const durations = computed(() => [...new Set(mappings.value.flatMap(item => item.duration))].sort((a, b) => a - b));
const resolutions = computed(() => resolutionsFor(duration.value));
const resolutionRule = computed(() => props.model?.workflowInputs?.pass2_resolution ?? props.model?.workflowInputs?.resolution);
const extraInputs = computed(() => Object.entries(props.model?.workflowInputs ?? {}).filter(([field, rule]) =>
  (showDuration.value || !/^(prompt|duration)_[234]$/.test(field))
  && !["prompt", "duration", "resolution", "pass2_resolution", "aspect_ratio", "seed", "first_frame", "last_frame"].includes(field)
  && !["image", "video", "audio"].includes(rule.type)));
const parameterLabels: Record<string, string> = { project: "项目名称", fight: "打斗增强", seed_mode: "种子模式", start_segment: "起始段", segment_count: "生成段数",
  prompt_2: "第二段提示词", prompt_3: "第三段提示词", prompt_4: "第四段提示词", duration_2: "第二段时长", duration_3: "第三段时长", duration_4: "第四段时长", tracking_prompt: "检测对象" };

function numberValue(value: unknown) {
  return typeof value === "number" ? value : undefined;
}

function setParameter(field: string, value: string | number | boolean | null | undefined) {
  const next = { ...parameters.value };
  if (value === undefined || value === null || value === "") delete next[field];
  else next[field] = value;
  parameters.value = next;
}

function resolutionsFor(value: number | undefined) {
  return [...new Set(mappings.value.filter(item => value !== undefined && item.duration.includes(value)).flatMap(item => item.resolution))];
}

function ratioStyle(value: string) {
  const [width = 1, height = 1] = value.split(":").map(Number);
  return { width: `${16 * Math.min(width / height, 1)}px`, height: `${16 * Math.min(height / width, 1)}px` };
}
</script>

<style scoped lang="scss">
.ratioShape {
  display: inline-block;
  flex-shrink: 0;
  border: 1px solid currentColor;
  border-radius: 2px;
  box-sizing: border-box;
}

.settingsButton {
  flex-shrink: 0;
  min-height: 48px;
  height: auto;
  margin: 0;
  padding: 6px 10px;
  background: var(--el-fill-color-light);
  border: 1px solid var(--el-border-color-lighter);
  :deep(> span) { gap: 12px; }
  .settingValue { display: grid; gap: 3px; text-align: left; line-height: 1.25; font-variant-numeric: tabular-nums; small { font-size: 10px; color: var(--el-text-color-secondary); } }
}

.generationSettings {
  text-align: left;
  max-height: min(660px, calc(100vh - 100px));
  overflow-y: auto;

  .parameterField {
    margin-top: 14px;
    .el-select, .el-input-number { width: 100%; }
  }

  .sectionLabel {
    margin-bottom: 8px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    font-weight: 500;
  }

  > .el-select { margin-bottom: 14px; }

  .outputOptions {
    display: flex;
    gap: 12px;
    margin-bottom: 14px;
    .outputField { flex: 1; min-width: 0; }
  }

  .ratioOptions {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 8px;

    .ratioButton {
      height: 60px;
      margin: 0;
      padding: 8px 4px;
      color: var(--el-text-color-secondary);
      --el-button-bg-color: var(--el-fill-color-light);
      --el-button-hover-bg-color: var(--el-fill-color);
      --el-button-hover-text-color: var(--el-text-color-primary);
      --el-button-hover-border-color: var(--el-border-color-darker);

      &[aria-pressed="true"] {
        color: var(--el-text-color-primary);
        border-color: var(--el-text-color-regular);
        background: var(--el-fill-color);
      }

      .ratioContent {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        font-size: 12px;
      }
    }
  }

  .audioOption {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-top: 14px;
    .sectionLabel { margin: 0; }
  }

  .seedField {
    margin-top: 14px;
    .el-input-number { width: 100%; }
    .fieldError { margin-top: 6px; color: var(--el-color-danger); font-size: 12px; }
  }

  .audioDescription { margin: 14px 0 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; }
}
</style>
