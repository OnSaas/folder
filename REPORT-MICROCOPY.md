# REPORT-MICROCOPY

Base: `0828857` (`origin/main`)
Branch: `microcopy-20261230`

## Component changes

### A. Confirm buttons name the action
1. `app/components/DavSettings.vue` (`changePassword` delete `ask()`)
   - Old: `description: t("settings.davDeleteConfirm")` (no `confirmLabel`)
   - New: `description: t("settings.davDeleteConfirm", { note: dav.value?.credentials.find(c => c.id === id)?.note ?? "" })`, `confirmLabel: t("common.delete")`
2. `app/components/McpSettings.vue` (`removeKey` `ask()`)
   - Old: `description: t("settings.mcpDeleteHint")` (no `confirmLabel`)
   - New: `description: t("settings.mcpDeleteHint", { note: data.value?.keys.find(k => k.id === id)?.note ?? "" })`, `confirmLabel: t("common.delete")`
3. `app/components/MountFile.vue` (`remove` `ask()`)
   - Old: `description: t("settings.confirmDelete")` (no `confirmLabel`)
   - New: `description: t("settings.confirmDelete", { name: props.item.name })`, `confirmLabel: t("file.deleteForever")`
4. `app/components/TelegramSettings.vue` (`confirm()` `ask()`)
   - Old: no `confirmLabel`
   - New: `confirmLabel: t("telegram." + action)` (descriptions unchanged)
5. `app/components/WebhookSettings.vue` (`remove` `ask()`)
   - Old: no `confirmLabel`
   - New: `confirmLabel: t("webhooks.delete")`

### B. Storage remove modal (`app/components/StorageManager.vue`)
- Added `const deletingName = ref("");`
- In `actions()` delete `onSelect`:
  - Old: `deleting.value = item.id; deleteOpen.value = true;`
  - New: `deleting.value = item.id; deletingName.value = displayName(item.name); deleteOpen.value = true;`
- Delete modal description:
  - Old: `:description="t('operations.confirmStorage')"`
  - New: `:description="t('operations.confirmStorage', { name: deletingName })"`
- Delete modal footer button label:
  - Old: `{{ t("common.delete") }}`
  - New: `{{ t("operations.remove") }}`

### C. Sync task delete modal (`app/components/SyncManager.vue`)
- Delete modal title & description (button stays `common.delete`):
  - Old: `:title="t('common.delete')" :description="deleting?.name"`
  - New: `:title="t('operations.deleteSyncTask')" :description="t('operations.deleteSyncConfirm', { name: deleting?.name ?? '' })"`

## i18n changes (`i18n/locales/zh-CN.json` & `i18n/locales/en.json`)

