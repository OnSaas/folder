<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import { TELEGRAM_EVENTS, type TelegramEvent, type TelegramView } from "~~/shared/telegram";

const { t, locale } = useI18n();
const { ask } = useConfirm();
const { copyText } = useClipboardFeedback();
const api = "/api/settings/telegram";
const { data, status, refresh } = useFetch<TelegramView>(api, { server: false });
const draft = ref<{ token: string; enabled: boolean; events: TelegramEvent[] } | null>(null);
const visible = ref(false);
const revealed = ref("");
const code = ref("");
const busy = ref(false);
const error = ref("");

const time = (value: string | number) => new Intl.DateTimeFormat(locale.value, {
  dateStyle: "medium", timeStyle: "short",
}).format(new Date(value));

async function work(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await action();
  } catch (failure) {
    const statusCode = (failure as { statusCode?: number }).statusCode;
    error.value = t(statusCode === 400 ? "telegram.invalid" : statusCode === 502 ? "telegram.registrationFailed" : "errors.generic");
  } finally {
    busy.value = false;
  }
}

function edit() {
  if (!data.value) return;
  error.value = "";
  draft.value = { token: "", enabled: data.value.enabled, events: [...data.value.events] };
}

function close() {
  draft.value = null;
  visible.value = false;
  revealed.value = "";
}

async function token() {
  if (draft.value?.token) return draft.value.token;
  if (!data.value?.configured) return "";
  return (await $fetch<{ token: string }>(api + "/token")).token;
}

function toggleToken() {
  if (visible.value) {
    visible.value = false;
    revealed.value = "";
    return;
  }
  return work(async () => {
    if (!draft.value?.token && data.value?.configured) revealed.value = await token();
    visible.value = true;
  });
}

function copyToken() {
  return work(async () => { await copyText(await token()); });
}

function selectEvent(event: TelegramEvent, checked: boolean | "indeterminate") {
  if (!draft.value) return;
  draft.value.events = checked === true
    ? [...draft.value.events, event]
    : draft.value.events.filter(value => value !== event);
}

function change(action: string) {
  return work(async () => {
    const { view, code: generated } = await $fetch<{ view: TelegramView; code?: string }>(api, {
      method: "POST",
      body: action === "save" ? { action, ...draft.value } : { action },
    });
    data.value = view;
    if (generated) code.value = generated;
    else if (!view.bindExpiresAt) code.value = "";
    if (action === "save" || action === "remove") close();
  });
}

async function confirm(action: "remove" | "unbind") {
  if (await ask({
    title: t("telegram." + action),
    description: t("telegram." + action + "Hint"),
    confirmLabel: t("telegram." + action),
    danger: action === "remove",
  })) {
    await change(action);
  }
}

const menu = computed<DropdownMenuItem[][]>(() => [[
  { label: t("webhooks.edit"), icon: "lucide:pencil", onSelect: edit },
  { label: t("webhooks.test"), icon: "lucide:send", disabled: !data.value?.registered || !data.value.chat, onSelect: () => change("test") },
  { label: t("telegram.unbind"), icon: "lucide:unlink", disabled: !data.value?.chat && !data.value?.registered, onSelect: () => confirm("unbind") },
], [
  { label: t("telegram.remove"), icon: "lucide:trash-2", color: "error", onSelect: () => confirm("remove") },
]]);
</script>

