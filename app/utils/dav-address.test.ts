import assert from "node:assert/strict";
import { it } from "node:test";
import { formatDavAddress } from "./dav-address";

it("keeps the host, port and distinct DAV paths in the display address", () => {
  assert.equal(formatDavAddress("https://box.oonn.me/dav"), "box.oonn.me/dav");
  assert.equal(formatDavAddress("https://box.oonn.me/webdav"), "box.oonn.me/webdav");
  assert.equal(formatDavAddress("http://localhost:3000/dav"), "localhost:3000/dav");
  assert.equal(formatDavAddress("/dav"), "/dav");
});
