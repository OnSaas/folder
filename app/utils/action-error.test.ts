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

test("uses localized server feedback for a message-less 5xx response", () => {
  for (const error of [
    { statusCode: 500, message: "[POST] /api/sync/jobs/123/run: 500 Internal Server Error" },
    { status: 503, statusMessage: "Service Unavailable" },
    { data: { statusCode: 502, message: "Bad Gateway", stack: ["internal stack"] } },
    { status: 500, data: { message: "Error: internal\n    at server.ts:11" } },
  ]) {
    assert.equal(actionErrorMessage(error, "出错了，请重试", "服务器繁忙，请稍后重试"), "服务器繁忙，请稍后重试");
  }
});

test("keeps actionable response messages and ordinary fallbacks", () => {
  assert.equal(actionErrorMessage({ status: 503, data: { message: "Target storage is disabled" } }, "Failed", "Busy"), "Target storage is disabled");
  assert.equal(actionErrorMessage({ status: 404 }, "Failed", "Busy"), "Failed");
});
