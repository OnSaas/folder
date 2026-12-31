<script setup>
import { computed, toRef } from "vue";
import { useForwardPropsEmits } from "reka-ui";
import { reactiveOmit, createReusableTemplate } from "@vueuse/core";
import { useAppConfig } from "#imports";
import { useLocale } from "@nuxt/ui/composables/useLocale";
import { usePortal } from "@nuxt/ui/composables/usePortal";
import { omit, get, isArrayOfArray } from "@nuxt/ui/utils";
import { pickLinkProps } from "@nuxt/ui/utils/link";

const props = defineProps({
  menu: { type: Object, required: true },
  items: { type: null, required: false },
  portal: { type: [Boolean, String], required: false, skipCheck: true },
  sub: { type: Boolean, required: false },
  labelKey: { type: null, required: true },
  checkedIcon: { type: String, required: false },
  loadingIcon: { type: String, required: false },
  externalIcon: { type: [Boolean, String], required: false },
  class: { type: null, required: false },
  ui: { type: null, required: true },
  uiOverride: { type: null, required: false },
  loop: { type: Boolean, required: false },
  side: { type: null, required: false },
  sideOffset: { type: Number, required: false },
  sideFlip: { type: Boolean, required: false },
  align: { type: null, required: false },
  alignOffset: { type: Number, required: false },
  alignFlip: { type: Boolean, required: false },
  avoidCollisions: { type: Boolean, required: false },
  collisionBoundary: { type: null, required: false },
  collisionPadding: { type: [Number, Object], required: false },
  sticky: { type: String, required: false },
  hideWhenDetached: { type: Boolean, required: false },
  positionStrategy: { type: String, required: false },
  disableUpdateOnLayoutShift: { type: Boolean, required: false },
  prioritizePosition: { type: Boolean, required: false },
  reference: { type: null, required: false }
});
const emits = defineEmits(["escapeKeyDown", "pointerDownOutside", "focusOutside", "interactOutside", "closeAutoFocus"]);
const slots = defineSlots();
const { dir } = useLocale();
const appConfig = useAppConfig();
const portalProps = usePortal(toRef(() => props.portal));
const contentProps = useForwardPropsEmits(reactiveOmit(props, "sub", "menu", "items", "portal", "labelKey", "checkedIcon", "loadingIcon", "externalIcon", "class", "ui", "uiOverride"), emits);
const proxySlots = omit(slots, ["default"]);
const [DefineItemTemplate, ReuseItemTemplate] = createReusableTemplate();
const childrenIcon = computed(() => dir.value === "rtl" ? appConfig.ui.icons.chevronLeft : appConfig.ui.icons.chevronRight);
const groups = computed(() =>
  props.items?.length ? isArrayOfArray(props.items) ? props.items : [props.items] : []
);
const quickActions = computed(() => props.sub ? [] : groups.value.flat().filter(item => item.quick));
const listGroups = computed(() => props.sub
  ? groups.value
  : groups.value.map(group => group.filter(item => !item.quick)).filter(group => group.length)
);

function navigateQuickActions(event) {
  if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
  const items = [...event.currentTarget.querySelectorAll('[role="menuitem"]:not([data-disabled])')];
  const index = items.indexOf(document.activeElement);
  if (index < 0) return;
  const step = (event.key === "ArrowRight") === (dir.value !== "rtl") ? 1 : -1;
  event.preventDefault();
  event.stopPropagation();
  items[(index + step + items.length) % items.length].focus();
}
</script>

