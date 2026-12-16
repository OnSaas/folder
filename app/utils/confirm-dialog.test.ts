import assert from "node:assert/strict";
import test from "node:test";
import { createConfirmDialog } from "./confirm-dialog";

const request = {
  title: "Delete password",
  description: "Clients using it will lose access",
  danger: true,
};

test("shows the request and resolves true when confirmed", async () => {
  const dialog = createConfirmDialog();
  assert.equal(dialog.pending.value, null);

  const result = dialog.ask(request);
  assert.deepEqual(dialog.pending.value, request);

  dialog.answer(true);
  dialog.answer(false);

  assert.equal(await result, true);
  assert.equal(dialog.pending.value, null);
});

test("cancel or dismissal clears the active request and resolves false", async () => {
  const dialog = createConfirmDialog();
  const result = dialog.ask(request);

  dialog.answer(false);

  assert.equal(await result, false);
  assert.equal(dialog.pending.value, null);
});

test("replacing a request cancels the previous caller", async () => {
  const dialog = createConfirmDialog();
  const first = dialog.ask(request);
  const next = { title: "Continue", description: "Continue with this action?" };
  const second = dialog.ask(next);

  assert.equal(await first, false);
  assert.deepEqual(dialog.pending.value, next);

  dialog.answer(true);
  assert.equal(await second, true);
  assert.equal(dialog.pending.value, null);
});

test("separate app instances keep their requests independent", async () => {
  const firstDialog = createConfirmDialog();
  const secondDialog = createConfirmDialog();
  const first = firstDialog.ask(request);
  const second = secondDialog.ask(request);

  firstDialog.answer(false);
  assert.equal(await first, false);
  assert.deepEqual(secondDialog.pending.value, request);

  secondDialog.answer(true);
  assert.equal(await second, true);
});
