<template>
  <nav class="canvasDock" aria-label="创作工具" @dblclick.stop @contextmenu.stop.prevent>
    <div v-if="nodeOptions.length" class="dockGroup">
      <span class="dockCaption">添加节点</span>
      <el-tooltip v-for="node in nodeOptions" :key="node.type" :content="`${node.label}（点击后选择位置，或拖入画布）`" placement="right" :showArrow="false" :hideAfter="0" :enterable="false">
        <el-button class="dockButton" text :disabled="disabled" :aria-label="node.label" :aria-pressed="placingType === node.type" draggable="true" @click="release($event); emit('addNode', node.type)" @dragstart="emit('dragNode', $event, node.type)">
          <component :is="node.icon" :size="18" aria-hidden="true" />
          <span class="dockLabel">{{ node.label }}</span>
        </el-button>
      </el-tooltip>
    </div>
    <span v-if="nodeOptions.length" class="dockDivider" aria-hidden="true" />
    <div class="dockGroup">
      <el-tooltip content="上传" placement="right" :showArrow="false" :hideAfter="0" :enterable="false">
        <el-button class="dockButton" text :disabled="disabled" aria-label="上传" @click="release($event); emit('upload')">
          <icon-upload :size="18" aria-hidden="true" />
          <span class="dockLabel">上传素材</span>
        </el-button>
      </el-tooltip>
      <el-tooltip :content="assetsVisible ? '关闭素材库' : '打开素材库'" placement="right" :showArrow="false" :hideAfter="0" :enterable="false">
        <el-button class="dockButton" text :disabled="disabled" :aria-pressed="assetsVisible" aria-label="素材库" @click="assetsVisible = !assetsVisible">
          <icon-folders :size="18" aria-hidden="true" />
          <span class="dockLabel">素材库</span>
        </el-button>
      </el-tooltip>
      <el-button v-if="taskCenterAvailable()" class="dockButton" text :disabled="disabled" aria-label="创建图片" @click="openTasks('image')">
        <icon-photo :size="18" aria-hidden="true" />
        <span class="dockLabel">创建图片</span>
      </el-button>
      <el-button v-if="taskCenterAvailable()" class="dockButton" text :disabled="disabled" aria-label="创建视频" @click="openTasks('video')">
        <icon-video :size="18" aria-hidden="true" />
        <span class="dockLabel">创建视频</span>
      </el-button>
      <el-button v-if="taskCenterAvailable()" class="dockButton" text :disabled="disabled" aria-label="创建音频" @click="openTasks('audio')">
        <icon-music :size="18" aria-hidden="true" />
        <span class="dockLabel">创建音频</span>
      </el-button>
      <el-button v-if="taskCenterAvailable()" class="dockButton" text :disabled="disabled" aria-label="任务中心" @click="openTasks()">
        <icon-list-check :size="18" aria-hidden="true" />
        <span class="dockLabel">任务中心</span>
      </el-button>
      <el-popover v-if="starters.length" v-model:visible="startersVisible" trigger="click" placement="right-start" :width="260" :showArrow="false" :offset="10">
        <template #reference>
          <span class="dockTrigger">
            <el-tooltip content="快速开始" placement="right" :showArrow="false" :hideAfter="0" :enterable="false" :disabled="startersVisible">
              <el-button class="dockButton" text :disabled="disabled" aria-label="快速开始" :aria-expanded="startersVisible">
                <icon-template :size="18" aria-hidden="true" />
                <span class="dockLabel">快速开始</span>
              </el-button>
            </el-tooltip>
          </span>
        </template>
        <div class="starterMenu" role="menu" aria-label="快速开始">
          <button v-for="starter in starters" :key="starter.id" class="starterOption" type="button" role="menuitem" :disabled="disabled" @click="startersVisible = false; emit('start', starter.id)">
            <strong>{{ translate(starter.title) }}</strong>
            <span>{{ translate(starter.description) }}</span>
          </button>
        </div>
      </el-popover>
    </div>
  </nav>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { IconListCheck, IconMusic, IconPhoto, IconVideo } from "@tabler/icons-vue";
