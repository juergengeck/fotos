const {withAndroidManifest} = require('expo/config-plugins');

/**
 * Configures Fire TV hardware capabilities cleanly for both sideloaded and
 * Appstore-compatible builds:
 * - Declares `RECORD_AUDIO` with `android.hardware.microphone required="false"`
 *   so Fire TV Sticks without a built-in mic are never filtered out.
 * - Sets `android:installLocation="auto"` so Fire OS allows moving the app
 *   onto adoptable USB storage when attached.
 */
function withFireHardware(config) {
  return withAndroidManifest(config, mod => {
    const manifest = mod.modResults.manifest;
    manifest.$ = manifest.$ || {};
    manifest.$['android:installLocation'] = 'auto';

    manifest['uses-permission'] = manifest['uses-permission'] || [];
    for (const perm of [
      'android.permission.RECORD_AUDIO',
      'android.permission.ACCESS_WIFI_STATE',
      'android.permission.CHANGE_WIFI_MULTICAST_STATE',
    ]) {
      const exists = manifest['uses-permission'].some(
        entry => entry.$?.['android:name'] === perm,
      );
      if (!exists) {
        manifest['uses-permission'].push({
          $: {'android:name': perm},
        });
      }
    }

    manifest['uses-feature'] = manifest['uses-feature'] || [];
    const micFeature = manifest['uses-feature'].find(
      entry => entry.$?.['android:name'] === 'android.hardware.microphone',
    );
    if (micFeature) {
      micFeature.$['android:required'] = 'false';
    } else {
      manifest['uses-feature'].push({
        $: {
          'android:name': 'android.hardware.microphone',
          'android:required': 'false',
        },
      });
    }

    return mod;
  });
}

module.exports = withFireHardware;
