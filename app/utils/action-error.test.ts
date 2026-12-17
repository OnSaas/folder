import assert from "node:assert/strict";
import { test } from "node:test";
import { actionErrorMessage } from "./action-error";

test("action errors show the server message ahead of HTTP status text", () => {
  assert.equal(actionErrorMessage({ data: { message: "Name already exists", statusMessage: "Conflict" } }, "Failed"), "Name already exists");
});

test("action errors use a usable status message when the response has no detail", () => {
  assert.equal(actionErrorMessage({ data: { message: " ", statusMessage: "Storage unavailable" } }, "Failed"), "Storage unavailable");
  assert.equal(actionErrorMessage({ statusMessage: "Unauthorized" }, "Failed"), "Unauthorized");
});

test("action errors fall back to translated copy for malformed and transport errors", () => {
  for (const error of [null, undefined, { data: { message: { secret: true } } }, new Error("internal request URL")]) {
    assert.equal(actionErrorMessage(error, "操作失败"), "操作失败");
  }
});
