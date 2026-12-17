import assert from "node:assert/strict";
import { test } from "node:test";
import { filePreview, TEXT_PREVIEW_LIMIT } from "./file-preview";
import { getFileType } from "./helper";

for (const [name, contentType, kind, mime] of [
  ["cover.PNG", "image/png", "image", "image/png"],
  ["clip.mp4", "application/octet-stream", "video", "video/mp4"],
  ["track.mp3", "audio/mp3", "audio", "audio/mpeg"],
  ["guide.pdf", "application/pdf", "pdf", "application/pdf"],
  ["readme.txt", "Text/Plain; charset=UTF-8", "text", "text/plain; charset=utf-8"],
  ["readme.md", "text/plain", "text", "text/plain; charset=utf-8"],
  ["data.json", "application/json", "text", "text/plain; charset=utf-8"],
]) {
  test(`previews ${name} with the expected MIME`, () => {
    const preview = filePreview({ name: name!, contentType });
    assert.equal(preview.kind, kind);
    assert.equal(preview.contentType, mime);
  });
}

test("corrects a legacy ZIP marked as text from its name and recognizes archive MIME aliases", () => {
  assert.deepEqual(filePreview({ name: "backup.zip", type: "text", contentType: "text/plain" }), {
    type: "archive", kind: null,
  });
  assert.equal(getFileType("application/x-zip-compressed; param=1"), "archive");
  assert.equal(getFileType("text/plain", "backup.zip"), "archive");
});

test("downloads unknown extensions, Office files and executable formats", () => {
  for (const [name, contentType] of [
    ["blob.abcd", "application/octet-stream"],
    ["blob.abcd", "text/plain"],
    ["doc.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["sheet.xls", "application/vnd.ms-excel"],
    ["run.exe", "application/octet-stream"],
  ]) {
    assert.equal(filePreview({ name: name!, contentType }).kind, null);
  }
});

test("downloads HTML and conflicting specific MIME and extensions", () => {
  for (const [name, contentType] of [
    ["page.html", "text/plain"],
    ["page.xhtml", "application/xhtml+xml"],
    ["page.txt", "text/html"],
    ["photo.png", "video/mp4"],
    ["clip.mp4", "text/plain"],
  ]) {
    assert.equal(filePreview({ name: name!, contentType }).kind, null);
  }
});

test("forces a download above the text limit", () => {
  const file = { name: "large.txt", contentType: "text/plain", size: TEXT_PREVIEW_LIMIT };
  assert.equal(filePreview(file).kind, "text");
  assert.deepEqual(filePreview({ ...file, size: file.size + 1 }), {
    type: "text", kind: null, tooLarge: true,
  });
});
