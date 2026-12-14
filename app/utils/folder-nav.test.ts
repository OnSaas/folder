import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mountSegments, parentFromBreadcrumb, parentFromMountPath } from "./folder-nav";

const home = { label: "Home", to: "/" };

describe("parentFromBreadcrumb", () => {
  it("returns home at the root of the drive", () => {
    assert.deepEqual(parentFromBreadcrumb([], home), home);
    assert.deepEqual(parentFromBreadcrumb(null, home), home);
    assert.deepEqual(
      parentFromBreadcrumb([{ id: "a", name: "docs" }], home),
      home
    );
  });

  it("returns the immediate parent inside a nested folder", () => {
    assert.deepEqual(
      parentFromBreadcrumb(
        [
          { id: "a", name: "docs" },
          { id: "b", name: "clash-verge-rev-backup" },
        ],
        home
      ),
      { label: "docs", to: "/a" }
    );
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
});
