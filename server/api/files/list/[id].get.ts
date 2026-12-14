import { getFiles } from "~~/server/utils/db";
import { verifyBucket } from "~~/server/utils/permission";

export default defineEventHandler(async (event) => {
  const { bucket, user } = await verifyBucket(event);
  const { id } = getRouterParams(event);
  let breadcrumb: FolderBreadcrumb[] = [];
  if (id !== "root") {
    const folder = await getFolder(id);
    if (folder && folder.path) {
      breadcrumb = await getBreadcrumb(bucket.name, folder.objectPath || folder.path);
    }
  }
  //@ts-ignore
  const files = await getFiles(event, bucket.name, user.id);
  const data = files.data.map((file) => ({
    ...file,
    visibility: getVisibility(breadcrumb, file.visibility),
  }));
  return { data, nextPage: files.nextPage };
});
