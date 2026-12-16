<template>
  <AppMain :title="$t('operations.sync')">
    <div class="flex min-w-0 flex-col">
      <SyncManager />
      <TransferRecords class="mt-6 border-t border-default pt-6" />
    </div>
  </AppMain>
</template>
