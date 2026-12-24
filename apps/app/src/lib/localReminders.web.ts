// In the browser a reminder arrives as web push, shown by the service worker
// (public/sw.js), which also opens Today when it is clicked. There is nothing
// to schedule on the device itself.

export function prepareNotifications(): void {}

export async function syncLocalReminders(): Promise<void> {}

export async function cancelLocalReminders(): Promise<void> {}

export function useNotificationTaps(): void {}
