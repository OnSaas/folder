<template>
  <AppMain :title="$t('operations.sync')">
    <div class="flex min-w-0 flex-col">
      <SyncManager />
      <TransferRecords class="mt-4" />
    </div>
  </AppMain>
</template>
