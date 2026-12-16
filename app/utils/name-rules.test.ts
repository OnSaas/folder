import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nameIssue } from "./name-rules";

describe("nameIssue", () => {
  it("requires a name and rejects slashes", () => {
    assert.equal(nameIssue("   "), "empty");
    assert.equal(nameIssue("a/b"), "slash");
    assert.equal(nameIssue("notes"), null);
  });

  it("requires an extension only for files", () => {
    assert.equal(nameIssue("notes", "file"), "extension");
    assert.equal(nameIssue("notes.txt", "file"), null);
    assert.equal(nameIssue("docs", "folder"), null);
  });

  it("reserves .folder only at the system root", () => {
    assert.equal(nameIssue(".folder", "folder", { atRoot: true }), "reserved");
    assert.equal(nameIssue(".folder", "folder"), null);
    assert.equal(nameIssue(".folder", "folder", { atRoot: false }), null);
  });
});
