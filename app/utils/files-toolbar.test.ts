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
  const toolbarSource = read("../components/App/FilesToolbar.vue");
  assert.match(toolbarSource, /grid w-full min-w-0 grid-cols-\[minmax\(0,76fr\)_minmax\(0,99fr\)\]/);
  assert.match(toolbarSource, /data-toolbar-slot="leading"[\s\S]*?col-start-1[\s\S]*?empty:hidden sm:contents/);
  assert.match(toolbarSource, /data-toolbar-row="controls"[\s\S]*?col-start-2 flex min-w-0 items-center gap-2 empty:hidden sm:contents/);
  assert.match(toolbarSource, /data-toolbar-row="extra"[\s\S]*?col-span-2 flex min-w-0 gap-2 empty:hidden \*:flex-1 sm:contents/);
  assert.match(toolbarSource, /data-toolbar-row="create"[\s\S]*?col-span-2 grid grid-cols-\[minmax\(0,76fr\)_minmax\(0,99fr\)\] gap-2 sm:contents/);
});

test("toolbar controls share unified height, capsule radius, and mobile two-column proportions", () => {
  const css = read("../assets/css/main.css");
  assert.match(css, /--folder-toolbar-height:\s*2rem;/);
  assert.match(css, /--folder-toolbar-height:\s*2\.75rem;/);
  assert.match(css, /\.folder-toolbar-control\s*\{[\s\S]*border-radius:\s*9999px;/);
  assert.match(css, /\.folder-toolbar-icon-control\s*\{[\s\S]*border-radius:\s*9999px;/);
  assert.match(css, /\[data-files-toolbar\]\s*\.folder-toolbar-filter\s*\{\s*flex:\s*33 1 0%;\s*width:\s*auto;\s*\}/);
  assert.match(css, /\[data-files-toolbar\]\s*\.folder-toolbar-toggle\s*\{\s*flex:\s*62 1 0%;\s*min-width:\s*0;\s*\}/);

  const toolbarFiles = [
    "../components/SortFiles.vue",
    "../components/Filter.vue",
    "../components/ToggleButton.vue",
    "../components/NewFile.vue",
    "../components/UploadButton.vue",
    "../components/App/Files.vue",
    "../pages/mount/[...slug].vue",
  ];
  for (const path of toolbarFiles) {
    const source = read(path);
    assert.doesNotMatch(source, /h-\[50px\]/, `${path} should use shared toolbar height`);
    assert.match(source, /folder-toolbar-(?:icon-)?control/, `${path} should use shared toolbar control class`);
  }

  const filterSource = read("../components/Filter.vue");
  assert.doesNotMatch(filterSource, /\bsquare\b/, "Filter button must stay full capsule, not rounded-lg square");
  assert.match(filterSource, /folder-toolbar-icon-control folder-toolbar-filter/);

  const toggleSource = read("../components/ToggleButton.vue");
  assert.match(toggleSource, /\bflex-1\b[\s\S]*\bsm:flex-none\b/);

  const sortSource = read("../components/SortFiles.vue");
  assert.match(sortSource, /side:\s*'bottom'/);
  assert.match(sortSource, /\bflex-1\b/);
  assert.match(sortSource, /max-sm:min-w-10!/);
  assert.doesNotMatch(sortSource, /\bsquare\b/);

  const mountSource = read("../pages/mount/[...slug].vue");
  assert.doesNotMatch(mountSource, /<UButton[^>]*data-toolbar-control="new"[^>]*size="sm"/);
});

test("shared row actions keep coarse-pointer targets and a visible name focus outline", () => {
  assert.match(read("../components/FileMoreMenu.vue"), /sm:size-8 \[@media\(pointer:coarse\)\]:size-11/);
  assert.match(FILE_NAME_BUTTON, /\[@media\(pointer:coarse\)\]:min-h-11/);
  assert.match(FILE_NAME_BUTTON, /focus-visible:outline-primary/);
  for (const path of ["../components/File.vue", "../components/MountFile.vue"]) {
    assert.match(read(path), /data-file-name\s+:class="FILE_NAME_BUTTON"/);
  }
});
