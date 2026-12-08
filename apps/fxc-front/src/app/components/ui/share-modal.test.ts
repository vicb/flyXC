import { afterEach, expect, it, vi } from 'vitest';

import { ShareModal } from './share-modal';

async function clickOpenWithXCTrack(): Promise<void> {
  const modal = new ShareModal();
  modal.points = [
    { lat: 45.1, lon: 6.2, alt: 1500, name: 'Crête Sud', radiusM: 750 },
    { lat: 45.3, lon: 6.4, alt: 900 },
  ];
  document.body.append(modal);
  try {
    await modal.updateComplete;
    Array.from(modal.querySelectorAll('ion-item'))
      .find((item) => item.textContent?.includes('Open with XCTrack'))!
      .click();
  } finally {
    modal.remove();
  }
}

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('hands the full task to the device share sheet', async () => {
  const share = vi.fn<(data: ShareData) => Promise<void>>().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { canShare: () => true, share });

  await clickOpenWithXCTrack();

  const task = share.mock.calls[0][0].files![0];
  expect(task.name).toBe('route.xctsk');
  expect(task.type).toBe('application/xctsk');
  expect(JSON.parse(await readFile(task)).turnpoints).toMatchObject([
    { waypoint: { name: 'Crête Sud' }, radius: 750 },
    { waypoint: { name: 'FXC002' }, radius: 400 },
  ]);
});

it('downloads the same task when the browser cannot share it', async () => {
  const share = vi.fn();
  vi.stubGlobal('navigator', { canShare: () => false, share });
  const createObjectURL = vi.fn<(file: File) => string>().mockReturnValue('blob:route');
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = vi.fn();
    },
  );
  let downloadedFilename: string | undefined;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloadedFilename = this.download;
  });
  vi.useFakeTimers({ toFake: ['setTimeout'] });

  await clickOpenWithXCTrack();

  expect(share).not.toHaveBeenCalled();
  expect(downloadedFilename).toBe('route.xctsk');
  expect(JSON.parse(await readFile(createObjectURL.mock.calls[0][0])).turnpoints[0]).toMatchObject({
    waypoint: { name: 'Crête Sud' },
    radius: 750,
  });
  vi.runOnlyPendingTimers();
});
