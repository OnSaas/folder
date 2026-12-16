import type { RetentionResult, RetentionRule } from "~~/shared/utils/retention";

export function useRetention() {
  const { t } = useI18n();
  const { ask } = useConfirm();
  const rules = useState<RetentionRule[]>("retention-rules", () => []);
  const target = useState<{ folderId: string; path: string } | null>("retention-target", () => null);
  const filesTick = useState("files-refresh-tick", () => 0);

  const load = async (signal?: AbortSignal) => {
    if (!signal) {
      rules.value = await $fetch("/api/retention");
      return;
    }

    const previousRules = rules.value;
    try {
      // The background read should leave session handling to interactive requests.
      const response = await fetch("/api/retention", { signal });
      if (!response.ok) return;
      const loadedRules: RetentionRule[] = await response.json();
      if (!signal.aborted && rules.value === previousRules) rules.value = loadedRules;
    } catch {
      // Badges can be omitted if the background read fails.
    }
  };
  const save = async (target: { folderId: string; path: string }, keep: number, enabled: boolean) => {
    rules.value = await $fetch("/api/retention", { method: "PUT", body: { ...target, keep, enabled } });
  };
  const confirm = (action: "run" | "remove") => ask({
    title: t(`retention.${action}`),
    description: t(`retention.${action}Confirm`),
    confirmLabel: t(`retention.${action}`),
    cancelLabel: t("common.cancel"),
    danger: true,
  });
  const remove = async (folderId: string) => {
    if (!await confirm("remove")) return false;
    rules.value = await $fetch("/api/retention", { method: "DELETE", body: { folderId } });
    return true;
  };
  const preview = (target: { folderId: string; path: string }, keep?: number) =>
    $fetch<RetentionResult>("/api/retention/preview", { method: "POST", body: { ...target, keep } });
  const run = async (target: { folderId: string; path: string }) => {
    if (!await confirm("run")) return;
    const result = await $fetch<RetentionResult>("/api/retention/run", { method: "POST", body: target });
    if (result.count) filesTick.value++;
    return result;
  };

  return { rules, target, load, save, remove, preview, run };
}
