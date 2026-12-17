export type BackgroundTask = (task: Promise<unknown>) => void;

type BackgroundEvent = {
  waitUntil?: BackgroundTask;
  context?: { waitUntil?: BackgroundTask };
};

export function backgroundTask(event: BackgroundEvent): BackgroundTask {
  return (task) => {
    if (event.waitUntil) event.waitUntil(task);
    else event.context?.waitUntil?.(task);
  };
}
