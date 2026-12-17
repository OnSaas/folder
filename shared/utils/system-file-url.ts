const ulidPattern = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;

export function systemFileUrl(path: string): string {
  if (!path) return "/";
  const segments = path.split("/");
  return "/file/" + segments.map((name, index) => {
    // Browsers normalize dot segments, even when percent-encoded.
    if (name === "." || name === ".." || name.startsWith("~")) name = "~" + name;
    if (index === 0 && segments.length === 1 && ulidPattern.test(name)) {
      // A raw ULID at this location is reserved for old detail links.
      return "%" + name.charCodeAt(0).toString(16) + encodeURIComponent(name.slice(1));
    }
    return encodeURIComponent(name);
  }).join("/");
}

export function systemFileSegments(encoded: string): string[] | null {
  try {
    const segments = encoded.split("/").map(segment => {
      const name = decodeURIComponent(segment);
      return name === "~." || name === "~.." || name.startsWith("~~") ? name.slice(1) : name;
    });
    return segments.every(name => name && !name.includes("/") && !name.includes("\0"))
      ? segments
      : null;
  } catch {
    return null;
  }
}

export function legacySystemId(encoded: string): string | null {
  return ulidPattern.test(encoded) ? encoded : null;
}
