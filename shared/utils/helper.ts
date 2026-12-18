import { classifyFileType } from "./file-preview";
import { allowedExtensions, fileIcons, fileTypes } from "./constants";

export const cleanPath = (path: string) => {
  // replace leading, trailing and duplicate slashes
  return path.replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
};

export const getPreviewUrl = (path: string, deletedAt?: string) => {
  return (
    "/preview/" +
    path.split("/").map(encodeURIComponent).join("/") +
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

export const getFileType = classifyFileType;
