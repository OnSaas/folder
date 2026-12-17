import assert from "node:assert/strict";
import { test } from "node:test";
import { effectScope, onScopeDispose, ref, toRaw, watch } from "vue";
import { useFiles } from "../composables/useFiles";
import { actionErrorMessage } from "./action-error";
import { dedupeFiles } from "./file-list";

type Page = { data: { id: string; path: string }[]; nextPage: boolean };
type FetchPage = (url: string, options: { query: { page: number } }) => Promise<Page>;

function setup(fetchPage: FetchPage) {
  const toastTitles: string[] = [];
  Object.assign(globalThis, {
    $fetch: fetchPage,
    actionErrorMessage,
    dedupeFiles,
    ref,
    toRaw,
    watch,
    onScopeDispose,
    onMounted: () => undefined,
    useRoute: () => ({ params: {} }),
    useI18n: () => ({ t: (key: string) => key }),
    useState: (_key: string, initial: () => unknown) => ref(initial()),
    useAppToast: () => ({ add: ({ title }: { title: string }) => toastTitles.push(title) }),
  });
  const scope = effectScope();
  const listing = scope.run(() => useFiles("trash"))!;
  return { listing, toastTitles, close: () => scope.stop() };
}

test("a failed load more reports the server reason and retries the same page", async (t) => {
  const pages: number[] = [];
  const { listing, toastTitles, close } = setup(async (url, { query }) => {
    assert.equal(url, "/api/files/trash");
    pages.push(query.page);
    if (pages.length === 2) throw { data: { message: "Trash unavailable" } };
    return { data: [{ id: String(query.page), path: "same.txt" }], nextPage: query.page === 1 };
  });
  t.after(close);

  await listing.refresh();
  await listing.loadMore();
  assert.equal(listing.error.value, "Trash unavailable");
  assert.deepEqual(toastTitles, ["Trash unavailable"]);
  assert.equal(listing.loading.value, false);
  assert.deepEqual(listing.files.value.map(file => file.id), ["1"]);

  await listing.retry();
  assert.deepEqual(pages, [1, 2, 2]);
  assert.equal(listing.error.value, "");
  assert.equal(listing.isEnd.value, true);
  assert.deepEqual(listing.files.value.map(file => file.id), ["1", "2"]);
});

test("an older response cannot replace the results of a newer refresh", async (t) => {
  let finishOld!: (page: Page) => void;
  let calls = 0;
  const { listing, close } = setup(() => {
    if (++calls === 1) return new Promise(resolve => { finishOld = resolve; });
    return Promise.resolve({ data: [{ id: "latest", path: "latest.txt" }], nextPage: false });
  });
  t.after(close);

  const first = listing.refresh();
  assert.equal(listing.loading.value, true);
  await listing.refresh();
  finishOld({ data: [{ id: "old", path: "old.txt" }], nextPage: true });
  await first;

  assert.deepEqual(listing.files.value.map(file => file.id), ["latest"]);
  assert.equal(listing.isEnd.value, true);
  assert.equal(listing.loading.value, false);
});
