import { allowedExtensions, fileIcons, fileTypes } from "./constants";

export const cleanPath = (path: string) => {
  // replace leading, trailing and duplicate slashes
  return path.replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
};

export const getPreviewUrl = (path: string, deletedAt?: string) => {
  return (
    "/preview/" +
    encodeURI(path) +
    (deletedAt ? `?trashed=${new Date(deletedAt).toISOString()}` : "")
  );
};

export const encodeURI = (path: string) => {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
};

export const fileIcon = (type: string): string => {
  // @ts-ignore
  return fileIcons[fileTypes[type]] || fileIcons["default"];
};

export const getFolderPath = (path: string) => {
  const pathParts = path.split("/");

  // Remove the last segment (filename)
  pathParts.pop();

  // Join the remaining path segments
  return pathParts.join("/");
};

export const getContentType = (path: string) => {
  const extension = path.split(".").pop()?.toLowerCase();
  // @ts-ignore
  return allowedExtensions[extension] || "application/octet-stream";
};

export const getVisibility = (
  breadcrumb: FolderBreadcrumb[],
  visibility: string
) => {
  if (visibility && visibility !== "inherit") {
    return visibility;
  }
  if (!breadcrumb || breadcrumb.length === 0) {
    return "private";
  }
  const reversedBreadcrumb = [...breadcrumb].reverse();
  for (const folder of reversedBreadcrumb) {
    if (folder.visibility && folder.visibility !== "inherit") {
      return folder.visibility;
    }
  }
  return "private";
};

export const getFileType = (contentType: string) => {
  return fileTypes[contentType] || contentType.split("/")[0];
};
