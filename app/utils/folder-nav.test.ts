import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mountSegments, parentFromSystemPath, parentFromMountPath } from "./folder-nav";

describe("parentFromSystemPath", () => {
  it("returns home from a root item", () => {
    assert.deepEqual(parentFromSystemPath("docs", "Home"), { label: "Home", to: "/" });
  });

  it("links to the immediate parent with encoded name segments", () => {
    assert.deepEqual(parentFromSystemPath("docs/备份 +#/note.txt", "Home"), {
      label: "备份 +#",
      to: "/file/docs/%E5%A4%87%E4%BB%BD%20%2B%23",
    });
  });
});

describe("mountSegments", () => {
  it("reads the mount name and the nested path from the slug", () => {
    assert.deepEqual(mountSegments({ slug: ["archive"] }), ["archive"]);
    assert.deepEqual(mountSegments({ slug: ["archive", "photos", "2024"] }), [
      "archive",
      "photos",
      "2024",
    ]);
    assert.deepEqual(mountSegments({ slug: "archive/photos" }), ["archive", "photos"]);
  });
});

describe("parentFromMountPath", () => {
  it("hides the parent entry on a mount root", () => {
    assert.equal(parentFromMountPath("archive", "", "Archive"), null);
    assert.equal(parentFromMountPath("archive", "/", "Archive"), null);
  });

  it("steps up one segment inside a mount", () => {
    assert.deepEqual(parentFromMountPath("archive", "photos", "Archive"), {
      label: "Archive",
      to: "/mount/archive/",
    });
    assert.deepEqual(
      parentFromMountPath("archive", "photos/2024", "Archive"),
      { label: "photos", to: "/mount/archive/photos" }
    );
  });

  it("encodes the parent path segments", () => {
    assert.deepEqual(parentFromMountPath("archive", "Photos +#/2026", "Archive"), {
      label: "Photos +#",
      to: "/mount/archive/Photos%20%2B%23",
    });
  });
});
