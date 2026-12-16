import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PAGE_SIZE, paginateList } from "./pagination";

describe("paginateList", () => {
  it("uses 50 items per page", () => {
    assert.equal(PAGE_SIZE, 50);
  });

  it("returns 50 items on the first page and 10 on the second for 60 items", () => {
    const items = Array.from({ length: 60 }, (_, index) => index);
    const first = paginateList(items, 1);
    assert.equal(first.data.length, 50);
    assert.equal(first.nextPage, 2);

    const second = paginateList(items, 2);
    assert.equal(second.data.length, 10);
    assert.equal(second.nextPage, null);
  });

  it("stops when a full page has no remaining items", () => {
    const items = Array.from({ length: 50 }, (_, index) => index);
    const page = paginateList(items, 1);
    assert.equal(page.data.length, 50);
    assert.equal(page.nextPage, null);
  });
});