import { taskCenterAvailable } from "../useTaskCenter";
import { translate } from "@toonflow/i18n/vue";
import type { useNodeCreation } from "../useNodeCreation";

type NodeCreation = ReturnType<typeof useNodeCreation>;
defineProps<{ nodeOptions: NodeCreation["nodeOptions"]["value"]; starters: NodeCreation["starters"]["value"]; disabled?: boolean; placingType?: string }>();
const assetsVisible = defineModel<boolean>("assetsVisible", { default: false });
const emit = defineEmits<{ addNode: [type: string]; dragNode: [event: DragEvent, type: string]; upload: []; start: [id: string] }>();
const startersVisible = ref(false);

// 鼠标点击后归还焦点，使新建节点可直接用画布快捷键操作；键盘触发时保留焦点位置。
function release(event: MouseEvent) {
  if (event.detail) (event.currentTarget as HTMLElement).blur();
}

function openTasks(kind?: "image" | "video" | "audio") {
  const query = kind ? "?create=" + kind : "";
  window.open("/media-tasks" + query, "_blank", "noopener,noreferrer");
}
</script>

<style lang="scss" scoped>
.canvasDock {
  position: absolute;
  top: 50%;
  left: 12px;
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  width: 132px;
  max-height: calc(100% - 24px);
  padding: 8px;
  overflow-y: auto;
  box-sizing: border-box;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--ui-radius-large);
  background: var(--el-bg-color-overlay);
  box-shadow: var(--floatingShadow);
  transform: translateY(-50%);
  scrollbar-width: thin;

  .dockGroup {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    gap: 2px;
    width: 100%;

    .dockCaption { padding: 4px 8px 8px; color: var(--el-text-color-secondary); font-size: 10px; }
  }

  .dockTrigger {
    display: inline-flex;
    width: 100%;
  }

  .dockDivider {
    flex-shrink: 0;
    width: calc(100% - 16px);
    height: 1px;
    background: var(--el-border-color);
  }

  .dockButton {
    justify-content: flex-start;
    width: 100%;
    height: 34px;
    margin: 0;
    padding: 0 8px;
    border-radius: var(--ui-radius);
    color: var(--el-text-color-regular);
    cursor: pointer;

    :deep(> span) { display: flex; align-items: center; gap: 9px; min-width: 0; width: 100%; }
    svg { flex-shrink: 0; }
    .dockLabel { overflow: hidden; font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }

    &:hover:not(.is-disabled) {
      background: var(--el-fill-color-light);
      color: var(--el-text-color-primary);
    }

    &[aria-pressed="true"],
    &[aria-expanded="true"] {
      background: var(--el-fill-color);
      color: var(--el-color-primary);
    }

    &:focus-visible {
      outline: 2px solid var(--el-color-primary);
      outline-offset: -2px;
    }
  }

  @container (max-width: 700px) {
    width: 44px;
    padding: 4px;

    .dockGroup .dockCaption, .dockButton .dockLabel { display: none; }
    .dockButton { justify-content: center; height: 36px; padding: 0; }
    .dockButton :deep(> span) { justify-content: center; }
  }

  @media (max-width: 480px) {
    left: 8px;
    width: 40px;
    padding: 4px;

    .dockButton {
      height: 32px;
    }
  }
}

.starterMenu {
  display: flex;
  flex-direction: column;
  gap: 2px;

  .starterOption {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px 10px;
    border: 0;
    border-radius: var(--ui-radius);
    background: transparent;
    color: var(--el-text-color-primary);
    font: inherit;
    text-align: start;
    cursor: pointer;

    strong {
      font-size: 13px;
      font-weight: 600;
    }

    span {
      color: var(--el-text-color-secondary);
      font-size: 12px;
      line-height: 1.5;
    }

    &:hover:not(:disabled),
    &:focus-visible {
      background: var(--el-fill-color-light);
      outline: none;
    }

    &:disabled {
      cursor: not-allowed;
      opacity: 0.5;
    }
  }
}
</style>
