<template>
  <div class="u10aPromptEditor nodrag nopan nowheel" @wheel.stop @mousedown.stop @pointerdown.stop @keydown.stop>
    <div class="editorTitle">U10A 连续生成 · 四段</div>
    <div class="referenceHint">每段单独编号，按选择顺序使用 &lt;Picture 1&gt;、&lt;Audio 1&gt;。音频须搭配同段图片。</div>
    <div v-for="(_, index) in prompts" :key="index" class="segmentEditor">
      <div class="segmentHeader">
        <span>第 {{ index + 1 }} 段提示词</span>
        <el-select v-model="durations[index]" size="small" :disabled="disabled" :teleported="false" :aria-label="`第 ${index + 1} 段时长`">
          <el-option v-for="duration in durationOptions" :key="duration" :value="duration" :label="`${duration} 秒`" />
        </el-select>
      </div>
      <el-input
        v-model="prompts[index]"
        type="textarea"
        :autosize="{ minRows: 3, maxRows: 8 }"
        :disabled="disabled"
        :maxlength="20000"
        showWordLimit
        :placeholder="`填写第 ${index + 1} 段画面、动作和声音描述`"
        :aria-label="`第 ${index + 1} 段提示词`" />
      <div v-if="imageOptions.length || imageReferences[index]?.length" class="referenceField">
        <span>第 {{ index + 1 }} 段参考图片</span>
        <el-select v-model="imageReferences[index]" multiple collapseTags :multipleLimit="9" :disabled="disabled" :teleported="false" placeholder="选择已连接图片，可跨段复用" :aria-label="`第 ${index + 1} 段参考图片`">
          <el-option v-for="item in imageOptions" :key="item.id" :value="item.id" :label="item.label" />
        </el-select>
      </div>
      <div v-if="audioOptions.length || audioReferences[index]?.length" class="referenceField">
        <span>第 {{ index + 1 }} 段参考音频</span>
        <el-select v-model="audioReferences[index]" multiple collapseTags :multipleLimit="3" :disabled="disabled" :teleported="false" placeholder="选择已连接音频，可跨段复用" :aria-label="`第 ${index + 1} 段参考音频`">
          <el-option v-for="item in audioOptions" :key="item.id" :value="item.id" :label="item.label" />
        </el-select>
      </div>
    </div>
    <div class="referenceHint">每段最多选 9 张图片和 3 段音频。同一素材可以跨段复用，未分配的素材不会提交。</div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { ElInput, ElOption, ElSelect } from "element-plus";
import type { NodeMediaModel } from "@toonflow/nodes-scaffold/runtime";

const prompts = defineModel<string[]>("prompts", { required: true });
const durations = defineModel<number[]>("durations", { required: true });
const imageReferences = defineModel<string[][]>("imageReferences", { required: true });
const audioReferences = defineModel<string[][]>("audioReferences", { required: true });

const props = defineProps<{ model?: NodeMediaModel; disabled?: boolean; imageOptions: { id: string; label: string }[]; audioOptions: { id: string; label: string }[] }>();
const durationOptions = computed(() => [...new Set((props.model?.durationResolutionMap ?? []).flatMap(item => item.duration))].sort((left, right) => left - right));
</script>

<style scoped lang="scss">
.u10aPromptEditor {
  display: grid;
  gap: 10px;
  max-height: min(460px, 50vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  margin-bottom: 10px;
  padding-right: 4px;
}

.editorTitle {
  color: var(--el-text-color-primary);
  font-size: 13px;
  font-weight: 600;
}

.segmentEditor {
  display: grid;
  gap: 6px;
  padding: 10px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 8px;
  background: var(--el-fill-color-lighter);
}

.segmentHeader {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.segmentHeader :deep(.el-select) {
  width: 92px;
}

.referenceField {
  display: grid;
  gap: 5px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.referenceHint {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}
</style>
