import { watchEffect } from "vue";
import { ElMessage } from "element-plus";
import { webMode, webUserId } from "@/lib/webRuntime";

export const taskCenterAvailable = () => typeof BroadcastChannel !== "undefined" &&
  webMode.value && !!webUserId.value;

// 每次切换项目、画布或权限时更换接收地址。发现消息只携带显示名称，不传路径、密钥或文件地址。
export function useTaskCenter(target: () => {
  name: string;
  signal: AbortSignal;
  add: (file: File) => Promise<boolean>;
} | undefined) {
  watchEffect(onCleanup => {
    const canvas = target();
    if (!canvas || !taskCenterAvailable()) return;
    const userId = webUserId.value;
    if (!userId || !Number.isSafeInteger(userId) || userId <= 0) return;
    const discovery = new BroadcastChannel("unionflow.media.discover");
    const destination = crypto.randomUUID();
    const inbox = new BroadcastChannel("unionflow.media." + destination);
    const offers = new Set<string>();
    const pending = new Set<string>();
    const completed = new Set<string>();
    discovery.onmessage = ({ data }) => {
      if (canvas.signal.aborted || data?.type !== "discover" || typeof data.request !== "string" ||
        userId !== data.userId) return;
      if (data.request.length > 128 || !data.request) return;
      if (offers.size >= 32) offers.clear();
      if (pending.has(data.request)) return;
      offers.add(data.request);
      discovery.postMessage({ type: "canvas", request: data.request, userId, name: canvas.name, destination });
    };
    inbox.onmessage = async ({ data }) => {
      if (data?.type !== "add" || !offers.has(data.request) || data.userId !== userId || pending.has(data.request) ||
        canvas.signal.aborted || !(data.file instanceof File) || !/^(image|audio|video)\//.test(data.file.type)) return;
      offers.delete(data.request);
      if (completed.has(data.request)) {
        inbox.postMessage({ type: "added", request: data.request, userId });
        return;
      }
      pending.add(data.request);
      // 新增节点期间画布会短暂不可编辑，发现通道会关闭，回执单独保持到本次导入结束。
      const receipt = new BroadcastChannel("unionflow.media." + destination);
      receipt.postMessage({ type: "receiving", request: data.request, userId });
      let added = false;
      try {
        added = await canvas.add(data.file);
        if (added && !canvas.signal.aborted) ElMessage.success("已添加到画布");
      } catch (error) {
        if (!canvas.signal.aborted) ElMessage.error(error instanceof Error ? error.message : "文件导入失败");
      }
      receipt.postMessage({ type: added && !canvas.signal.aborted ? "added" : "failed", request: data.request, userId });
      pending.delete(data.request);
      if (added) {
        if (completed.size >= 64) completed.clear();
        completed.add(data.request);
      }
      receipt.close();
    };
    onCleanup(() => {
      discovery.close();
      inbox.close();
    });
  });
}
