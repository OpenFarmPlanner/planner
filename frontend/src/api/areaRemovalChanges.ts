const eventName = 'area-removal-dependencies-changed';

type Change = { projectId: string; removalCommitted: boolean };

export function publishAreaRemovalChange(projectId: string, removalCommitted: boolean): void {
  const change: Change = { projectId, removalCommitted };
  window.dispatchEvent(new CustomEvent(eventName, { detail: change }));
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(eventName);
    channel.postMessage(change);
    channel.close();
  }
}

export function listenForAreaRemovalChanges(projectId: string | null, refresh: (removalCommitted: boolean) => void): () => void {
  const notify = (change: Change) => {
    if (change.projectId === projectId) refresh(change.removalCommitted);
  };
  const local = (event: Event) => notify((event as CustomEvent<Change>).detail);
  window.addEventListener(eventName, local);
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(eventName);
  if (channel) channel.onmessage = event => notify(event.data);
  return () => {
    window.removeEventListener(eventName, local);
    channel?.close();
  };
}
