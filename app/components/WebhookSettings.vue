<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import {
  DEFAULT_WEBHOOK_EVENTS, DEFAULT_WEBHOOK_TEMPLATES, MAX_WEBHOOKS, MAX_WEBHOOK_TEMPLATE_LENGTH,
  WEBHOOK_EVENTS, WEBHOOK_PAYLOAD_FORMATS, WEBHOOK_TEMPLATE_FIELDS, type WebhookDetails, type WebhookView,
} from "~~/shared/webhooks";

const { t, locale } = useI18n();
const { ask } = useConfirm();
const toast = useAppToast();
const { copyText } = useClipboardFeedback();
const api = "/api/settings/webhooks";
const { data, status, refresh } = useFetch<{ webhooks: WebhookView[] }>(api, { server: false });
const draft = ref<WebhookDetails | null>(null);
const busy = ref(false);
const showSecret = ref(false);
const error = ref("");

const payloadFormats = computed(() => WEBHOOK_PAYLOAD_FORMATS.map(value => ({
  value, label: t("webhooks.format." + value),
})));

const placeholders = WEBHOOK_TEMPLATE_FIELDS.map(key => ({ key, token: "{{" + key + "}}" }));

const timeFormat = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: "medium", timeStyle: "short" }));

function add() {
  error.value = "";
  showSecret.value = false;
  draft.value = {
    id: "", name: "", url: "", enabled: true, events: [...DEFAULT_WEBHOOK_EVENTS], secret: "",
    autoDisabled: false, lastDelivery: null, payloadFormat: "event", ...DEFAULT_WEBHOOK_TEMPLATES,
  };
}

function endpoint(id: string) {
  return `${api}/${encodeURIComponent(id)}`;
}

function selectEvent(event: typeof WEBHOOK_EVENTS[number], checked: boolean | "indeterminate") {
  if (!draft.value) return;
  draft.value.events = checked === true
    ? [...draft.value.events, event]
    : draft.value.events.filter(value => value !== event);
}

async function action(work: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await work();
  } catch (failure) {
    const statusCode = (failure as { statusCode?: number }).statusCode;
    error.value = t(statusCode === 400 ? "webhooks.invalid" : "errors.generic");
  } finally {
    busy.value = false;
  }
}

function edit(row: WebhookView) {
  return action(async () => {
    showSecret.value = false;
    draft.value = await $fetch<WebhookDetails>(endpoint(row.id));
  });
}

function save() {
  const values = draft.value;
  if (!values) return;
  return action(async () => {
    const { name, url, enabled, events, secret, id, payloadFormat, titleTemplate, bodyTemplate } = values;
    data.value = await $fetch<{ webhooks: WebhookView[] }>(id ? endpoint(id) : api, {
      method: id ? "PUT" : "POST", body: { name, url, enabled, events, secret, payloadFormat, titleTemplate, bodyTemplate },
    });
    draft.value = null;
  });
}

function toggle(row: WebhookView) {
  return action(async () => {
    data.value = await $fetch<{ webhooks: WebhookView[] }>(endpoint(row.id), {
      method: "PATCH", body: { enabled: row.autoDisabled || !row.enabled },
    });
  });
}

function test(row: WebhookView) {
  return action(async () => {
    const result = await $fetch<WebhookView["lastDelivery"]>(endpoint(row.id), { method: "POST" });
    if (data.value) {
      data.value = { webhooks: data.value.webhooks.map(item => item.id === row.id ? { ...item, lastDelivery: result } : item) };
    }
    toast.add({
      title: t(result?.ok ? "webhooks.testSent" : "webhooks.testFailed"),
      color: result?.ok ? "success" : "error",
    });
  });
}

async function remove(row: WebhookView) {
  if (!await ask({
    title: t("webhooks.delete"),
    description: t("webhooks.deleteHint", { name: row.name }),
    confirmLabel: t("webhooks.delete"),
    danger: true,
  })) return;
  return action(async () => {
    data.value = await $fetch<{ webhooks: WebhookView[] }>(endpoint(row.id), { method: "DELETE" });
    if (draft.value?.id === row.id) draft.value = null;
  });
}