<template>
  <DefineItemTemplate v-slot="{ item, active, index }">
    <slot :name="item.slot || 'item'" :item="item" :index="index">
      <slot :name="item.slot ? `${item.slot}-leading` : 'item-leading'" :item="item" :active="active" :index="index">
        <UIcon v-if="item.loading" :name="loadingIcon || appConfig.ui.icons.loading" :class="ui.itemLeadingIcon({ class: [uiOverride?.itemLeadingIcon, item.ui?.itemLeadingIcon], color: item?.color, loading: true })" />
        <UIcon v-else-if="item.icon" :name="item.icon" :class="ui.itemLeadingIcon({ class: [uiOverride?.itemLeadingIcon, item.ui?.itemLeadingIcon], color: item?.color, active })" />
        <UAvatar v-else-if="item.avatar" :size="item.ui?.itemLeadingAvatarSize || uiOverride?.itemLeadingAvatarSize || ui.itemLeadingAvatarSize()" v-bind="item.avatar" :class="ui.itemLeadingAvatar({ class: [uiOverride?.itemLeadingAvatar, item.ui?.itemLeadingAvatar], active })" />
      </slot>

      <span v-if="get(item, props.labelKey) || !!slots[item.slot ? `${item.slot}-label` : 'item-label']" :class="ui.itemLabel({ class: [uiOverride?.itemLabel, item.ui?.itemLabel], active })">
        <slot :name="item.slot ? `${item.slot}-label` : 'item-label'" :item="item" :active="active" :index="index">
          {{ get(item, props.labelKey) }}
        </slot>

        <UIcon v-if="item.target === '_blank' && externalIcon !== false" :name="typeof externalIcon === 'string' ? externalIcon : appConfig.ui.icons.external" :class="ui.itemLabelExternalIcon({ class: [uiOverride?.itemLabelExternalIcon, item.ui?.itemLabelExternalIcon], color: item?.color, active })" />
      </span>

      <span :class="ui.itemTrailing({ class: [uiOverride?.itemTrailing, item.ui?.itemTrailing] })">
        <slot :name="item.slot ? `${item.slot}-trailing` : 'item-trailing'" :item="item" :active="active" :index="index">
          <UIcon v-if="item.children?.length" :name="childrenIcon" :class="ui.itemTrailingIcon({ class: [uiOverride?.itemTrailingIcon, item.ui?.itemTrailingIcon], color: item?.color, active })" />
          <span v-else-if="item.kbds?.length" :class="ui.itemTrailingKbds({ class: [uiOverride?.itemTrailingKbds, item.ui?.itemTrailingKbds] })">
            <UKbd v-for="(kbd, kbdIndex) in item.kbds" :key="kbdIndex" :size="item.ui?.itemTrailingKbdsSize || uiOverride?.itemTrailingKbdsSize || ui.itemTrailingKbdsSize()" v-bind="typeof kbd === 'string' ? { value: kbd } : kbd" />
          </span>
        </slot>

        <component :is="menu.ItemIndicator" as-child>
          <UIcon :name="checkedIcon || appConfig.ui.icons.check" :class="ui.itemTrailingIcon({ class: [uiOverride?.itemTrailingIcon, item.ui?.itemTrailingIcon], color: item?.color })" />
        </component>
      </span>
    </slot>
  </DefineItemTemplate>

  <component :is="menu.Portal" v-bind="portalProps">
    <component :is="sub ? menu.SubContent : menu.Content" :class="props.class" v-bind="contentProps">
      <slot name="content-top" />

      <div role="presentation" :class="ui.viewport({ class: uiOverride?.viewport })">
        <component
          :is="menu.Group"
          v-if="quickActions.length"
          data-file-quick-actions
          :class="ui.group({ class: [uiOverride?.group, 'flex gap-0.5'] })"
          @keydown="navigateQuickActions"
        >
          <component
            :is="menu.Item"
            v-for="item in quickActions"
            :key="get(item, labelKey)"
            as-child
            :disabled="item.disabled"
            :text-value="get(item, labelKey)"
            @select="item.onSelect"
          >
            <ULink v-slot="{ active, ...slotProps }" v-bind="pickLinkProps(item)" custom>
              <ULinkBase
                v-bind="slotProps"
                :aria-label="get(item, labelKey)"
                :title="get(item, labelKey)"
                :class="[
                  'flex min-h-8 min-w-8 flex-1 items-center justify-center rounded-md outline-none',
                  'data-highlighted:bg-elevated hover:bg-elevated data-disabled:pointer-events-none data-disabled:opacity-50',
                  item.color === 'error'
                    ? 'text-error data-highlighted:bg-error/10 hover:bg-error/10'
                    : 'text-highlighted',
                ]"
              >
                <UIcon
                  :name="item.loading ? loadingIcon || appConfig.ui.icons.loading : item.icon"
                  :class="['size-4 shrink-0 *:stroke-[1.75px]', item.loading && 'animate-spin']"
                  aria-hidden="true"
                />
              </ULinkBase>
            </ULink>
          </component>
        </component>
        <component :is="menu.Group" v-for="(group, groupIndex) in listGroups" :key="`group-${groupIndex}`" :class="ui.group({ class: uiOverride?.group })">
          <template v-for="(item, index) in group" :key="`group-${groupIndex}-${index}`">
            <component :is="menu.Label" v-if="item.type === 'label'" :class="ui.label({ class: [uiOverride?.label, item.ui?.label, item.class] })">
              <ReuseItemTemplate :item="item" :index="index" />
            </component>
            <component :is="menu.Separator" v-else-if="item.type === 'separator'" :class="ui.separator({ class: [uiOverride?.separator, item.ui?.separator, item.class] })" />
            <component :is="menu.Sub" v-else-if="item?.children?.length" :open="item.open" :default-open="item.defaultOpen">
              <component
                :is="menu.SubTrigger"
                as="button"
                type="button"
                :disabled="item.disabled"
                :text-value="get(item, props.labelKey)"
                :class="ui.item({ class: [uiOverride?.item, item.ui?.item, item.class], color: item?.color })"
              >
                <ReuseItemTemplate :item="item" :index="index" />
              </component>

              <AppContextMenuContent
                sub
                :menu="menu"
                :class="props.class"
                :ui="ui"
                :ui-override="uiOverride"
                :portal="portal"
                :items="item.children"
                :align-offset="-4"
                :label-key="labelKey"
                :checked-icon="checkedIcon"
                :loading-icon="loadingIcon"
                :external-icon="externalIcon"
                v-bind="item.content"
              >
                <template v-for="(_, name) in proxySlots" #[name]="slotData">
                  <slot :name="name" v-bind="slotData" />
                </template>
              </AppContextMenuContent>
            </component>
            <component
                :is="menu.CheckboxItem"
              v-else-if="item.type === 'checkbox'"
              :model-value="item.checked"
              :disabled="item.disabled"
              :text-value="get(item, props.labelKey)"
              :class="ui.item({ class: [uiOverride?.item, item.ui?.item, item.class], color: item?.color })"
              @update:model-value="item.onUpdateChecked"
              @select="item.onSelect"
            >
              <ReuseItemTemplate :item="item" :index="index" />
            </component>
            <component
              :is="menu.Item"
              v-else
              as-child
              :disabled="item.disabled"
              :text-value="get(item, props.labelKey)"
              @select="item.onSelect"
            >
              <ULink v-slot="{ active, ...slotProps }" v-bind="pickLinkProps(item)" custom>
                <ULinkBase v-bind="slotProps" :class="ui.item({ class: [uiOverride?.item, item.ui?.item, item.class], active, color: item?.color })">
                  <ReuseItemTemplate :item="item" :active="active" :index="index" />
                </ULinkBase>
              </ULink>
            </component>
          </template>
        </component>
      </div>

      <slot />

      <slot name="content-bottom" />
    </component>
  </component>
</template>
