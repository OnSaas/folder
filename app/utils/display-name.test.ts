import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { displayName } from "./helper";

describe("displayName", () => {
  it("strips _$...$ wrapper", () => {
    assert.equal(displayName("_$flaredrive$"), "flaredrive");
  });

  it("leaves ordinary names alone", () => {
    assert.equal(displayName("photos"), "photos");
    assert.equal(displayName("a$b"), "a$b");
  });

  it("leaves a lone prefix only", () => {
    assert.equal(displayName("_$flaredrive"), "_$flaredrive");
  });

  it("leaves a lone suffix only", () => {
    assert.equal(displayName("flaredrive$"), "flaredrive$");
  });

  it("leaves empty inner content alone", () => {
    assert.equal(displayName("_$$"), "_$$");
  });

  it("strips around spaces and CJK names", () => {
    assert.equal(displayName("_$my drive$"), "my drive");
    assert.equal(displayName("_$中文 目录$"), "中文 目录");
  });
});