function menu(row: WebhookView): DropdownMenuItem[][] {
  return [[
    { label: t("webhooks.edit"), icon: "lucide:pencil", onSelect: () => edit(row) },
    { label: t("webhooks.test"), icon: "lucide:send", onSelect: () => test(row) },
    {
      label: t(row.autoDisabled ? "webhooks.reenable" : row.enabled ? "webhooks.disable" : "webhooks.enable"),
      icon: row.enabled && !row.autoDisabled ? "lucide:pause" : "lucide:play",
      onSelect: () => toggle(row),
    },
  ], [
    { label: t("webhooks.delete"), icon: "lucide:trash-2", color: "error", onSelect: () => remove(row) },
  ]];
}
</script>

<template>
  <section class="folder-panel flex min-w-0 flex-col gap-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-1">
        <SectionTitle icon="lucide:bell" :title="t('webhooks.title')" :count="data?.webhooks.length" />
        <InfoHint :label="t('webhooks.title')">{{ t("webhooks.hint") }}</InfoHint>
      </div>
      <UButton v-if="!draft" size="sm" icon="lucide:plus"
        :disabled="busy || status !== 'success' || (data?.webhooks.length ?? 0) >= MAX_WEBHOOKS"
        @click="add">
        {{ t("webhooks.add") }}
      </UButton>
    </div>

    <form v-if="draft" class="folder-form grid min-w-0 gap-4 border-t border-default pt-4" @submit.prevent="save">
      <UFormField :label="t('webhooks.name')" required>
        <UInput v-model="draft.name" maxlength="120" class="w-full" required />
      </UFormField>
      <UFormField :label="t('webhooks.url')" required>
        <UInput v-model="draft.url" type="url" maxlength="2048" placeholder="https://" class="w-full" required />
      </UFormField>
      <UFormField>
        <template #label>
          <span class="inline-flex items-center gap-1">
            {{ t("webhooks.secret") }}
            <InfoHint :label="t('webhooks.secret')">{{ t("webhooks.secretHint") }}</InfoHint>
          </span>
        </template>
        <div class="flex items-center gap-2">
          <UInput v-model="draft.secret" :type="showSecret ? 'text' : 'password'" maxlength="512"
            autocomplete="new-password" class="min-w-0 flex-1" />
          <UButton type="button" color="neutral" variant="outline" :icon="showSecret ? 'lucide:eye-off' : 'lucide:eye'"
            :aria-label="t(showSecret ? 'settings.davHide' : 'settings.davShow')" @click="showSecret = !showSecret" />
          <UButton type="button" color="neutral" variant="outline" icon="lucide:copy" :disabled="!draft.secret"
            :aria-label="t('settings.copy')" @click="copyText(draft.secret)" />
        </div>
      </UFormField>

      <UFormField :label="t('webhooks.payloadFormat')">
        <USelect v-model="draft.payloadFormat" :items="payloadFormats" class="w-full" />
      </UFormField>
      <template v-if="draft.payloadFormat === 'title-body'">
        <UFormField v-for="field in (['titleTemplate', 'bodyTemplate'] as const)" :key="field">
          <template #label>
            <span class="inline-flex items-center gap-1">
              {{ t('webhooks.' + field) }}
              <InfoHint :label="t('webhooks.templateHelp', { field: t('webhooks.' + field) })">
                <ul>
                  <li v-for="{ key, token } in placeholders" :key="key">
                    <code>{{ token }}</code> · {{ t('webhooks.placeholder.' + key) }}
                  </li>
                </ul>
                <p>{{ t('webhooks.templateHint', { max: MAX_WEBHOOK_TEMPLATE_LENGTH }) }}</p>
              </InfoHint>
            </span>
          </template>
          <UInput v-if="field === 'titleTemplate'" v-model="draft[field]" :maxlength="MAX_WEBHOOK_TEMPLATE_LENGTH"
            :placeholder="DEFAULT_WEBHOOK_TEMPLATES[field]" class="w-full" />
          <UTextarea v-else v-model="draft[field]" :maxlength="MAX_WEBHOOK_TEMPLATE_LENGTH"
            :placeholder="DEFAULT_WEBHOOK_TEMPLATES[field]" :rows="3" class="w-full" />
        </UFormField>
      </template>

      <fieldset class="min-w-0">
        <legend class="mb-1 text-sm font-medium">{{ t("webhooks.events") }}</legend>
        <div class="grid gap-x-6 sm:grid-cols-2">
          <UCheckbox v-for="event in WEBHOOK_EVENTS" :key="event" :model-value="draft.events.includes(event)" @update:model-value="selectEvent(event, $event)"
            indicator="end" :label="t('webhooks.event.' + event.replace('.', '-'))"
            :ui="{ root: 'min-h-9 items-center justify-between', wrapper: 'w-full' }" />
        </div>
      </fieldset>
      <USwitch v-model="draft.enabled" :label="t('webhooks.enabled')" />
      <div class="flex justify-end gap-2">
        <UButton color="neutral" variant="outline" type="button" icon="lucide:x" :disabled="busy" @click="draft = null">
          {{ t("webhooks.cancel") }}
        </UButton>
        <UButton type="submit" icon="lucide:check" :loading="busy" :disabled="!draft.name.trim() || !draft.events.length">{{ t("webhooks.save") }}</UButton>
      </div>
    </form>

    <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
    <div v-if="status === 'error'" class="flex items-center gap-2 text-sm text-error" role="alert">
      {{ t("errors.generic") }}
      <UButton size="xs" color="neutral" variant="outline" icon="lucide:refresh-cw" @click="refresh()">{{ t("settings.mcpRetry") }}</UButton>
    </div>
    <p v-else-if="status === 'pending'" role="status" class="text-sm text-muted">{{ t("settings.mcpLoading") }}</p>
    <p v-else-if="!data?.webhooks.length && !draft" class="rounded-md border border-dashed border-default px-3 py-5 text-sm text-muted">
      {{ t("webhooks.empty") }}
    </p>
    <ul v-else-if="data?.webhooks.length" class="divide-y divide-default">
      <li v-for="row in data.webhooks" :key="row.id" class="flex items-start gap-3 p-3">
        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span class="break-all text-sm font-medium">{{ row.name }}</span>
            <UBadge size="sm" variant="soft" :color="row.autoDisabled ? 'error' : row.enabled ? 'primary' : 'neutral'">
              {{ t(row.autoDisabled ? "webhooks.autoDisabled" : row.enabled ? "webhooks.enabled" : "webhooks.disabled") }}
            </UBadge>
          </div>
          <p v-if="row.lastDelivery" class="flex flex-wrap items-center gap-x-2 text-xs text-muted">
            <span :class="row.lastDelivery.ok ? 'text-success' : 'text-error'">
              {{ t(row.lastDelivery.ok ? "webhooks.delivered" : "webhooks.failed") }}
            </span>
            <span v-if="row.lastDelivery.httpStatus">HTTP {{ row.lastDelivery.httpStatus }}</span>
            <time :datetime="row.lastDelivery.time">{{ timeFormat.format(new Date(row.lastDelivery.time)) }}</time>
          </p>
          <p v-else class="text-xs text-muted">{{ t("webhooks.noDelivery") }}</p>
        </div>
        <AppDropdownMenu :items="menu(row)" :content="{ side: 'bottom', align: 'end', avoidCollisions: false }">
          <UButton size="sm" color="neutral" variant="outline" icon="lucide:ellipsis"
            :disabled="busy || Boolean(draft)" :aria-label="t('webhooks.actions', { name: row.name })" />
        </AppDropdownMenu>
      </li>
    </ul>
  </section>
</template>
