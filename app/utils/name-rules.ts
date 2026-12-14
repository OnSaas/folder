export type NameIssue = "empty" | "slash" | "extension";

export function nameIssue(name: string, kind: "file" | "folder" | "name" = "name"): NameIssue | null {
  if (!name.trim()) return "empty";
  if (name.includes("/")) return "slash";
  if (kind === "file" && !name.includes(".")) return "extension";
  return null;
}
