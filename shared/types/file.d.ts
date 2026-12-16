type FileTypes = "image" | "video" | "audio" | "document" | "folder" | "other";

interface IFile {
  id: string;
  name: string;
  path: string;
  type: string;
  contentType: string;
  size?: number;
  folderBytes?: number | null;
  dimensions?: string;
  preview?: string;
  count?: number;
  bucketName: string;
  isFavorite?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}

interface FilesFetchResponse {
  data: IFile[];
  nextPage?: boolean;
}
