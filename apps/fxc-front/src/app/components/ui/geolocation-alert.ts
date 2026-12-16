import { alertController } from '@ionic/core/components';

/**
 * Tells the user why location access failed.
 *
 * For permission denials, browsers cannot re-open a blocked prompt so the alert stays until dismissed
 * to give the user time to read the settings instructions.
 */
export async function showGeolocationDisabledAlert(permissionDenied = true): Promise<void> {
  const alert = await alertController.create({
    header: 'Geolocation error',
    message: permissionDenied
      ? 'Location access is blocked for flyXC. Allow it in your browser or device settings ' +
        '(site settings, or app permissions for the installed app), then tap the location button again.'
      : 'Unable to determine your current location. Please try again.',
    buttons: [
      {
        text: 'Ok',
        role: 'cancel',
      },
    ],
  });
  await alert.present();
}
