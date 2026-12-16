export type NameIssue = "empty" | "slash" | "extension" | "reserved";

export function nameIssue(
  name: string,
  kind: "file" | "folder" | "name" = "name",
  opts?: { atRoot?: boolean },
): NameIssue | null {
  if (!name.trim()) return "empty";
  if (name.includes("/")) return "slash";
  if (opts?.atRoot && name.trim() === ".folder") return "reserved";
  if (kind === "file" && !name.includes(".")) return "extension";
  return null;
}