| Key | Locale | Old | New |
| --- | --- | --- | --- |
| `settings.davDeleteConfirm` | zh-CN | `删除此密码？` | `删除「{note}」？使用此密码的客户端将无法连接` |
| `settings.davDeleteConfirm` | en | `Delete this password?` | `Delete "{note}"? Clients using this password will no longer connect` |
| `settings.mcpDeleteHint` | zh-CN | `使用此密钥的客户端将失去访问权限` | `删除「{note}」？使用此密钥的客户端将失去访问权限` |
| `settings.mcpDeleteHint` | en | `Clients using this key will lose access` | `Delete "{note}"? Clients using this key will lose access` |
| `settings.confirmDelete` | zh-CN | `删除？挂载无回收站` | `永久删除「{name}」？挂载文件不进回收站，无法恢复` |
| `settings.confirmDelete` | en | `Delete? Mounts have no trash` | `Permanently delete "{name}"? Mounted files do not go to Trash and cannot be restored` |
| `feedback.mountDeleted` | zh-CN | `项目已删除` | `已永久删除` |
| `feedback.mountDeleted` | en | `Item deleted` | `Permanently deleted` |
| `webhooks.deleteHint` | zh-CN | `删除 Webhook「{name}」？` | `删除 Webhook「{name}」？任务结果将不再发送到此地址` |
| `webhooks.deleteHint` | en | `Delete the webhook {name}?` | `Delete the webhook "{name}"? Task results will no longer be sent to this address` |
| `settings.deleteStorage` | zh-CN | `删除` | `移除存储` |
| `settings.deleteStorage` | en | `Delete` | `Remove storage` |
| `operations.confirmStorage` | zh-CN | `移除此存储配置？` | `移除「{name}」的配置？存储中的文件不会删除` |
| `operations.confirmStorage` | en | `Remove this storage entry?` | `Remove the configuration for "{name}"? Files in the storage will not be deleted` |
| `operations.remove` | zh-CN | *(added)* | `移除` |
| `operations.remove` | en | *(added)* | `Remove` |
| `operations.deleteSyncTask` | zh-CN | *(added)* | `删除同步任务` |
| `operations.deleteSyncTask` | en | *(added)* | `Delete sync task` |
| `operations.deleteSyncConfirm` | zh-CN | *(added)* | `删除「{name}」？已同步的文件不会删除` |
| `operations.deleteSyncConfirm` | en | *(added)* | `Delete "{name}"? Files already synced will not be deleted` |
| `retention.runConfirm` | zh-CN | `将旧文件移入回收站？` | `超出保留份数的旧文件将移入回收站，可恢复` |
| `retention.runConfirm` | en | `Move older files to Trash?` | `Older files beyond the keep count will move to Trash and can be restored` |
| `retention.removeConfirm` | zh-CN | `删除此规则？` | `删除此规则？已回收的文件不受影响` |
| `retention.removeConfirm` | en | `Delete this rule?` | `Delete this rule? Files already in Trash are not affected` |
| `indexSettings.confirm` | zh-CN | `扫描 System R2 并重建索引？仍缺少对象且在上次扫描已标记的记录将被移除，文件内容会保留。` | `扫描 System R2 并重建索引？仍缺少对象且在上次扫描已标记的记录将被移除，文件内容会保留` |
| `indexSettings.confirm` | en | `Scan System R2 and rebuild the index? This removes records still missing after an earlier scan. File bodies are kept.` | `Scan System R2 and rebuild the index? This removes records still missing after an earlier scan. File bodies are kept` |
| `indexSettings.unavailable` | zh-CN | `无法获取索引状态。` | `无法获取索引状态，重新打开此节可重试` |
| `indexSettings.unavailable` | en | `Index status is unavailable.` | `Index status is unavailable. Reopen this section to try again` |
| `indexSettings.failed` | zh-CN | `索引维护未能完成。` | `索引维护未能完成，文件内容未受影响，请重试` |
| `indexSettings.failed` | en | `Index maintenance could not finish.` | `Index maintenance could not finish. File bodies are unaffected; try again` |
| `indexSettings.conflict` | zh-CN | `扫描期间索引发生变化，请重试。` | `扫描期间索引发生变化，请重试` |
| `indexSettings.conflict` | en | `The index changed during the scan. Try again.` | `The index changed during the scan. Try again` |
| `empty.noFiles` | zh-CN | `没有文件` | `此文件夹为空，可上传或新建` |
| `empty.noFiles` | en | `No files` | `This folder is empty. Upload or create something` |
| `operations.noJobs` | zh-CN | `没有任务` | `还没有同步任务` |
| `operations.noJobs` | en | `No tasks` | `No sync tasks yet` |
| `operations.noTransfers` | zh-CN | `没有记录` | `还没有传输记录` |
| `operations.noTransfers` | en | `No runs` | `No transfer records yet` |
| `operations.noActivity` | zh-CN | `没有活动` | `还没有活动记录` |
| `operations.noActivity` | en | `No activity` | `No activity yet` |
| `settings.statusOk` | zh-CN | `正常` | `已连接` |
| `settings.statusOk` | en | `Connected` | `Connected` *(unchanged)* |
| `settings.statusError` | zh-CN | `异常` | `连接异常` |
| `settings.statusError` | en | `Error` | `Connection error` |
| `settings.statusUnknown` | zh-CN | `未知` | `连接状态未知` |
| `settings.statusUnknown` | en | `Unknown` | `Connection unknown` |
| `file.emptyTrashConfirm` | zh-CN | `清空回收站？无法恢复` | `永久删除回收站全部项目？无法恢复` |
| `file.emptyTrashConfirm` | en | `Empty Trash? This cannot be undone` | `Permanently delete everything in Trash? This cannot be undone` |
| `autoclean.trashHelp` | zh-CN | `超过天数的项目会被永久删除。请先预览` | `超过天数的项目会被永久删除，无法恢复。保存前可预览` |
| `autoclean.trashHelp` | en | `Items past the limit are deleted permanently. Preview first` | `Items past the limit are permanently deleted and cannot be restored. Preview before saving` |

## Validation
- Validated `i18n/locales/en.json` and `i18n/locales/zh-CN.json` with `python3` (734 keys each, exact key parity, zero trailing `。` in `zh-CN.json`)
- Passed `git diff --check`
- Did not install `node_modules` (as instructed)
