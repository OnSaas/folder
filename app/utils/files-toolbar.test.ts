import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FILE_NAME_BUTTON } from "./file-list";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("system and mount routes share the toolbar and upload button", () => {
  for (const path of ["../components/App/Files.vue", "../pages/mount/[...slug].vue"]) {
    const source = read(path);
    assert.match(source, /<AppFilesToolbar>/);
    assert.match(source, /#view>[\s\S]*<ToggleButton[\s\S]*#create>/);
  }
  assert.match(read("../components/Upload.vue"), /<UploadButton\b/);
  assert.match(read("../pages/mount/[...slug].vue"), /<UploadButton\b[\s\S]*@click="fileInput\?\.click\(\)"/);
  assert.match(read("../components/App/FilesToolbar.vue"), /grid grid-cols-2 gap-2 sm:contents/);
});

test("shared row actions keep coarse-pointer targets and a visible name focus outline", () => {
  assert.match(read("../components/FileMoreMenu.vue"), /sm:size-8 \[@media\(pointer:coarse\)\]:size-11/);
  assert.match(FILE_NAME_BUTTON, /\[@media\(pointer:coarse\)\]:min-h-11/);
  assert.match(FILE_NAME_BUTTON, /focus-visible:outline-primary/);
  for (const path of ["../components/File.vue", "../components/MountFile.vue"]) {
    assert.match(read(path), /data-file-name\s+:class="FILE_NAME_BUTTON"/);
  }
});
