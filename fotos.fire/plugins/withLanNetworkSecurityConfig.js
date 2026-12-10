const fs = require('node:fs');
const path = require('node:path');
const {withAndroidManifest, withDangerousMod} = require('expo/config-plugins');

const NETWORK_SECURITY_CONFIG_XML = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <!-- Fire TV streams leased video over private LAN IPs validated fail-closed
       in FireTvRuntime; public Fotos/Glue origins remain strictly TLS-only. -->
  <base-config cleartextTrafficPermitted="true" />
  <domain-config cleartextTrafficPermitted="false">
    <domain includeSubdomains="true">fotos.one</domain>
    <domain includeSubdomains="true">glue.one</domain>
  </domain-config>
</network-security-config>
`;

/**
 * Configures Android Network Security Policy so ExoPlayer on Fire OS (Android 9+)
 * can stream leased videos over private LAN IPs while keeping fotos.one and glue.one
 * strictly HTTPS/WSS.
 */
function withLanNetworkSecurityConfig(config) {
  config = withDangerousMod(config, [
    'android',
    async mod => {
      const xmlDir = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      fs.mkdirSync(xmlDir, {recursive: true});
      fs.writeFileSync(path.join(xmlDir, 'network_security_config.xml'), NETWORK_SECURITY_CONFIG_XML, 'utf8');
      return mod;
    },
  ]);

  config = withAndroidManifest(config, mod => {
    const application = mod.modResults.manifest.application?.[0];
    if (application) {
      application.$['android:networkSecurityConfig'] = '@xml/network_security_config';
    }
    return mod;
  });

  return config;
}

module.exports = withLanNetworkSecurityConfig;