<template>
  <section class="folder-panel flex min-w-0 flex-col gap-3" aria-labelledby="telegram-heading">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-1">
        <h2 id="telegram-heading" class="inline-flex items-center gap-2 font-semibold">
          <Icon name="lucide:send" class="size-4 text-muted" />
          Telegram
        </h2>
        <InfoHint label="Telegram">{{ t("telegram.hint") }}</InfoHint>
      </div>
      <UButton v-if="data && !data.configured && !draft" icon="lucide:plus" size="sm" @click="edit">
        {{ t("webhooks.add") }}
      </UButton>
    </div>

    <p v-if="status === 'pending'" role="status" class="text-sm text-muted">{{ t("settings.mcpLoading") }}</p>
    <div v-if="status === 'error'" class="flex items-center gap-2 text-sm text-error" role="alert">
      {{ t("errors.generic") }}
      <UButton size="xs" color="neutral" variant="outline" @click="refresh()">{{ t("settings.mcpRetry") }}</UButton>
    </div>

    <div v-if="data?.configured" class="grid min-w-0 gap-3 rounded-md border border-default p-3">
      <div class="flex items-start gap-2">
        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex flex-wrap items-center gap-2">
            <span class="break-all text-sm font-medium">
              {{ data.chat ? (data.chat.username ? '@' + data.chat.username : data.chat.id) : t("telegram.unbound") }}
            </span>
            <UBadge size="sm" variant="soft" :color="data.autoDisabled ? 'error' : data.enabled ? 'primary' : 'neutral'">
              {{ t(data.autoDisabled ? "webhooks.autoDisabled" : data.enabled ? "webhooks.enabled" : "webhooks.disabled") }}
            </UBadge>
          </div>
          <p v-if="data.lastDelivery" class="flex flex-wrap gap-x-2 text-xs text-muted" role="status">
            <span :class="data.lastDelivery.ok ? 'text-success' : 'text-error'">
              {{ t(data.lastDelivery.ok ? "webhooks.delivered" : "webhooks.failed") }}
            </span>
            <span v-if="data.lastDelivery.reason">{{ t("telegram." + data.lastDelivery.reason) }}</span>
            <span v-if="data.lastDelivery.httpStatus && !data.lastDelivery.ok">HTTP {{ data.lastDelivery.httpStatus }}</span>
            <time :datetime="data.lastDelivery.time">{{ time(data.lastDelivery.time) }}</time>
          </p>
          <p v-else class="text-xs text-muted">{{ t("webhooks.noDelivery") }}</p>
        </div>
        <AppDropdownMenu :items="menu" :content="{ side: 'bottom', align: 'end', avoidCollisions: false }">
          <UButton size="sm" color="neutral" variant="outline" icon="lucide:ellipsis"
            :disabled="busy || Boolean(draft)" :aria-label="t('webhooks.actions', { name: 'Telegram' })" />
        </AppDropdownMenu>
      </div>
      <div v-if="data.enabled" class="flex flex-wrap gap-2">
        <UButton size="sm" color="neutral" variant="outline" icon="lucide:link" :disabled="busy || Boolean(draft)" @click="change('bind')">
          {{ t(data.chat ? "telegram.rebind" : "telegram.bind") }}
        </UButton>
        <UButton v-if="data.autoDisabled" size="sm" :disabled="busy || Boolean(draft)" @click="change('resume')">
          {{ t("webhooks.reenable") }}
        </UButton>
      </div>
      <div v-if="data.bindExpiresAt" class="space-y-2 border-t border-default pt-3">
        <CopyField v-if="code" :label="t('telegram.bindCommand')" :value="'/bind ' + code" wrap />
        <p class="text-xs text-muted">{{ t("telegram.bindExpires", { time: time(data.bindExpiresAt) }) }}</p>
        <UButton size="xs" color="neutral" variant="outline" :loading="busy" @click="work(async () => {
          await refresh();
          if (!data?.bindExpiresAt) code = '';
        })">{{ t("telegram.refresh") }}</UButton>
      </div>
    </div>
    <p v-else-if="data && !draft" class="rounded-md border border-dashed border-default px-3 py-5 text-sm text-muted">
      {{ t("telegram.empty") }}
    </p>

    <form v-if="draft" class="folder-form grid min-w-0 gap-4 border-t border-default pt-4" @submit.prevent="change('save')">
      <UFormField>
        <template #label>
          <span class="inline-flex items-center gap-1">
            {{ t("telegram.token") }}
            <InfoHint :label="t('telegram.token')">{{ t("telegram.tokenHint") }}</InfoHint>
          </span>
        </template>
        <div class="flex min-w-0 items-center gap-2">
          <UInput v-model="draft.token" :type="visible ? 'text' : 'password'" maxlength="121" autocomplete="new-password"
            :placeholder="data?.configured ? '••••••••••••••••' : undefined" :required="!data?.configured" class="min-w-0 flex-1" />
          <UButton type="button" color="neutral" variant="outline" :icon="visible ? 'lucide:eye-off' : 'lucide:eye'"
            :aria-label="t(visible ? 'settings.davHide' : 'settings.davShow')" :disabled="busy" @click="toggleToken" />
          <UButton type="button" color="neutral" variant="outline" icon="lucide:copy" :disabled="busy || (!draft.token && !data?.configured)"
            :aria-label="t('settings.copy')" @click="copyToken" />
        </div>
        <p v-if="visible && revealed && !draft.token" class="mt-2 break-all font-mono text-xs">{{ revealed }}</p>
      </UFormField>
      <USwitch v-model="draft.enabled" :label="t('webhooks.enabled')" />
      <fieldset class="min-w-0">
        <legend class="mb-1 text-sm font-medium">{{ t("webhooks.events") }}</legend>
        <div class="grid gap-x-6 sm:grid-cols-2">
          <UCheckbox v-for="event in TELEGRAM_EVENTS" :key="event" :model-value="draft.events.includes(event)" @update:model-value="selectEvent(event, $event)"
            indicator="end" :label="t('webhooks.event.' + event.replace('.', '-'))"
            :ui="{ root: 'min-h-9 items-center justify-between', wrapper: 'w-full' }" />
        </div>
      </fieldset>
      <div class="flex justify-end gap-2">
        <UButton color="neutral" variant="outline" type="button" :disabled="busy" @click="close">{{ t("webhooks.cancel") }}</UButton>
        <UButton type="submit" :loading="busy">{{ t("webhooks.save") }}</UButton>
      </div>
    </form>
    <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
  </section>
</template>
